'use strict';
// Integration-specific guarantees added when merging candidates A, B and C.
const test = require('node:test');
const assert = require('node:assert/strict');
const AL = require('../public/js/layout-engine.js');
const M = require('../public/js/model.js');
const S = require('../public/js/samples.js');

test('every built-in sample (A curated + B stress + C stress) meets the hard layout constraints', () => {
  for (const { name } of S.list) {
    for (const shapeMode of ['uml', 'rect']) {
      const out = AL.layout(S.get(name), { shapeMode });
      const m = AL.computeMetrics(out, shapeMode);
      assert.equal(m.nodeOverlaps, 0, `${name}/${shapeMode} overlaps`);
      assert.equal(m.nodesOutsideLane, 0, `${name}/${shapeMode} outside lane`);
      assert.equal(m.edgeNodeIntersections, 0, `${name}/${shapeMode} edge through node`);
      assert.equal(out.nodes.length, S.get(name).nodes.length);
      assert.equal(out.edges.length, S.get(name).edges.length);
    }
  }
});

test('smart layout never has more crossings than the naive baseline (B-style comparison)', () => {
  for (const { name } of S.list) {
    const { doc } = M.prepare(S.get(name));
    const smart = AL.computeMetrics(doc);
    assert.ok(doc.meta.naiveMetrics, name + ' has a baseline');
    assert.ok(smart.crossings <= doc.meta.naiveMetrics.crossings, `${name}: ${smart.crossings} > ${doc.meta.naiveMetrics.crossings}`);
  }
});

test('layout modes (C-style fast / balanced / quality) are deterministic and ordered by effort', () => {
  const d = S.get('b-payment-recovery');
  const res = {};
  for (const mode of ['fast', 'balanced', 'quality']) {
    const a = AL.layout(d, { mode }), b = AL.layout(d, { mode });
    assert.equal(a.layout.mode, mode);
    assert.deepEqual(a.edges.map(e => e.waypoints), b.edges.map(e => e.waypoints), mode + ' deterministic');
    res[mode] = AL.computeMetrics(a).crossings;
  }
  assert.ok(res.balanced <= res.fast);
  assert.ok(res.quality <= res.balanced);
});

test('crossing-aware rerouting removes crossings without creating shared runs or node hits', () => {
  for (const name of ['b-payment-recovery', 'b-service-provisioning', 'c-larger-graph']) {
    const off = AL.layout(S.get(name), { shapeMode: 'rect', routeRefinePasses: 0 });
    const on = AL.layout(S.get(name), { shapeMode: 'rect' });
    const mOff = AL.computeMetrics(off, 'rect'), mOn = AL.computeMetrics(on, 'rect');
    assert.ok(mOn.crossings <= mOff.crossings, name);
    assert.ok(mOn.collinearOverlaps <= mOff.collinearOverlaps, name);
    assert.equal(mOn.edgeNodeIntersections, 0, name);
    for (const e of on.edges) {
      const nm = new Map(on.nodes.map(n => [n.id, n]));
      const pts = AL.edgePolyline(e, nm.get(e.from), nm.get(e.to), 'rect');
      for (let i = 0; i + 1 < pts.length; i++) {
        assert.ok(Math.abs(pts[i].x - pts[i + 1].x) < 0.01 || Math.abs(pts[i].y - pts[i + 1].y) < 0.01, 'orthogonal');
      }
    }
  }
});

test('dragging a node keeps all incident edges orthogonal (B left diagonal segments)', () => {
  const { doc } = M.prepare(S.get('b-incident'));
  for (const n of doc.nodes.slice()) {
    M.moveNode(doc, n.id, n.x + 15, n.y + 37);
    for (const e of doc.edges) {
      if (e.from !== n.id && e.to !== n.id) continue;
      const pts = M.edgePoints(doc, e);
      for (let i = 0; i + 1 < pts.length; i++) {
        assert.ok(Math.abs(pts[i].x - pts[i + 1].x) < 0.01 || Math.abs(pts[i].y - pts[i + 1].y) < 0.01, `${e.id} after moving ${n.id}`);
      }
    }
  }
});

test('a dragged segment can never pull its connecting leg back through the node', () => {
  const { doc } = M.prepare(S.get('order-fulfilment'));
  for (const e of doc.edges) {
    const pts = M.edgePoints(doc, e);
    for (let i = 0; i + 1 < pts.length; i++) {
      for (const delta of [400, -400]) {
        const copy = JSON.parse(JSON.stringify(e));
        const drag = M.beginSegmentDrag(doc, copy, i);
        if (!drag) continue;
        M.dragSegment(copy, drag, drag.origin + delta);
        M.endSegmentDrag(copy, drag);
        const after = M.edgePoints(doc, copy);
        const s = M.nodeById(doc, e.from), t = M.nodeById(doc, e.to);
        for (let k = 0; k + 1 < after.length; k++) {
          for (const [node, skip] of [[s, 0], [t, after.length - 2]]) {
            if (k === skip || e.from === e.to) continue;
            assert.ok(!AL.segmentHitsBox(after[k], after[k + 1], node), `${e.id} seg ${i} delta ${delta}`);
          }
        }
      }
    }
  }
});
