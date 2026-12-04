'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const AL = require('../public/js/layout-engine.js');
const M = require('../public/js/model.js');
const S = require('../public/js/samples.js');

const geometry = doc => JSON.stringify({
  lanes: M.sortedLanes(doc).map(l => [l.id, l.order, l.x, l.width]),
  nodes: doc.nodes.map(n => [n.id, n.lane, n.x, n.y, n.width, n.height, n.label, n.type]),
  edges: doc.edges.map(e => [e.id, e.from, e.to, e.sourcePort, e.targetPort, e.waypoints, !!e.manual]),
});
const roundTrip = doc => M.prepare(JSON.parse(JSON.stringify(M.serialize(doc))));

test('logical input (no coordinates) is auto-laid-out', () => {
  const r = M.prepare(S.get('loan-application'));
  assert.equal(r.mode, 'auto');
  assert.ok(M.hasLayout(r.doc));
});

test('the assignment scenario: edits survive save + reload without re-layout', () => {
  const { doc } = M.prepare(S.get('order-fulfilment'));
  // 1. move five nodes
  ['browse', 'pack', 'pay', 'invoice', 'notify'].forEach((id, i) => {
    const n = M.nodeById(doc, id);
    M.moveNode(doc, id, n.x + 13 * (i + 1), n.y + 7 * (i + 1));
  });
  // 2. change order of two lanes
  const ids = M.sortedLanes(doc).map(l => l.id);
  [ids[0], ids[2]] = [ids[2], ids[0]];
  M.reorderLanes(doc, ids);
  // 3. adjust three edges
  for (const e of doc.edges.slice(0, 3)) {
    const drag = M.beginSegmentDrag(doc, e, 0);
    M.dragSegment(e, drag, drag.origin + 25);
    M.endSegmentDrag(e, drag);
  }
  // 4. add a node (and an edge)
  const n = M.addNode(doc, { label: 'Send survey', lane: ids[1], cx: 300, cy: 1300 });
  M.addEdge(doc, 'close', n.id);
  M.resizeLane(doc, ids[3], 333);
  // 5. save -> 6. reopen
  const before = geometry(doc);
  const r = roundTrip(doc);
  assert.equal(r.mode, 'restored', 'saved layouts must be restored, not re-laid-out');
  assert.equal(geometry(r.doc), before);
  assert.deepEqual(M.sortedLanes(r.doc).map(l => l.id), ids);
  assert.equal(M.laneById(r.doc, ids[3]).width, 333);
});

test('reordering lanes moves nodes and waypoints with their lane and keeps edges orthogonal', () => {
  const { doc } = M.prepare(S.get('order-fulfilment'));
  const original = geometry(doc);
  M.reorderLanes(doc, M.sortedLanes(doc).map(l => l.id).reverse());
  const m = AL.computeMetrics(doc);
  assert.equal(m.nodesOutsideLane, 0);
  assert.equal(m.nodeOverlaps, 0);
  assert.equal(m.edgeNodeIntersections, 0);
  for (const e of doc.edges) {
    const pts = M.edgePoints(doc, e);
    for (let i = 0; i + 1 < pts.length; i++) {
      assert.ok(Math.abs(pts[i].x - pts[i + 1].x) < 0.01 || Math.abs(pts[i].y - pts[i + 1].y) < 0.01);
    }
  }
  // reversing again restores lanes, nodes and every forward edge exactly
  // (loop/back edges may legitimately pick the other side port, see A's
  // "flipped side ports" behaviour, so they are checked for validity only)
  M.reorderLanes(doc, M.sortedLanes(doc).map(l => l.id).reverse());
  const fwd = d => JSON.stringify(Object.assign(JSON.parse(geometry(d)), {
    edges: JSON.parse(geometry(d)).edges.filter((e, i) => !d.edges[i].isBackEdge),
  }));
  const back = JSON.parse(original);
  assert.equal(fwd(doc), JSON.stringify(Object.assign(back, { edges: back.edges.filter((e, i) => !doc.edges[i].isBackEdge) })));
  assert.equal(AL.computeMetrics(doc).edgeNodeIntersections, 0);
});

