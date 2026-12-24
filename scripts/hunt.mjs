// Draws a cobra hunting through a real GitHub contribution calendar (hunt-*.svg)
// and a second one whose body shows which languages the public code is in (notes-*.svg).
// Usage: node scripts/hunt.mjs <github-user> <output-folder>
// No dependencies. Set GITHUB_TOKEN to read the calendar through GitHub's API;
// without it, the public contributions page is read instead.
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const CELL = 12, P = 16, ROWS = 7;          // cell size, cell pitch, weekdays
const OX = 40, OY = 46;                     // top left of the grid
const START_LEN = 4, MAX_LEN = 15;          // body length in cells
const SECONDS_PER_CELL = 0.105, MAX_SECONDS = 75;
const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };

const THEMES = {
  dark: { cells: ['#161b22', '#0e4429', '#006d32', '#26a641', '#39d353'], text: '#e6edf3', soft: '#9198a1',
          skin: '#a978ff', edge: '#1c0b3a', band: '#1c0b3a', accent: '#f5b61f', tongue: '#ff4b3a' },
  light: { cells: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'], text: '#1f2328', soft: '#59636e',
           skin: '#9259f5', edge: '#1c0b3a', band: '#1c0b3a', accent: '#f5b61f', tongue: '#d92d1c' },
};

const n = (x, d = 2) => +x.toFixed(d);
const key = (c, r) => `${c},${r}`;

// ---------- 1. the real calendar ----------

export function fromGraphQL(json) {
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  const cal = json.data.user.contributionsCollection.contributionCalendar;
  const days = cal.weeks.flatMap((w, c) => w.contributionDays.map((d) => (
    { c, r: d.weekday, date: d.date, count: d.contributionCount, level: LEVELS[d.contributionLevel] })));
  return { weeks: cal.weeks.length, total: cal.totalContributions, days };
}

