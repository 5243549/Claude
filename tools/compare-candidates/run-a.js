'use strict';
const fs = require('fs');
const path = require('path');
const [root, corpusFile, out, label] = process.argv.slice(2);
const AL = require(path.join(root, 'public/js/layout-engine.js'));
const corpus = JSON.parse(fs.readFileSync(corpusFile, 'utf8'));
const res = {};
for (const g of corpus) {
  const input = {
    lanes: g.lanes.map(l => ({ id: l.id, name: l.label })),
    nodes: g.nodes.map(n => ({ id: n.id, lane: n.laneId, label: n.label, type: n.type })),
    edges: g.edges.map(e => ({ id: e.id, from: e.source, to: e.target })),
  };
  const times = [];
  let o;
  for (let i = 0; i < 3; i++) {
    const t = process.hrtime.bigint();
    o = AL.layout(input, { shapeMode: 'rect' });
    times.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  times.sort((a, b) => a - b);
  const nm = new Map(o.nodes.map(n => [n.id, n]));
  const lanes = o.lanes.slice().sort((a, b) => a.order - b.order);
  let lx = 0;
  const laneBoxes = lanes.map(l => { const b = { id: l.id, x: lx, y: 0, width: l.width, height: l.height }; lx += l.width; return b; });
  res[g.name] = {
    nodes: o.nodes.map(n => ({ id: n.id, laneId: n.lane, x: n.x, y: n.y, width: n.width, height: n.height })),
    lanes: laneBoxes,
    routes: o.edges.map(e => ({ id: e.id, source: e.from, target: e.to, pts: AL.edgePolyline(e, nm.get(e.from), nm.get(e.to), 'rect') })),
    timeMs: times[1],
  };
}
fs.writeFileSync(out, JSON.stringify(res));
console.log(label || 'A', 'done');