test('manual edge waypoints are kept when a node moves', () => {
  const { doc } = M.prepare(S.get('order-fulfilment'));
  const e = doc.edges.find(x => x.from === 'pick');
  const drag = M.beginSegmentDrag(doc, e, 0);
  M.dragSegment(e, drag, drag.origin + 30);
  M.endSegmentDrag(e, drag);
  const wps = JSON.stringify(e.waypoints.slice(1, -1));
  const n = M.nodeById(doc, 'pick');
  M.moveNode(doc, 'pick', n.x, n.y - 5);
  assert.equal(e.manual, true);
  assert.equal(JSON.stringify(e.waypoints.slice(1, -1)), wps);
});

test('dragging a node into another lane changes its lane', () => {
  const { doc } = M.prepare(S.get('order-fulfilment'));
  const target = M.sortedLanes(doc)[0];
  const n = M.nodeById(doc, 'close');
  M.moveNode(doc, 'close', target.x + 20, n.y);
  assert.equal(n.lane, target.id);
});

test('partially positioned input: only new nodes are placed', () => {
  const { doc } = M.prepare(S.get('small'));
  const saved = M.serialize(doc);
  const pos = saved.nodes.map(n => [n.id, n.x, n.y]);
  saved.nodes.push({ id: 'new', lane: saved.lanes[1].id, label: 'Added by another tool' });
  saved.edges.push({ id: 'enew', from: 'menu', to: 'new' });
  const r = M.prepare(saved);
  assert.equal(r.mode, 'partial');
  assert.deepEqual(r.doc.nodes.filter(n => n.id !== 'new').map(n => [n.id, n.x, n.y]), pos);
  const nn = M.nodeById(r.doc, 'new');
  assert.ok(Number.isFinite(nn.x) && Number.isFinite(nn.y));
  assert.equal(AL.computeMetrics(r.doc).nodeOverlaps, 0);
});

test('normalize accepts alternative field names from other teams', () => {
  const { doc, warnings } = M.normalize({
    swimlanes: ['Customer', 'Shop'],
    activities: [
      { key: 'a', name: 'Order', swimlane: 'Customer', kind: 'action' },
      { key: 'b', name: 'Ship', partition: 'Shop' },
      { key: 'c', name: 'Orphan' },
    ],
    flows: [{ source: 'a', target: 'b', guard: '[ok]' }, { source: 'a', target: 'zzz' }],
  });
  assert.deepEqual(doc.lanes.map(l => l.id), ['Customer', 'Shop', '__unassigned']);
  assert.equal(doc.edges.length, 1);
  assert.equal(doc.edges[0].label, '[ok]');
  assert.equal(warnings.length, 2);
});

test('the example JSON from the assignment loads and restores positions', () => {
  const r = M.prepare({
    nodes: [{ id: 'N1', lane: 'L1', x: 100, y: 150 }, { id: 'N2', lane: 'L2', x: 350, y: 250 }],
    edges: [{ id: 'E1', from: 'N1', to: 'N2', waypoints: [] }],
    lanes: [{ id: 'L1', order: 0 }, { id: 'L2', order: 1 }],
  });
  assert.equal(r.mode, 'restored');
  assert.deepEqual(r.doc.nodes.map(n => [n.x, n.y]), [[100, 150], [350, 250]]);
});

test('lane add / delete and node / edge delete', () => {
  const { doc } = M.prepare(S.get('small'));
  const l = M.addLane(doc, 'QA');
  assert.equal(M.sortedLanes(doc).at(-1).id, l.id);
  const lane0 = M.sortedLanes(doc)[0].id;
  const count = doc.nodes.length;
  const inLane = doc.nodes.filter(n => n.lane === lane0).length;
  M.deleteLane(doc, lane0);
  assert.equal(doc.nodes.length, count - inLane);
  assert.ok(doc.edges.every(e => M.nodeById(doc, e.from) && M.nodeById(doc, e.to)));
  assert.equal(AL.computeMetrics(doc).nodesOutsideLane, 0);
});
