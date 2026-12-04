'use strict';
// Cross-format compatibility with the two other candidate implementations:
//   B (ES-module web app): edges carry `route` = full absolute polyline, canvas origin (42, 24)
//   C (Python/Flask):      edges carry absolute `sourcePort`/`targetPort` {x,y} + `layoutStatus`
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const AL = require('../public/js/layout-engine.js');
const M = require('../public/js/model.js');
const load = f => JSON.parse(require('fs').readFileSync(path.join(__dirname, '../samples/interop', f), 'utf8'));

test('B saved file is restored without re-layout and every edge endpoint lands exactly', () => {
  const src = load('b-saved-edited-order.json');
  const { doc, mode } = M.prepare(src, { shapeMode: 'uml' });
  assert.equal(mode, 'restored');
  assert.equal(doc.meta.shapeMode, 'rect');
  const dx = Math.min(...src.lanes.map(l => l.x)), dy = Math.min(...src.lanes.map(l => l.y));
  for (const e of src.edges) {
    const pts = M.edgePoints(doc, doc.edges.find(x => x.id === e.id));
    const a = e.route[0], z = e.route[e.route.length - 1];
    assert.ok(Math.hypot(pts[0].x - (a.x - dx), pts[0].y - (a.y - dy)) < 0.01, e.id + ' start');
    assert.ok(Math.hypot(pts.at(-1).x - (z.x - dx), pts.at(-1).y - (z.y - dy)) < 0.01, e.id + ' end');
  }
  const m = AL.computeMetrics(doc, 'rect');
  assert.equal(m.nodesOutsideLane, 0);
  assert.equal(M.serialize(doc).layoutStatus, 'manual');
});

test('C layout result is restored pixel-exactly (ports + waypoints)', () => {
  const src = load('c-layout-result.json');
  const { doc, mode } = M.prepare(src);
  assert.equal(mode, 'restored');
  for (const e of src.edges) {
    const pts = M.edgePoints(doc, doc.edges.find(x => x.id === e.id));
    const want = [e.sourcePort, ...e.waypoints, e.targetPort];
    assert.equal(pts.length, want.length, e.id);
    want.forEach((p, i) => assert.ok(Math.hypot(p.x - pts[i].x, p.y - pts[i].y) < 0.01, e.id));
  }
  assert.equal(AL.computeMetrics(doc, 'rect').crossings, src.layoutMetrics.crossings);
});

test('C "unlaid" document is auto-laid-out; export carries layoutStatus and absolute route', () => {
  const { doc, mode } = M.prepare(load('c-unlaid-example.json'));
  assert.equal(mode, 'auto');
  const out = M.serialize(doc);
  assert.equal(out.layoutStatus, 'auto');
  for (const e of out.edges) {
    assert.ok(e.route.length >= 2);
    for (let i = 0; i + 1 < e.route.length; i++) {
      const a = e.route[i], b = e.route[i + 1];
      assert.ok(Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01, 'orthogonal route');
    }
  }
  // own export -> re-import is byte-identical (route is regenerated, never trusted over waypoints)
  const again = M.serialize(M.prepare(JSON.parse(JSON.stringify(out))).doc);
  assert.deepEqual(again.edges, out.edges);
  assert.deepEqual(again.nodes, out.nodes);
});

test('unknown lane reference produces a warning instead of failing silently', () => {
  const { warnings } = M.normalize({ lanes: [{ id: 'a' }], nodes: [{ id: 'x', lane: 'q' }], edges: [] });
  assert.ok(warnings.some(w => w.includes('unknown lane')));
});
