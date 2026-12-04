'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const AL = require('../public/js/layout-engine.js');
const S = require('../public/js/samples.js');

const inputs = [
  ...S.list.map(s => S.get(s.name)),
  S.randomDiagram({ nodes: 30, edges: 40, lanes: 4, seed: 1 }),
  S.randomDiagram({ nodes: 30, edges: 40, lanes: 4, seed: 7 }),
  S.randomDiagram({ nodes: 60, edges: 80, lanes: 5, seed: 2 }),
  S.randomDiagram({ nodes: 100, edges: 140, lanes: 9, seed: 3 }), // > exhaustive limit -> heuristic search
];

for (const input of inputs) {
  test(`layout invariants: ${input.name}`, () => {
    const out = AL.layout(input);
    const m = AL.computeMetrics(out);
    assert.equal(out.nodes.length, input.nodes.length);
    assert.equal(out.edges.length, input.edges.length);
    assert.equal(m.nodeOverlaps, 0, 'nodes must not overlap');
    assert.equal(m.nodesOutsideLane, 0, 'every node stays inside its lane');
    assert.equal(m.edgeNodeIntersections, 0, 'edges never pass through nodes');
    for (const n of out.nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && n.width > 0 && n.height > 0);
    // lane order is a permutation of the input lanes
    assert.deepEqual(out.lanes.map(l => l.id).sort(), input.lanes.map(l => l.id).sort());
    // the flow goes top-down: only reversed (loop) edges point upwards
    assert.equal(m.upwardEdges, out.layout.reversedEdges);
  });

  test(`edge geometry is orthogonal and attached to ports: ${input.name}`, () => {
    const out = AL.layout(input);
    const byId = new Map(out.nodes.map(n => [n.id, n]));
    for (const e of out.edges) {
      const s = byId.get(e.from), t = byId.get(e.to);
      const pts = [AL.portPoint(s, e.sourcePort), ...e.waypoints, AL.portPoint(t, e.targetPort)];
      for (let i = 0; i + 1 < pts.length; i++) {
        const axisAligned = Math.abs(pts[i].x - pts[i + 1].x) < 0.01 || Math.abs(pts[i].y - pts[i + 1].y) < 0.01;
        assert.ok(axisAligned, `edge ${e.id} segment ${i} is not orthogonal`);
      }
    }
  });
}

test('smart layout beats the naive layout (input lane order, no crossing reduction)', () => {
  let naive = 0, smart = 0, naiveSpan = 0, smartSpan = 0;
  for (const input of inputs) {
    const a = AL.computeMetrics(AL.layout(input, { laneOrder: 'keep', crossingReduction: false }));
    const b = AL.computeMetrics(AL.layout(input));
    naive += a.crossings; smart += b.crossings; naiveSpan += a.laneSpan; smartSpan += b.laneSpan;
    assert.ok(b.crossings <= a.crossings, `${input.name}: ${b.crossings} > ${a.crossings}`);
  }
  assert.ok(smart < naive, `total crossings ${smart} vs ${naive}`);
  assert.ok(smartSpan < naiveSpan, `lane span ${smartSpan} vs ${naiveSpan}`);
});

test('lane order optimisation fixes a deliberately bad lane order', () => {
  const input = S.get('order-fulfilment');
  const keep = AL.layout(input, { laneOrder: 'keep' });
  const opt = AL.layout(input);
  assert.ok(AL.computeMetrics(opt).crossings < AL.computeMetrics(keep).crossings);
  assert.equal(AL.computeMetrics(opt).crossings, 0);
  // the start node's lane is placed on the left (reading direction)
  assert.equal(opt.lanes[0].id === 'customer' || opt.lanes[1].id === 'customer', true);
});

