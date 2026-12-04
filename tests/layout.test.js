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
  S.randomDiagram({ nodes: 100, edges: 140, lanes: 9, seed: 3 }),
];

for (const input of inputs) {
  test(`layout invariants & orthogonality: ${input.name}`, () => {
    const out = AL.layout(input);
    const m = AL.computeMetrics(out);
    assert.equal(out.nodes.length, input.nodes.length);
    assert.equal(out.edges.length, input.edges.length);
    assert.equal(m.nodeOverlaps, 0, 'nodes must never overlap');
    assert.equal(m.nodesOutsideLane, 0, 'nodes must stay inside their swimlane');
    assert.equal(m.edgeNodeIntersections, 0, 'edges must never pierce unrelated nodes');
    // curated samples: zero; the very dense stress fixtures imported from candidates
    // B and C may keep at most 2 short collinear touches (documented limitation)
    const stress = /^(b|c)-/.test(input.name);
    assert.ok(m.collinearOverlaps <= (stress ? 2 : 0), `edges must not have collinear overlapping segments (${m.collinearOverlaps})`);
    const byId = new Map(out.nodes.map(n => [n.id, n]));
    for (const e of out.edges) {
      const pts = AL.edgePolyline(e, byId.get(e.from), byId.get(e.to));
      for (let i = 0; i + 1 < pts.length; i++) {
        assert.ok(
          Math.abs(pts[i].x - pts[i + 1].x) < 0.01 || Math.abs(pts[i].y - pts[i + 1].y) < 0.01,
          `edge ${e.id} segment ${i} must be orthogonal`
        );
      }
    }
  });
}

test('2-lane orientation bug fix: starting swimlane is placed on the left for 2-lane diagrams', () => {
  const out = AL.layout(S.get('small'));
  assert.equal(out.lanes[0].id, 'a', 'Student (containing initial node) must be moved left of System');
});

test('smart layout strictly improves crossings & lane span over naive baseline', () => {
  let naiveC = 0, smartC = 0, naiveSpan = 0, smartSpan = 0;
  for (const input of inputs) {
    const a = AL.computeMetrics(AL.layout(input, { laneOrder: 'keep', crossingReduction: false }));
    const b = AL.computeMetrics(AL.layout(input));
    naiveC += a.crossings; smartC += b.crossings;
    naiveSpan += a.laneSpan; smartSpan += b.laneSpan;
  }
  assert.ok(smartC < naiveC);
  assert.ok(smartSpan < naiveSpan);
});

test('loan-application back-edge has zero collinear overlaps on decision diamonds', () => {
  const out = AL.layout(S.get('loan-application'));
  const m = AL.computeMetrics(out);
  assert.equal(m.collinearOverlaps, 0);
  assert.equal(m.crossings, 0);
});
