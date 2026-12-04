// Unified, engine-independent geometry metrics.
'use strict';
const fs = require('fs');
const EPS = 0.5;

function compact(pts) {
  const p = [];
  for (const q of pts) {
    const last = p[p.length - 1];
    if (last && Math.abs(last.x - q.x) < 1e-6 && Math.abs(last.y - q.y) < 1e-6) continue;
    p.push({ x: q.x, y: q.y });
  }
  // drop collinear middle points
  const r = [];
  for (const q of p) {
    while (r.length >= 2) {
      const a = r[r.length - 2], b = r[r.length - 1];
      const cross = (b.x - a.x) * (q.y - b.y) - (b.y - a.y) * (q.x - b.x);
      const dot = (b.x - a.x) * (q.x - b.x) + (b.y - a.y) * (q.y - b.y);
      if (Math.abs(cross) < 1e-6 && dot >= 0) r.pop(); else break;
    }
    r.push(q);
  }
  return r;
}
function segs(p) { const s = []; for (let i = 1; i < p.length; i++) s.push([p[i - 1], p[i]]); return s; }
function orient(a, b, c) { const v = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x); return Math.abs(v) < 1e-9 ? 0 : Math.sign(v); }
function properCross(a, b, c, d) {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}
function collinearOverlap(a, b, c, d) {
  if (orient(a, b, c) !== 0 || orient(a, b, d) !== 0) return 0;
  const horiz = Math.abs(a.y - b.y) < 1e-6;
  const k = horiz ? 'x' : 'y';
  const lo = Math.max(Math.min(a[k], b[k]), Math.min(c[k], d[k]));
  const hi = Math.min(Math.max(a[k], b[k]), Math.max(c[k], d[k]));
  return Math.max(0, hi - lo);
}
// does segment pass through interior of box (shrunk by EPS)?
function segHitsBox(a, b, n, shrink) {
  const x0 = n.x + shrink, y0 = n.y + shrink, x1 = n.x + n.width - shrink, y1 = n.y + n.height - shrink;
  if (x1 <= x0 || y1 <= y0) return false;
  // Liang–Barsky clip
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  const p = [-dx, dx, -dy, dy], q = [a.x - x0, x1 - a.x, a.y - y0, y1 - a.y];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) { if (q[i] <= 0) return false; continue; }
    const t = q[i] / p[i];
    if (p[i] < 0) { if (t > t0) t0 = t; } else if (t < t1) t1 = t;
    if (t0 >= t1) return false;
  }
  return t1 - t0 > 1e-9;
}

function measure(r) {
  const nodes = r.nodes;
  const nm = new Map(nodes.map(n => [n.id, n]));
  const lanes = new Map((r.lanes || []).map(l => [l.id, l]));
  let overlaps = 0;
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = nodes[i], b = nodes[j];
    if (a.x < b.x + b.width - EPS && b.x < a.x + a.width - EPS && a.y < b.y + b.height - EPS && b.y < a.y + a.height - EPS) overlaps++;
  }
  let outsideLane = 0;
  for (const n of nodes) {
    const l = lanes.get(n.laneId);
    if (l && (n.x < l.x - EPS || n.x + n.width > l.x + l.width + EPS)) outsideLane++;
  }
  const routes = r.routes.map(e => ({ ...e, pts: compact(e.pts) }));
  routes.forEach(e => { e.S = segs(e.pts); });
  let length = 0, bends = 0, nonOrtho = 0, edgeNode = 0, selfPierce = 0, obstructed = 0;
  for (const e of routes) {
    for (const [a, b] of e.S) {
      length += Math.hypot(b.x - a.x, b.y - a.y);
      if (Math.abs(a.x - b.x) > 1e-6 && Math.abs(a.y - b.y) > 1e-6) nonOrtho++;
    }
    bends += Math.max(0, e.pts.length - 2);
    let hit = false;
    for (const n of nodes) {
      const own = n.id === e.source || n.id === e.target;
      if (e.S.some(([a, b]) => segHitsBox(a, b, n, own ? 2 : EPS))) {
        if (own) selfPierce++; else { edgeNode++; hit = true; }
      }
    }
    if (hit) obstructed++;
  }
  let crossings = 0, sharedRuns = 0, sharedBundle = 0;
  for (let i = 0; i < routes.length; i++) for (let j = i + 1; j < routes.length; j++) {
    let ov = 0;
    for (const [a, b] of routes[i].S) for (const [c, d] of routes[j].S) {
      if (properCross(a, b, c, d)) crossings++;
      ov += collinearOverlap(a, b, c, d);
    }
    if (ov > 4) {
      const ri = routes[i], rj = routes[j];
      const shareEnd = ri.source === rj.source || ri.target === rj.target || ri.source === rj.target || ri.target === rj.source;
      if (shareEnd) sharedBundle++; else sharedRuns++;
    }
  }
  let maxX = 0, maxY = 0, minX = Infinity, minY = Infinity;
  for (const n of nodes) { minX = Math.min(minX, n.x); minY = Math.min(minY, n.y); maxX = Math.max(maxX, n.x + n.width); maxY = Math.max(maxY, n.y + n.height); }
  for (const e of routes) for (const p of e.pts) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  return { crossings, edgeNode, obstructed, selfPierce, overlaps, outsideLane, sharedRuns, sharedBundle, nonOrtho, bends, length: Math.round(length), area: Math.round((maxX - minX) * (maxY - minY) / 1000), timeMs: r.timeMs };
}
module.exports = { measure };

