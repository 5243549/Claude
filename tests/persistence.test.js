'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const AL = require('../public/js/layout-engine.js');
const M = require('../public/js/model.js');
const S = require('../public/js/samples.js');

const geometry = doc => JSON.stringify({
  lanes: M.sortedLanes(doc).map(l => [l.id, l.order, l.x, l.width]),
  nodes: doc.nodes.map(n => [n.id, n.lane, n.x, n.y, n.width, n.height, n.label, n.type]),
  edges: doc.edges.map(e => [e.id, e.from, e.to, e.sourcePort, e.targetPort, e.waypoints, !!e.manual, !!e.isBackEdge]),
});

test('full edit + save + reload scenario restores exact arrangement without re-layout', () => {
  const { doc } = M.prepare(S.get('order-fulfilment'));
  ['browse', 'pack', 'pay', 'invoice', 'notify'].forEach((id, i) => {
    const n = M.nodeById(doc, id);
    M.moveNode(doc, id, n.x + 12 * (i + 1), n.y + 8 * (i + 1));
  });
  const ids = M.sortedLanes(doc).map(l => l.id);
  [ids[0], ids[2]] = [ids[2], ids[0]];
  M.reorderLanes(doc, ids);
  for (const e of doc.edges.slice(0, 3)) {
    const drag = M.beginSegmentDrag(doc, e, 0);
    M.dragSegment(e, drag, drag.origin + 24);
    M.endSegmentDrag(e, drag);
  }
  const added = M.addNode(doc, { label: 'Send Survey', lane: ids[1], cx: 300, cy: 1320 });
  M.addEdge(doc, 'close', added.id);
  M.resizeLane(doc, ids[3], 330);

  const before = geometry(doc);
  const reopened = M.prepare(JSON.parse(JSON.stringify(M.serialize(doc))));
  assert.equal(reopened.mode, 'restored');
  assert.equal(geometry(reopened.doc), before);
});

test('professor spec JSON with non-empty waypoints (and no ports) preserves waypoints verbatim', () => {
  const r = M.prepare({
    nodes: [
      { id: 'N1', lane: 'L1', x: 50, y: 120 },
      { id: 'N2', lane: 'L2', x: 280, y: 240 },
    ],
    edges: [
      { id: 'E1', from: 'N1', to: 'N2', waypoints: [{ x: 107, y: 195 }, { x: 337, y: 195 }] },
    ],
    lanes: [
      { id: 'L1', order: 0 },
      { id: 'L2', order: 1 },
    ],
  });
  assert.equal(r.mode, 'restored');
  assert.deepEqual(r.doc.edges[0].waypoints, [{ x: 107, y: 195 }, { x: 337, y: 195 }]);
});

test('Project A schema (swimlanes/source/target/points/has_saved_layout) imports cleanly', () => {
  const raw = M.prepare({
    id: 'proj-a-raw',
    has_saved_layout: false,
    swimlanes: [{ id: 's2', name: 'Service' }, { id: 's1', name: 'Client' }],
    nodes: [{ id: 'a', swimlane: 's1', x: null, y: null }, { id: 'b', swimlane: 's2', x: null, y: null }],
    edges: [{ id: 'e1', source: 'a', target: 'b' }],
  });
  assert.equal(raw.mode, 'auto');
  assert.equal(raw.doc.lanes[0].id, 's1');

  const saved = M.prepare({
    id: 'proj-a-saved',
    has_saved_layout: true,
    swimlanes: [{ id: 's1', name: 'Client', order: 0, width: 220 }, { id: 's2', name: 'Service', order: 1, width: 220 }],
    nodes: [
      { id: 'a', swimlane: 's1', x: 40, y: 100, width: 140, height: 48 },
      { id: 'b', swimlane: 's2', x: 260, y: 220, width: 140, height: 48 },
    ],
    edges: [
      { id: 'e1', source: 'a', target: 'b', points: [{ x: 110, y: 148 }, { x: 110, y: 184 }, { x: 330, y: 184 }, { x: 330, y: 220 }] },
    ],
  });
  assert.equal(saved.mode, 'restored');
  assert.deepEqual(saved.doc.edges[0].waypoints, [{ x: 110, y: 184 }, { x: 330, y: 184 }]);
});

test('reordering lanes updates flipped side ports so edges never pierce their own node', () => {
  const { doc } = M.prepare(S.get('order-fulfilment'));
  M.reorderLanes(doc, M.sortedLanes(doc).map(l => l.id).reverse());
  const m = AL.computeMetrics(doc);
  assert.equal(m.edgeNodeIntersections, 0);
  assert.equal(m.nodesOutsideLane, 0);
});

test('server refuses to store structurally broken diagrams (C-style validation)', () => {
  const { validateDoc } = require('../server.js');
  assert.equal(validateDoc({ lanes: [], nodes: [{ id: 'a' }, { id: 'a' }], edges: [] }), 'duplicate node id "a"');
  assert.match(validateDoc({ lanes: [], nodes: [{ id: 'a' }], edges: [{ id: 'e', from: 'a', to: 'z' }] }), /unknown node/);
  assert.match(validateDoc({ lanes: [], nodes: [{ id: 'a', x: Infinity }], edges: [] }), /finite/);
  assert.match(validateDoc([1, 2]), /JSON object/);
  assert.equal(validateDoc({ lanes: [], nodes: [{ id: 'a', x: 1, y: 2 }], edges: [{ id: 'e', source: 'a', target: 'a' }] }), null);
});
