// Build one neutral corpus from the three projects' samples.
// Neutral format: lanes[{id,label}], nodes[{id,label,laneId,type,width,height}], edges[{id,source,target}]
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const [aRoot, bRoot, cRoot, out] = process.argv.slice(2);
const AL = require(path.join(aRoot, 'public/js/layout-engine.js'));
const S = require(path.join(aRoot, 'public/js/samples.js'));

function size(n) { return AL.nodeSize({ label: n.label, type: n.type }, true, 'rect'); }
function finish(name, src, g) {
  g.nodes.forEach(n => Object.assign(n, size(n)));
  return { name, src, ...g };
}
const corpus = [];
// A samples
for (const f of fs.readdirSync(path.join(aRoot, 'samples'))) {
  const d = JSON.parse(fs.readFileSync(path.join(aRoot, 'samples', f), 'utf8'));
  corpus.push(finish(f.replace('.json', ''), 'A', {
    lanes: (d.lanes || d.swimlanes).map(l => ({ id: l.id, label: l.name || l.id })),
    nodes: d.nodes.map(n => ({ id: n.id, label: n.label || '', laneId: n.lane || n.swimlane, type: n.type || 'action' })),
    edges: d.edges.map((e, i) => ({ id: e.id || 'e' + i, source: e.from || e.source, target: e.to || e.target })),
  }));
}
// B examples + stress
for (const dir of ['examples', 'examples/stress']) {
  for (const f of fs.readdirSync(path.join(bRoot, dir)).filter(x => x.endsWith('.json'))) {
    const d = JSON.parse(fs.readFileSync(path.join(bRoot, dir, f), 'utf8'));
    corpus.push(finish((dir.includes('stress') ? 'stress-' : '') + f.replace('.json', ''), 'B', {
      lanes: d.lanes.map(l => ({ id: l.id, label: l.label || l.id })),
      nodes: d.nodes.map(n => ({ id: n.id, label: n.label || n.id, laneId: n.laneId, type: n.type || 'action' })),
      edges: d.edges.map((e, i) => ({ id: e.id || 'e' + i, source: e.source, target: e.target })),
    }));
  }
}
// C stress cases (python)
const py = `
import json,sys
sys.path.insert(0, sys.argv[1])
from stress_test import cases
out=[]
for name,nodes,edges,lanes,mem,budget in cases():
    out.append(dict(name=name,nodes=nodes,edges=edges,lanes=lanes,mem=mem))
print(json.dumps(out))`;
const cc = JSON.parse(execFileSync('python3', ['-c', py, cRoot], { cwd: cRoot }).toString());
for (const c of cc) {
  corpus.push(finish('C-' + c.name, 'C', {
    lanes: c.lanes.map(l => ({ id: l, label: l })),
    nodes: c.nodes.map(n => ({ id: n, label: 'Task ' + n, laneId: c.mem[n], type: 'action' })),
    edges: c.edges.map((e, i) => ({ id: 'e' + i, source: e[0], target: e[1] })),
  }));
}
// random (A generator)
for (const [n, e, l, loops, seeds] of [[30, 40, 4, 2, 3], [60, 80, 5, 3, 3], [100, 140, 6, 4, 2]]) {
  for (let s = 1; s <= seeds; s++) {
    const d = S.randomDiagram({ nodes: n, edges: e, lanes: l, loops, seed: s });
    corpus.push(finish(d.name, 'rand', {
      lanes: d.lanes.map(x => ({ id: x.id, label: x.name })),
      nodes: d.nodes.map(x => ({ id: x.id, label: x.label, laneId: x.lane, type: x.type })),
      edges: d.edges.map(x => ({ id: x.id, source: x.from, target: x.to })),
    }));
  }
}
fs.writeFileSync(out, JSON.stringify(corpus));
console.log(corpus.length, 'diagrams', corpus.map(c => `${c.name}(${c.nodes.length}/${c.edges.length}/${c.lanes.length})`).join(' '));