test('lane order: interleaved lanes are separated correctly', () => {
  // A talks only to B, C only to D; input order A C B D forces long edges
  const lanes = ['A', 'C', 'B', 'D'].map(id => ({ id }));
  const nodes = [], edges = [];
  for (let i = 0; i < 6; i++) {
    nodes.push({ id: 'a' + i, lane: i % 2 ? 'B' : 'A' }, { id: 'c' + i, lane: i % 2 ? 'D' : 'C' });
    if (i) edges.push({ id: 'ea' + i, from: 'a' + (i - 1), to: 'a' + i }, { id: 'ec' + i, from: 'c' + (i - 1), to: 'c' + i });
  }
  const out = AL.layout({ lanes, nodes, edges });
  const order = out.lanes.map(l => l.id).join('');
  assert.ok(['ABCD', 'BADC', 'ABDC', 'BACD', 'CDAB', 'DCBA', 'CDBA', 'DCAB'].includes(order), order);
  assert.equal(AL.computeMetrics(out).crossings, 0);
});

test('cycles are handled: back edges are reversed and routed upward', () => {
  const input = {
    lanes: [{ id: 'L' }],
    nodes: ['s', 'a', 'b', 'c'].map(id => ({ id, lane: 'L', label: id, type: id === 's' ? 'initial' : 'action' })),
    edges: [{ id: '1', from: 's', to: 'a' }, { id: '2', from: 'a', to: 'b' }, { id: '3', from: 'b', to: 'c' }, { id: '4', from: 'c', to: 'a' }],
  };
  const out = AL.layout(input);
  assert.equal(out.layout.reversedEdges, 1);
  const y = id => out.nodes.find(n => n.id === id).y;
  assert.ok(y('s') < y('a') && y('a') < y('b') && y('b') < y('c'));
});

test('self loops, isolated nodes, empty lanes and empty diagrams do not crash', () => {
  const out = AL.layout({
    lanes: [{ id: 'A' }, { id: 'B' }, { id: 'Empty' }],
    nodes: [{ id: 'x', lane: 'A' }, { id: 'y', lane: 'B' }, { id: 'lonely', lane: 'B' }],
    edges: [{ id: 'e1', from: 'x', to: 'x' }, { id: 'e2', from: 'x', to: 'y' }],
  });
  assert.equal(out.lanes.length, 3);
  assert.equal(out.edges.find(e => e.id === 'e1').waypoints.length, 2);
  const empty = AL.layout({ lanes: [], nodes: [], edges: [] });
  assert.equal(empty.nodes.length, 0);
});

test('layout is deterministic', () => {
  const input = S.randomDiagram({ seed: 11 });
  assert.equal(JSON.stringify(AL.layout(input).nodes), JSON.stringify(AL.layout(input).nodes));
});

test('extra fields from other teams are preserved', () => {
  const out = AL.layout({
    lanes: [{ id: 'A', color: 'red' }],
    nodes: [{ id: 'n', lane: 'A', label: 'x', itgRef: 'P1.3' }],
    edges: [],
  });
  assert.equal(out.nodes[0].itgRef, 'P1.3');
  assert.equal(out.lanes[0].color, 'red');
});

test('A* router avoids obstacles', () => {
  const s = { x: 0, y: 0, width: 100, height: 40, type: 'action' };
  const t = { x: 0, y: 300, width: 100, height: 40, type: 'action' };
  const block = { x: -20, y: 140, width: 140, height: 40, type: 'action' };
  const r = AL.routeEdge(s, t, [s, t, block]);
  const m = AL.computeMetrics({
    lanes: [{ id: 'L', order: 0, width: 400 }],
    nodes: [Object.assign({ id: 's', lane: 'L' }, s), Object.assign({ id: 't', lane: 'L' }, t), Object.assign({ id: 'b', lane: 'L' }, block)],
    edges: [Object.assign({ id: 'e', from: 's', to: 't' }, r)],
  });
  assert.equal(m.edgeNodeIntersections, 0);
  assert.ok(r.waypoints.length >= 2);
});

test('performance: 200 nodes / 280 edges / 8 lanes under 2 seconds', () => {
  const input = S.randomDiagram({ nodes: 200, edges: 280, lanes: 8, seed: 5 });
  const t0 = Date.now();
  AL.layout(input);
  assert.ok(Date.now() - t0 < 2000);
});
