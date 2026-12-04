import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, corpusFile, out] = process.argv.slice(2);
const { optimizeLayout } = await import(pathToFileURL(path.join(root, 'src/layout.js')).href);
const { parseDiagram } = await import(pathToFileURL(path.join(root, 'src/model.js')).href);
const corpus = JSON.parse(fs.readFileSync(corpusFile, 'utf8'));
const res = {};
for (const g of corpus) {
  const input = parseDiagram(JSON.stringify({ version: 1, title: g.name, lanes: g.lanes, nodes: g.nodes, edges: g.edges }));
  const times = [];
  let d;
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    d = optimizeLayout(input).diagram;
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  res[g.name] = {
    nodes: d.nodes.map(n => ({ id: n.id, laneId: n.laneId, x: n.x, y: n.y, width: n.width, height: n.height })),
    lanes: d.lanes.map(l => ({ id: l.id, x: l.x, y: l.y, width: l.width, height: l.height })),
    routes: d.edges.map(e => ({ id: e.id, source: e.source, target: e.target, pts: e.route })),
    timeMs: times[1],
  };
  process.stderr.write('.');
}
fs.writeFileSync(out, JSON.stringify(res));
console.log('B done');