if (require.main === module) {
  const corpus = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const engines = process.argv.slice(3).map(s => { const [name, f] = s.split('='); return [name, JSON.parse(fs.readFileSync(f, 'utf8'))]; });
  const KEYS = ['crossings', 'edgeNode', 'selfPierce', 'overlaps', 'outsideLane', 'sharedRuns', 'sharedBundle', 'nonOrtho', 'bends', 'length', 'area', 'timeMs'];
  const all = {};
  const tot = Object.fromEntries(engines.map(([n]) => [n, Object.fromEntries(KEYS.map(k => [k, 0]))]));
  const wins = Object.fromEntries(engines.map(([n]) => [n, 0]));
  const errs = Object.fromEntries(engines.map(([n]) => [n, 0]));
  let rows = '| diagram | N/E/L | ' + engines.map(([n]) => n).join(' | ') + ' |\n|---|---|' + engines.map(() => '---').join('|') + '|\n';
  for (const g of corpus) {
    const cells = [];
    const ms = {};
    for (const [n, res] of engines) {
      const r = res[g.name];
      if (!r || r.error) { errs[n]++; cells.push('ERR'); continue; }
      const m = measure(r);
      ms[n] = m;
      for (const k of KEYS) tot[n][k] += m[k];
      cells.push(`X${m.crossings} N${m.edgeNode} S${m.selfPierce} O${m.overlaps} R${m.sharedRuns}/${m.sharedBundle} b${m.bends} L${m.length} ${m.timeMs.toFixed(0)}ms`);
    }
    // lexicographic winner: overlaps, edgeNode+selfPierce, crossings, sharedRuns, length
    const key = m => [m.overlaps, m.edgeNode + m.selfPierce, m.crossings + m.sharedRuns, m.bends + m.length / 100];
    const best = Object.entries(ms).sort((a, b) => { const x = key(a[1]), y = key(b[1]); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; })[0];
    if (best) wins[best[0]]++;
    all[g.name] = ms;
    rows += `| ${g.name} | ${g.nodes.length}/${g.edges.length}/${g.lanes.length} | ${cells.join(' | ')} |\n`;
  }
  console.log(rows);
  console.log('\nTOTALS over', corpus.length, 'diagrams');
  console.log('| engine | ' + KEYS.join(' | ') + ' | best-of | errors |');
  for (const [n] of engines) console.log(`| ${n} | ${KEYS.map(k => k === 'timeMs' ? tot[n][k].toFixed(0) : Math.round(tot[n][k])).join(' | ')} | ${wins[n]} | ${errs[n]} |`);
  if (process.argv.includes('--json')) fs.writeFileSync('measure.json', JSON.stringify(all));
}