export function fromHTML(html) {
  const counts = new Map();
  for (const [, id, text] of html.matchAll(/<tool-tip[^>]*\bfor="([^"]+)"[^>]*>([^<]*)</g)) {
    counts.set(id, parseInt(text.replace(/,/g, ''), 10) || 0);
  }
  const days = [];
  for (const [tag] of html.matchAll(/<td[^>]*data-date="[^>]*>/g)) {
    const at = (name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
    const id = at('id'), [r, c] = id.split('-').slice(-2).map(Number);
    days.push({ c, r, date: at('data-date'), count: counts.get(id) ?? 0, level: +at('data-level') });
  }
  if (!days.length) throw new Error('no contribution days found on the public page');
  return { weeks: Math.max(...days.map((d) => d.c)) + 1, total: days.reduce((s, d) => s + d.count, 0), days };
}

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

async function load(user, token) {
  if (token) {
    const query = `query($login:String!){user(login:$login){
      contributionsCollection{contributionCalendar{totalContributions
        weeks{contributionDays{date weekday contributionCount contributionLevel}}}}
      repositories(first:100,ownerAffiliations:OWNER,isFork:false,privacy:PUBLIC){
        nodes{name languages(first:20){edges{size node{name}}}}}}}`;
    try {
      const res = await fetch('https://api.github.com/graphql', {
        method: 'POST',
        headers: { Authorization: `bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { login: user } }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const cal = fromGraphQL(json);
      const repos = json.data.user.repositories.nodes.map((r) => (
        { name: r.name, languages: Object.fromEntries(r.languages.edges.map((e) => [e.node.name, e.size])) }));
      return { cal, repos };
    } catch (e) {
      console.log(`::warning::API failed (${e.message}), reading public pages instead`);
    }
  }
  const login = encodeURIComponent(user);
  const res = await fetch(`https://github.com/users/${login}/contributions`);
  if (!res.ok) throw new Error(`contributions page: HTTP ${res.status}`);
  const cal = fromHTML(await res.text());
  const list = (await getJSON(`https://api.github.com/users/${login}/repos?per_page=100`)).filter((r) => !r.fork);
  const repos = await Promise.all(list.map(async (r) => ({ name: r.name, languages: await getJSON(r.languages_url) })));
  return { cal, repos };
}

// Markup and config are left out, and so are the native shells Flutter generates.
const NOT_CODE = new Set(['HTML', 'CSS', 'SCSS', 'Shell', 'CMake', 'Nix', 'Dockerfile', 'Makefile', 'Batchfile', 'PowerShell']);
const FLUTTER_SHELL = new Set(['C++', 'C', 'Swift', 'Kotlin', 'Objective-C', 'Java', 'Ruby']);

export function languageShares(repos, skip) {
  const sum = {};
  for (const { name, languages } of repos) {
    if (name.toLowerCase() === skip.toLowerCase()) continue;       // this profile itself
    for (const [lang, size] of Object.entries(languages)) {
      if (NOT_CODE.has(lang) || (languages.Dart && FLUTTER_SHELL.has(lang))) continue;
      sum[lang] = (sum[lang] ?? 0) + size;
    }
  }
  const all = Object.values(sum).reduce((a, b) => a + b, 0);
  const sorted = Object.entries(sum).sort((a, b) => b[1] - a[1]).map(([name, size]) => ({ name, share: size / all }));
  if (sorted.length <= 5) return sorted;
  return [...sorted.slice(0, 4), { name: 'Other', share: sorted.slice(4).reduce((a, l) => a + l.share, 0) }];
}

export function habits(days) {
  const byDate = [...days].sort((a, b) => (a.date < b.date ? -1 : 1));
  const months = {}, weekdays = Array(7).fill(0);
  let run = 0, streak = 0;
  for (const d of byDate) {
    run = d.count ? run + 1 : 0;
    streak = Math.max(streak, run);
    months[d.date.slice(0, 7)] = (months[d.date.slice(0, 7)] ?? 0) + d.count;
    weekdays[d.r] += d.count;
  }
  const [month, monthCount] = Object.entries(months).sort((a, b) => b[1] - a[1])[0];
  const best = weekdays.indexOf(Math.max(...weekdays));
  const name = (date, options) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
  return { streak, month: name(`${month}-01`, { month: 'long' }), monthCount,
           weekday: 'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'.split(' ')[best] };
}

// ---------- 2. the hunt ----------

// Shortest way from the head to every reachable cell. The lane around the grid is
// walkable, and a body cell opens up once the tail has moved past it.
function explore(body, len, weeks) {
  const freeAt = new Map();
  body.slice(-len).forEach((p, i) => freeAt.set(key(...p), i + 1));
  const start = body.at(-1), seen = new Map([[key(...start), { p: start, d: 0, prev: null }]]);
  const queue = [seen.get(key(...start))];
  for (const node of queue) {
    for (const [dc, dr] of [[1, 0], [0, 1], [0, -1], [-1, 0]]) {
      const p = [node.p[0] + dc, node.p[1] + dr], k = key(...p);
      if (p[0] < -1 || p[0] > weeks || p[1] < -1 || p[1] > ROWS || seen.has(k)) continue;
      if ((freeAt.get(k) ?? 0) >= node.d + 1) continue;
      const next = { p, d: node.d + 1, prev: node };
      seen.set(k, next);
      queue.push(next);
    }
  }
  return seen;
}

export function planHunt({ weeks, days }) {
  const prey = new Map(days.filter((d) => d.level > 0).map((d) => [key(d.c, d.r), d]));
  const totalPrey = prey.size, meals = [], route = [];
  const lenAfter = (eaten) => START_LEN + (MAX_LEN - START_LEN) * (totalPrey ? eaten / totalPrey : 0);
  for (let c = -START_LEN - 3; c <= -1; c++) route.push([c, 3]);

  const walk = (node) => {
    const steps = [];
    for (let x = node; x.prev; x = x.prev) steps.unshift(x.p);
    for (const p of steps) {
      route.push(p);
      const day = prey.get(key(...p));
      if (day) { prey.delete(key(...p)); meals.push({ day, at: route.length - 1 }); }
    }
  };
  const go = (cost, targets) => {
    const reach = (len) => {
      const seen = explore(route, len, weeks);
      return { seen, best: targets.map((k) => seen.get(k)).filter(Boolean).sort((a, b) => cost(a) - cost(b))[0] };
    };
    for (let tries = 0; tries < 6; tries++) {
      const { seen, best } = reach(Math.ceil(lenAfter(meals.length)) + 1);
      if (best) return walk(best);
      // Boxed in by its own body: take the longest detour so the tail can clear the way.
      const detour = [...seen.values()].at(-1);
      if (!detour.d) break;
      walk(detour);
    }
    walk(reach(1).best);                              // last resort: climb over itself
  };

  // Nearest prey first, leaning towards older weeks so the hunt follows the year.
  while (prey.size) go((x) => x.d + 1.6 * x.p[0], [...prey.keys()]);
  go((x) => x.d, Array.from({ length: ROWS }, (_, r) => key(weeks, r)));
  const [, exitRow] = route.at(-1);
  for (let i = 1; i <= MAX_LEN + 4; i++) route.push([weeks + i, exitRow]);
  return { route, meals, lenAfter };
}

// ---------- 3. the drawing ----------

const px = ([c, r]) => [OX + c * P + CELL / 2, OY + r * P + CELL / 2];

// A path through the cell centres with round corners, plus the distance to each cell.
// A straight cell is P long; a corner cell is a quarter circle with radius P / 2.
function tracePath(route) {
  const pts = route.map(px), R = P / 2, dist = [0];
  let d = `M${pts[0].join(' ')}`, s = R;             // s: distance at the edge into the next cell
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const u = [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])], v = [Math.sign(c[0] - b[0]), Math.sign(c[1] - b[1])];
    const turn = u[0] * v[1] - u[1] * v[0], through = turn ? (Math.PI * R) / 2 : P;
    if (turn) d += `L${b[0] - u[0] * R} ${b[1] - u[1] * R}A${R} ${R} 0 0 ${turn > 0 ? 1 : 0} ${b[0] + v[0] * R} ${b[1] + v[1] * R}`;
    dist.push(s + through / 2);
    s += through;
  }
  d += `L${pts.at(-1).join(' ')}`;
  dist.push(s + R);
  return { d, dist, total: s + R };
}

const HEAD = (t) => `
  <path d="M-15 0C-13-5-8-12 0-11.5 6-11 8-6 14-5.2 19-4.4 21-2 21 0S19 4.4 14 5.2C8 6 6 11 0 11.5-8 12-13 5-15 0Z" fill="${t.skin}" stroke="${t.edge}" stroke-width="1.6"/>
  <path d="M-5-7.5Q-9 0-5 7.5M-1-4.8a2.2 2.2 0 1 0 .1 0M-1 4.8a2.2 2.2 0 1 0 .1 0" fill="none" stroke="${t.edge}" stroke-width="1.7" stroke-linecap="round"/>
  <circle cx="14" cy="-3.3" r="1.5" fill="${t.edge}"/><circle cx="14" cy="3.3" r="1.5" fill="${t.edge}"/>`;

export function draw(cal, theme) {
  const t = THEMES[theme], { route, meals, lenAfter } = planHunt(cal);
  const { d, dist, total } = tracePath(route);
  const W = OX * 2 + cal.weeks * P - (P - CELL), H = OY + ROWS * P + 66;
  const dur = n(Math.min(MAX_SECONDS, (total / P) * SECONDS_PER_CELL), 1);
  const f = (s) => n(Math.min(1, Math.max(0, s / total)), 5);
  const anim = (attr, values, times, extra = '') =>
    `<animate attributeName="${attr}" dur="${dur}s" repeatCount="indefinite" values="${values.join(';')}" keyTimes="${times.join(';')}"${extra}/>`;

  // Body length over time: grows a little at every meal.
  const growth = [[0, START_LEN * P], ...meals.map((m, i) => [dist[m.at], lenAfter(i + 1) * P])];
  const lenAt = (s) => growth.findLast(([at]) => at <= s)[1];
  growth.push([total, growth.at(-1)[1]]);
  const PERIOD = Math.ceil(total + MAX_LEN * P * 2);
  const times = growth.map(([s]) => f(s));

  const layer = (trim, width, color) => {
    const L = growth.map(([, len]) => n(Math.max(1, len - trim)));
    return `<use href="#way" stroke="${color}" stroke-width="${width}">${
      anim('stroke-dasharray', L.map((l) => `${l} ${n(PERIOD - l)}`), times)}${
      anim('stroke-dashoffset', growth.map(([s], i) => n(PERIOD - s + L[i])), times)}</use>`;
  };
  const edge = [[0, 5], [10, 8], [24, 11.5], [40, 13.5]], skin = [[2, 2.5], [11, 5.5], [25, 9], [41, 11]];
  const body = edge.map(([a, w]) => layer(a, w, t.edge)).join('') + skin.map(([a, w]) => layer(a, w, t.skin)).join('');

  let bands = '';
  for (let back = 20; back < MAX_LEN * P - 20; back += 11) {
    const born = growth.find(([, len]) => len - 30 >= back);
    if (!born) break;
    const show = born[0] === 0 ? '' : anim('opacity', [0, 1], [0, f(born[0])], ' calcMode="discrete"');
    bands += `<use href="#way" stroke-dasharray="3 ${PERIOD - 3}">${
      anim('stroke-dashoffset', [n(PERIOD + back), n(PERIOD + back - total)], [0, 1])}${show}</use>`;
  }

  // Every meal leaves the grid and shows as a lump until the tail has passed.
  let empty = '', prey = '', lumps = '';
  const at = ({ c, r }) => `x="${OX + c * P}" y="${OY + r * P}"`;
  for (const day of cal.days) empty += `<rect ${at(day)}/>`;
  const RESET = n(1 - 0.5 / dur, 5);
  meals.forEach((m) => {
    const s = dist[m.at], bite = f(s - 14), gone = f(s - 6), [x, y] = px([m.day.c, m.day.r]);
    prey += `<rect ${at(m.day)} fill="${t.cells[m.day.level]}">${
      anim('opacity', [1, 1, 0, 0, 1], [0, bite, gone, Math.max(gone, RESET), 1])}</rect>`;
    const from = f(s + 6), full = f(s + 16), out = f(s + lenAt(s) - 40), end = f(s + lenAt(s) - 14);
    lumps += `<circle cx="${x}" cy="${y}" r="0">${
      anim('r', [0, 0, 7 + m.day.level * 0.5, 7 + m.day.level * 0.5, 0, 0].map((v) => n(v)),
        [0, from, full, Math.max(full, out), Math.max(full, end), 1])}</circle>`;
  });

  // Month names where a new month starts, like on the profile.
  let months = '', last = -9;
  const firstOfWeek = new Map();
  for (const day of cal.days) if (!firstOfWeek.has(day.c) || day.r < firstOfWeek.get(day.c).r) firstOfWeek.set(day.c, day);
  for (let c = 0; c < cal.weeks; c++) {
    const m = firstOfWeek.get(c)?.date.slice(5, 7), before = firstOfWeek.get(c - 1)?.date.slice(5, 7);
    if (m && m !== before && c - last > 2 && c < cal.weeks - 1 && (c > 0 || firstOfWeek.get(3)?.date.slice(5, 7) === m)) {
      months += `<text x="${OX + c * P}" y="16">${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[m - 1]}</text>`;
      last = c;
    }
  }

  // The counter follows the meals. At most 60 readings, so busy years stay light.
  let sum = 0;
  const reads = [[0, 0], ...meals.map((m) => [dist[m.at], (sum += m.day.count)])];
  const every = Math.ceil(reads.length / 60);
  const ticks = reads.filter((_, i) => i % every === 0 || i === reads.length - 1);
  const fmt = (x) => x.toLocaleString('en-US');
  const BY = OY + ROWS * P + 26, BW = W - OX * 2;
  const counter = ticks.map(([s, v], i) => {
    const a = f(s), b = i + 1 < ticks.length ? f(ticks[i + 1][0]) : 1;
    const [vals, kt] = a === 0 ? [[1, 0], [0, b]] : b === 1 ? [[0, 1], [0, a]] : [[0, 1, 0], [0, a, b]];
    return `<text x="${OX}" y="${BY + 27}" opacity="${ticks.length > 1 ? 0 : 1}">${fmt(v)}${ticks.length > 1 ? anim('opacity', vals, kt, ' calcMode="discrete"') : ''}</text>`;
  }).join('');
  const meter = sum && anim('width', reads.map(([, v]) => n(BW * v / (sum || 1))).concat(BW), reads.map(([s]) => f(s)).concat(1));
  const top = meals.reduce((a, m) => (m.day.count > (a?.count ?? 0) ? m.day : a), null);
  const topDate = top && new Date(`${top.date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const summary = top ? `${meals.length} active days, biggest catch ${top.count} on ${topDate}` : 'No prey yet';
  // When the graph is empty of prey: a glow runs through the grid and the cobra calls it a day.
  const done = meals.length ? f(dist[meals.at(-1).at]) : 1, GLOW = 150;
  const swap = (on) => (meals.length ? anim('opacity', on ? [0, 1] : [1, 0], [0, done], ' calcMode="discrete"') : '');
  const finale = meals.length ? `<rect x="${-GLOW}" y="${OY - 4}" width="${GLOW}" height="${ROWS * P + 4}" fill="url(#glow)">${
    anim('x', [-GLOW, -GLOW, W, W], [0, done, RESET, 1])}</rect>` : '';
  const countWidth = fmt(sum).length * 11 + 8;

  const [sx, sy] = [OX + (cal.weeks - 1) * P, OY - 10];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t">
<title id="t">A cobra eating its way through ${fmt(cal.total)} contributions from the last year. ${summary}.</title>
<style>
text{font:12px -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;fill:${t.soft}}
.count text{font-size:19px;font-weight:600;fill:${t.text};font-variant-numeric:tabular-nums}
.still{display:none}
@media (prefers-reduced-motion:reduce){.move{display:none}.still{display:inline}}
</style>
<defs><path id="way" d="${d}"/><linearGradient id="glow"><stop stop-color="${t.accent}" stop-opacity="0"/><stop offset=".7" stop-color="${t.accent}" stop-opacity=".75"/><stop offset="1" stop-color="${t.accent}" stop-opacity="0"/></linearGradient></defs>
${months}
<g class="move">${finale}</g>
<g fill="${t.cells[0]}">${empty.replace(/\/>/g, ` width="${CELL}" height="${CELL}" rx="2.5"/>`)}</g>
<rect x="${OX}" y="${BY}" width="${BW}" height="4" rx="2" fill="${t.cells[0]}"/>
<text x="${OX + countWidth}" y="${BY + 26}">of ${fmt(cal.total)} contributions swallowed</text>
<g class="move" text-anchor="end"><text x="${W - OX}" y="${BY + 26}">${summary}${swap(false)}</text>${
  meals.length ? `<text x="${W - OX}" y="${BY + 26}" opacity="0">Full. Now for a long nap.${swap(true)}</text>` : ''}</g>
<g class="move">
<g>${prey.replace(/(<rect [^>]*)>/g, `$1 width="${CELL}" height="${CELL}" rx="2.5">`)}</g>
<rect x="${OX}" y="${BY}" width="0" height="4" rx="2" fill="${t.skin}">${meter || ''}</rect>
<g class="count">${counter}</g>
<g fill="${t.skin}" stroke="${t.edge}" stroke-width="1.3">${lumps}</g>
<g fill="none" stroke-linejoin="round">${body}<g stroke="${t.band}" stroke-width="8.5">${bands}</g></g>
<g><animateMotion dur="${dur}s" repeatCount="indefinite" rotate="auto" calcMode="linear" keyPoints="0;1" keyTimes="0;1"><mpath href="#way"/></animateMotion>
<path d="M20 0H27L31-3M27 0L31 3" fill="none" stroke="${t.tongue}" stroke-width="1.5" stroke-linecap="round"><animate attributeName="opacity" dur="1.1s" repeatCount="indefinite" calcMode="discrete" values="0;1;0;1;0" keyTimes="0;.45;.6;.7;.9"/></path>${HEAD(t)}
</g></g>
<g class="still">
<text x="${W - OX}" y="${BY + 26}" text-anchor="end">${summary}</text>
<g>${meals.map((m) => `<rect ${at(m.day)} width="${CELL}" height="${CELL}" rx="2.5" fill="${t.cells[m.day.level]}"/>`).join('')}</g>
<rect x="${OX}" y="${BY}" width="${BW}" height="4" rx="2" fill="${t.skin}"/><g class="count"><text x="${OX}" y="${BY + 27}">${fmt(sum)}</text></g>
<path d="M${sx - 130} ${sy}H${sx}" stroke="${t.edge}" stroke-width="13" stroke-linecap="round"/><path d="M${sx - 130} ${sy}H${sx}" stroke="${t.skin}" stroke-width="10.5" stroke-linecap="round"/><g transform="translate(${sx} ${sy})">${HEAD(t)}</g>
</g>
</svg>
`;
}

// ---------- 4. field notes ----------

export function drawNotes({ days }, languages, theme) {
  const t = THEMES[theme], W = 640, H = 236, X0 = 74, X1 = 622, MID = 150;
  const COLORS = [t.skin, t.accent, '#dd4a2c', '#2f9e78', '#e9dcff'];
  const h = habits(days);
  const facts = [[`${h.streak} days`, 'longest streak'], [h.month, `best month, ${h.monthCount} contributions`], [h.weekday, 'favourite day to hunt']];

  // The body is one wavy ribbon that narrows into a tail, cut up by language share.
  const mid = (x) => MID + 9 * Math.sin((x - X0) / 34);
  const half = (x) => 15 * Math.min(1, ((X1 - x) / 190) ** 0.7);
  const side = (x, dir) => {
    const slope = (9 / 34) * Math.cos((x - X0) / 34), l = Math.hypot(1, slope);
    return [n(x - (dir * half(x) * slope) / l, 1), n(mid(x) + (dir * half(x)) / l, 1)].join(' ');
  };
  const ribbon = (a, b) => {
    const steps = Math.max(2, Math.ceil((b - a) / 5));
    const xs = Array.from({ length: steps + 1 }, (_, i) => a + ((b - a) * i) / steps);
    return `M${xs.map((x) => side(x, -1)).join('L')}L${[...xs].reverse().map((x) => side(x, 1)).join('L')}Z`;
  };
  const spots = [];
  let x = X0, segments = '', labels = '', bands = '';
  languages.forEach(({ name, share }, i) => {
    const end = i === languages.length - 1 ? X1 : x + share * (X1 - X0);
    segments += `<path d="${ribbon(x, end)}" fill="${COLORS[i]}"/>`;
    spots.push({ name, share, x, width: Math.max(30, name.length * 8.4) });
    x = end;
  });
  // Labels start under their own stretch of cobra, then make room for each other from the right.
  let limit = W - 6;
  for (const spot of [...spots].reverse()) {
    spot.x = Math.min(spot.x, limit - spot.width);
    limit = spot.x - 12;
  }
  for (const spot of spots) {
    labels += `<text class="name" x="${n(spot.x, 1)}" y="202">${spot.name}</text><text x="${n(spot.x, 1)}" y="222">${Math.round(spot.share * 100)}%</text>`;
  }
  for (let b = X0 + 40; b < X1 - 24; b += 19) bands += `M${side(b, -1)}L${side(b, 1)}`;
  const mix = languages.map((l) => `${l.name} ${Math.round(l.share * 100)}%`).join(', ');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t">
<title id="t">Longest streak ${h.streak} days. Best month ${h.month} with ${h.monthCount} contributions. Favourite day ${h.weekday}. Public code: ${mix || 'none yet'}.</title>
<style>
text{font:14px -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;fill:${t.soft}}
.big{font-size:29px;font-weight:600;fill:${t.text}}.name{font-weight:600;fill:${t.text}}
.tongue{animation:flick 3.4s infinite}@keyframes flick{0%,8%,16%,to{opacity:0}2%,6%,10%,14%{opacity:1}}
@media (prefers-reduced-motion:reduce){.tongue{animation:none}}
</style>
${facts.map(([big, small], i) => `<text class="big" x="${[8, 200, 446][i]}" y="38">${big}</text><text x="${[8, 200, 446][i]}" y="62">${small}</text>`).join('\n')}
${languages.length ? `<path d="${ribbon(X0 - 8, X1)}" fill="${t.edge}" stroke="${t.edge}" stroke-width="4" stroke-linejoin="round"/>${segments}
<path d="${bands}" stroke="${t.edge}" stroke-width="3.5" fill="none"/>
<g transform="translate(${X0 - 8} ${n(mid(X0 - 8), 1)}) rotate(195) scale(2.1)"><path class="tongue" d="M20 0H26L29-3M26 0L29 3" fill="none" stroke="${t.tongue}" stroke-width="1.3" stroke-linecap="round"/>${HEAD(t)}</g>
${labels}` : ''}
</svg>
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [user, out = 'dist'] = process.argv.slice(2);
  if (!user) { console.error('Usage: node scripts/hunt.mjs <github-user> <output-folder>'); process.exit(1); }
  const { cal, repos } = await load(user, process.env.GITHUB_TOKEN);
  const languages = languageShares(repos, user);
  await mkdir(out, { recursive: true });
  for (const theme of Object.keys(THEMES)) {
    await writeFile(`${out}/hunt-${theme}.svg`, draw(cal, theme));
    await writeFile(`${out}/notes-${theme}.svg`, drawNotes(cal, languages, theme));
  }
  console.log(`${user}: ${cal.total} contributions on ${cal.days.filter((d) => d.level).length} days, ${languages.map((l) => `${l.name} ${Math.round(l.share * 100)}%`).join(', ')}`);
}
