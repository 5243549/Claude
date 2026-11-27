/*
 * Document model: normalisation of input from other teams, persistence
 * (serialise / restore without re-layout) and pure editing operations used
 * by the interactive editor. Works in the browser and in Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./layout-engine.js'));
  else root.ActivityModel = factory(root.ActivityLayout);
}(typeof self !== 'undefined' ? self : this, function (AL) {
  'use strict';

  const FORMAT = 'activity-diagram-layout';
  const VERSION = 1;
  const HEADER_H = AL.DEFAULTS.laneHeaderHeight;
  const MIN_LANE_W = 100;

  const clone = o => JSON.parse(JSON.stringify(o));
  const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const pick = (o, keys) => { for (const k of keys) if (o && o[k] !== undefined && o[k] !== null) return o[k]; return undefined; };

  // ============================================================ normalise --
  /**
   * Accepts the formats other teams are likely to produce:
   *  - lanes as strings or objects ({id, name|label|title, order, width})
   *  - nodes with lane|swimlane|laneId|partition, label|name|text, type|kind
   *  - edges with from|source|src, to|target|dst, label|guard, waypoints|points
   * Returns {doc, warnings}.
   */
  function normalize(input) {
    const warnings = [];
    if (typeof input === 'string') input = JSON.parse(input);
    if (!input || typeof input !== 'object') throw new Error('Diagram must be a JSON object');
    const src = input.diagram && !input.nodes ? input.diagram : input;
    const lanesIn = src.lanes || src.swimlanes || src.partitions || [];
    const nodesIn = src.nodes || src.activities || [];
    const edgesIn = src.edges || src.flows || src.transitions || [];

    const lanes = [];
    const laneIds = new Set();
    lanesIn.forEach((l, i) => {
      const o = typeof l === 'string' ? { id: l, name: l } : Object.assign({}, l);
      o.id = String(pick(o, ['id', 'name', 'label', 'title']) ?? ('L' + (i + 1)));
      o.name = String(pick(o, ['name', 'label', 'title']) ?? o.id);
      const ord = num(o.order);
      o.order = Number.isFinite(ord) ? ord : i;
      const w = num(o.width);
      if (Number.isFinite(w) && w > 0) o.width = w; else delete o.width;
      o._i = i;
      if (laneIds.has(o.id)) { warnings.push(`Duplicate lane id "${o.id}" ignored`); return; }
      laneIds.add(o.id);
      lanes.push(o);
    });

    const nodes = [];
    const nodeIds = new Set();
    nodesIn.forEach((n, i) => {
      const o = Object.assign({}, n);
      o.id = String(pick(o, ['id', 'key', 'name']) ?? ('N' + (i + 1)));
      o.label = String(pick(o, ['label', 'name', 'text', 'title']) ?? '');
      o.type = AL.normType(pick(o, ['type', 'kind', 'nodeType']));
      if (o.type !== 'action' && o.label === o.id && /^(start|end|initial|final|fork|join|merge)/i.test(o.id)) o.label = '';
      let lane = pick(o, ['lane', 'swimlane', 'laneId', 'partition']);
      delete o.swimlane; delete o.laneId; delete o.partition;
      if (lane && typeof lane === 'object') lane = lane.id;
      if (lane === undefined) {
        lane = '__unassigned';
        warnings.push(`Node "${o.id}" has no lane; put into "(unassigned)"`);
      }
      lane = String(lane);
      if (!laneIds.has(lane)) {
        laneIds.add(lane);
        lanes.push({ id: lane, name: lane === '__unassigned' ? '(unassigned)' : lane, order: Infinity, _i: lanes.length });
      }
      o.lane = lane;
      for (const k of ['x', 'y', 'width', 'height']) {
        const v = num(o[k]);
        if (Number.isFinite(v)) o[k] = v; else delete o[k];
      }
      if (nodeIds.has(o.id)) { warnings.push(`Duplicate node id "${o.id}" ignored`); return; }
      nodeIds.add(o.id);
      nodes.push(o);
    });

    const edges = [];
    const edgeIds = new Set();
    edgesIn.forEach((e, i) => {
      const o = Object.assign({}, e);
      o.from = pick(o, ['from', 'source', 'src', 'start']);
      o.to = pick(o, ['to', 'target', 'dst', 'end']);
      delete o.source; delete o.target; delete o.src; delete o.dst;
      if (o.from && typeof o.from === 'object') o.from = o.from.id;
      if (o.to && typeof o.to === 'object') o.to = o.to.id;
      o.from = String(o.from); o.to = String(o.to);
      if (!nodeIds.has(o.from) || !nodeIds.has(o.to)) {
        warnings.push(`Edge ${o.id || i + 1} (${o.from} → ${o.to}) refers to an unknown node and was dropped`);
        return;
      }
      let id = String(pick(o, ['id']) ?? ('E' + (i + 1)));
      while (edgeIds.has(id)) id += '_';
      edgeIds.add(id);
      o.id = id;
      const label = pick(o, ['label', 'guard', 'name']);
      if (label !== undefined && label !== '') o.label = String(label); else delete o.label;
      delete o.guard;
      const wps = pick(o, ['waypoints', 'points', 'bendpoints']);
      delete o.points; delete o.bendpoints;
      o.waypoints = Array.isArray(wps) ? wps.map(p => Array.isArray(p) ? { x: +p[0], y: +p[1] } : { x: +p.x, y: +p.y })
        .filter(p => Number.isFinite(p.x) && Number.isFinite(p.y)) : [];
      o.manual = !!o.manual;
      edges.push(o);
    });

    lanes.sort((a, b) => (a.order - b.order) || (a._i - b._i));
    lanes.forEach((l, i) => { l.order = i; delete l._i; });
    const doc = { lanes, nodes, edges, meta: Object.assign({}, src.meta || {}) };
    if (input.name && !doc.meta.name) doc.meta.name = input.name;
    if (input.title && !doc.meta.title) doc.meta.title = input.title;
    return { doc, warnings };
  }

  function hasLayout(doc) {
    return doc.nodes.length > 0 && doc.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y));
  }

  // ============================================================ geometry --
  function sortedLanes(doc) { return doc.lanes.slice().sort((a, b) => a.order - b.order); }

  /** Recomputes lane x from order + width (lanes are contiguous, starting at x = 0). */
  function syncLanes(doc) {
    const lanes = sortedLanes(doc);
    let x = 0;
    lanes.forEach((l, i) => {
      l.order = i;
      if (!(l.width > 0)) l.width = AL.DEFAULTS.minLaneWidth;
      l.x = x; x += l.width;
    });
    doc.lanes = lanes;
    const h = contentHeight(doc);
    lanes.forEach(l => { l.height = h; });
    return doc;
  }
  function contentHeight(doc) {
    let maxY = HEADER_H + 200;
    for (const n of doc.nodes) maxY = Math.max(maxY, n.y + n.height + AL.DEFAULTS.bottomMargin);
    for (const e of doc.edges) for (const p of e.waypoints || []) maxY = Math.max(maxY, p.y + AL.DEFAULTS.bottomMargin);
    return Math.ceil(maxY);
  }
  function laneById(doc, id) { return doc.lanes.find(l => l.id === id); }
  function nodeById(doc, id) { return doc.nodes.find(n => n.id === id); }
  function laneAtX(doc, x) {
    const lanes = sortedLanes(doc);
    for (const l of lanes) if (x >= l.x && x < l.x + l.width) return l;
    if (!lanes.length) return null;
    return x < lanes[0].x ? lanes[0] : lanes[lanes.length - 1];
  }
  function edgePoints(doc, edge) {
    const s = nodeById(doc, edge.from), t = nodeById(doc, edge.to);
    if (!s || !t) return [];
    return AL.edgePolyline(edge, s, t);
  }

  // ===================================================== load / save ------
  /**
   * Turns any input into an editable document.
   *  - Saved layout (all nodes have x/y)  -> restored exactly, NO re-layout
   *  - Partially positioned               -> only the missing nodes are placed
   *  - Pure logical data                  -> smart initial layout
   */
  function prepare(input, layoutOptions) {
    const { doc, warnings } = normalize(input);
    let mode;
    if (hasLayout(doc)) {
      mode = 'restored';
      doc.nodes.forEach(n => {
        if (!(n.width > 0 && n.height > 0)) Object.assign(n, AL.nodeSize(n, true));
      });
      doc.edges.forEach(e => {
        if (!e.sourcePort || !e.targetPort) routeEdge(doc, e);
      });
      syncLanes(doc);
    } else if (doc.nodes.some(n => Number.isFinite(n.x) && Number.isFinite(n.y))) {
      mode = 'partial';
      syncLanes(doc);
      placeMissing(doc);
    } else {
      mode = 'auto';
      const laid = AL.layout(doc, layoutOptions);
      Object.assign(doc, { lanes: laid.lanes, nodes: laid.nodes, edges: laid.edges });
      doc.meta.lastAutoLayout = laid.layout;
      doc.meta.layoutState = 'auto';
      syncLanes(doc);
    }
    if (mode === 'restored') doc.meta.layoutState = doc.meta.layoutState || 'restored';
    return { doc, mode, warnings };
  }

  /** Applies the smart layout to an existing document (keeps ids and extra fields). */
  function autoLayout(doc, layoutOptions) {
    const laid = AL.layout({ lanes: sortedLanes(doc), nodes: doc.nodes, edges: doc.edges }, layoutOptions);
    doc.lanes = laid.lanes; doc.nodes = laid.nodes; doc.edges = laid.edges;
    doc.meta = Object.assign({}, doc.meta, { lastAutoLayout: laid.layout, layoutState: 'auto' });
    syncLanes(doc);
    return laid.layout;
  }

  /**
   * Canonical JSON object that is written to disk / localStorage.
   * Values are stored losslessly so that a reload reproduces the layout exactly.
   */
  function serialize(doc) {
    syncLanes(doc);
    return clone({
      format: FORMAT,
      version: VERSION,
      meta: Object.assign({}, doc.meta, { savedAt: new Date().toISOString() }),
      lanes: sortedLanes(doc),
      nodes: doc.nodes,
      edges: doc.edges.map(e => Object.assign({}, e, { waypoints: e.waypoints || [], manual: !!e.manual })),
    });
  }

  // ======================================================= editing ops ----
  function obstaclesFor(doc) { return doc.nodes; }
  /** Automatic (obstacle-avoiding) route for one edge. */
  function routeEdge(doc, edge) {
    const s = nodeById(doc, edge.from), t = nodeById(doc, edge.to);
    if (!s || !t) return edge;
    const r = AL.routeEdge(s, t, obstaclesFor(doc), {
      selfLoop: s === t, sourcePort: edge.sourcePort, targetPort: edge.targetPort,
    });
    edge.sourcePort = r.sourcePort; edge.targetPort = r.targetPort; edge.waypoints = r.waypoints;
    return edge;
  }

  /**
   * Keeps connected edges consistent after a node moved.
   *  - automatic edges are re-routed around obstacles
   *  - manual edges (user-edited) keep their waypoints; only the waypoint next
   *    to the moved end follows, so the user's path is preserved.
   */
  function updateEdgesForNode(doc, nodeId) {
    for (const e of doc.edges) {
      if (e.from !== nodeId && e.to !== nodeId) continue;
      if (!e.manual || !e.waypoints || !e.waypoints.length || e.from === e.to) { routeEdge(doc, e); continue; }
      const s = nodeById(doc, e.from), t = nodeById(doc, e.to);
      const wps = e.waypoints;
      if (e.from === nodeId) {
        const a = AL.portPoint(s, e.sourcePort);
        const side = (e.sourcePort || {}).side || 'bottom';
        if (side === 'left' || side === 'right') wps[0].y = a.y; else wps[0].x = a.x;
      }
      if (e.to === nodeId) {
        const b = AL.portPoint(t, e.targetPort);
        const side = (e.targetPort || {}).side || 'top';
        const last = wps[wps.length - 1];
        if (side === 'left' || side === 'right') last.y = b.y; else last.x = b.x;
      }
    }
  }

  /** Moves a node (top-left = x,y). The lane is derived from the node centre. */
  function moveNode(doc, id, x, y, opts) {
    const n = nodeById(doc, id);
    if (!n) return null;
    n.x = Math.round(x); n.y = Math.round(Math.max(HEADER_H + 4, y));
    const lane = laneAtX(doc, n.x + n.width / 2);
    if (lane) {
      n.lane = lane.id;
      if (!(opts && opts.free)) {
        // keep the node inside its lane
        const lo = lane.x + 4, hi = lane.x + lane.width - 4 - n.width;
        n.x = hi < lo ? lane.x + (lane.width - n.width) / 2 : Math.min(Math.max(n.x, lo), hi);
      }
    }
    updateEdgesForNode(doc, id);
    return n;
  }

  /** Piecewise translation of x when lanes move: every x follows its lane. */
  function makeLaneMap(oldLanes, newLanes) {
    const newById = new Map(newLanes.map(l => [l.id, l]));
    const sorted = oldLanes.slice().sort((a, b) => a.x - b.x);
    return x => {
      let lane = sorted.find(l => x >= l.x && x < l.x + l.width);
      if (!lane) lane = x < sorted[0].x ? sorted[0] : sorted[sorted.length - 1];
      const nl = newById.get(lane.id);
      return nl ? x - lane.x + nl.x : x;
    };
  }
  function applyLaneMap(doc, before) {
    const map = makeLaneMap(before, doc.lanes);
    for (const n of doc.nodes) {
      const cx = n.x + n.width / 2;
      n.x += map(cx) - cx;
    }
    for (const e of doc.edges) for (const p of e.waypoints || []) p.x = map(p.x);
  }

  /** Reorders lanes; nodes and edge waypoints move together with their lane. */
  function reorderLanes(doc, orderedIds) {
    syncLanes(doc);
    const before = doc.lanes.map(l => ({ id: l.id, x: l.x, width: l.width }));
    const pos = new Map(orderedIds.map((id, i) => [id, i]));
    doc.lanes.forEach(l => { l.order = pos.has(l.id) ? pos.get(l.id) : 1e6 + l.order; });
    syncLanes(doc);
    applyLaneMap(doc, before);
    doc.edges.forEach(e => { if (e.from === e.to && !e.manual) routeEdge(doc, e); });
  }
  function moveLane(doc, id, delta) {
    const ids = sortedLanes(doc).map(l => l.id);
    const i = ids.indexOf(id), j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return false;
    ids.splice(i, 1); ids.splice(j, 0, id);
    reorderLanes(doc, ids);
    return true;
  }

  function minLaneWidth(doc, id) {
    let w = MIN_LANE_W;
    for (const n of doc.nodes) if (n.lane === id) w = Math.max(w, n.width + 16);
    return w;
  }
  /** Changes the width of a lane; lanes to the right shift, nodes stay inside. */
  function resizeLane(doc, id, width) {
    syncLanes(doc);
    const lane = laneById(doc, id);
    if (!lane) return;
    width = Math.max(minLaneWidth(doc, id), Math.round(width));
    const right = lane.x + lane.width;
    lane.width = width;
    syncLanes(doc);
    // lanes to the right translate; points inside the lane are kept, but clamped
    const delta = lane.x + width - right;
    for (const n of doc.nodes) {
      const cx = n.x + n.width / 2;
      if (cx >= right) n.x += delta;
      else if (n.lane === id && n.x + n.width > lane.x + width - 4) {
        n.x = lane.x + width - 4 - n.width;
        updateEdgesForNode(doc, n.id);
      }
    }
    for (const e of doc.edges) for (const p of e.waypoints || []) {
      if (p.x >= right) p.x += delta;
      else if (p.x > lane.x + width && p.x < right) p.x = lane.x + width - 2;
    }
  }

  let seq = 0;
  function uniqueId(prefix, taken) {
    let id;
    do { id = prefix + (++seq).toString(36) + Math.floor(Math.random() * 1296).toString(36); } while (taken.has(id));
    return id;
  }

  function addLane(doc, name) {
    syncLanes(doc);
    const id = uniqueId('L', new Set(doc.lanes.map(l => l.id)));
    doc.lanes.push({ id, name: name || 'New lane', order: doc.lanes.length, width: AL.DEFAULTS.minLaneWidth });
    syncLanes(doc);
    return laneById(doc, id);
  }
  function deleteLane(doc, id) {
    const removed = new Set(doc.nodes.filter(n => n.lane === id).map(n => n.id));
    doc.nodes = doc.nodes.filter(n => !removed.has(n.id));
    doc.edges = doc.edges.filter(e => !removed.has(e.from) && !removed.has(e.to));
    syncLanes(doc);
    const before = doc.lanes.map(l => ({ id: l.id, x: l.x, width: l.width }));
    doc.lanes = doc.lanes.filter(l => l.id !== id);
    syncLanes(doc);
    applyLaneMap(doc, before);
  }

  function addNode(doc, props) {
    const id = props.id || uniqueId('N', new Set(doc.nodes.map(n => n.id)));
    const node = Object.assign({ id, label: 'New activity', type: 'action' }, props, { id });
    node.type = AL.normType(node.type);
    Object.assign(node, AL.nodeSize(node, true));
    const cx = Number.isFinite(props.cx) ? props.cx : props.x + node.width / 2;
    const cy = Number.isFinite(props.cy) ? props.cy : props.y + node.height / 2;
    delete node.cx; delete node.cy;
    node.x = cx - node.width / 2; node.y = cy - node.height / 2;
    doc.nodes.push(node);
    moveNode(doc, id, node.x, node.y);
    return node;
  }
  function updateNode(doc, id, props) {
    const n = nodeById(doc, id);
    if (!n) return null;
    const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
    Object.assign(n, props);
    if ('type' in props) n.type = AL.normType(n.type);
    if ('label' in props || 'type' in props) {
      Object.assign(n, AL.nodeSize(n, true));
      n.x = cx - n.width / 2; n.y = cy - n.height / 2;
    }
    if ('lane' in props) {
      const lane = laneById(doc, props.lane);
      if (lane) n.x = lane.x + (lane.width - n.width) / 2;
    }
    updateEdgesForNode(doc, id);
    return n;
  }
  function deleteNode(doc, id) {
    doc.nodes = doc.nodes.filter(n => n.id !== id);
    doc.edges = doc.edges.filter(e => e.from !== id && e.to !== id);
  }
  function addEdge(doc, from, to, props) {
    const id = (props && props.id) || uniqueId('E', new Set(doc.edges.map(e => e.id)));
    const edge = Object.assign({ id, from, to, waypoints: [], manual: false }, props || {}, { id });
    doc.edges.push(edge);
    routeEdge(doc, edge);
    return edge;
  }
  function deleteEdge(doc, id) { doc.edges = doc.edges.filter(e => e.id !== id); }

  /**
   * Places nodes that have no coordinates (e.g. added by another tool) next to
   * their already placed neighbours without touching the existing layout.
   */
  function placeMissing(doc) {
    syncLanes(doc);
    const missing = doc.nodes.filter(n => !(Number.isFinite(n.x) && Number.isFinite(n.y)));
    for (const n of missing) {
      Object.assign(n, AL.nodeSize(n, true));
      const lane = laneById(doc, n.lane) || sortedLanes(doc)[0];
      const placedPred = doc.edges.map(e => e.to === n.id ? nodeById(doc, e.from) : null)
        .find(p => p && Number.isFinite(p.x) && Number.isFinite(p.y));
      let y = placedPred ? placedPred.y + placedPred.height + 50 : HEADER_H + 30;
      const x = lane.x + (lane.width - n.width) / 2;
      const placed = doc.nodes.filter(o => o !== n && Number.isFinite(o.x) && Number.isFinite(o.y));
      const hit = yy => placed.some(o => x < o.x + o.width + 10 && o.x < x + n.width + 10 && yy < o.y + o.height + 16 && o.y < yy + n.height + 16);
      let guard = 0;
      while (hit(y) && guard++ < 500) y += 20;
      n.x = x; n.y = y;
    }
    doc.edges.forEach(e => { if (!e.sourcePort || !e.targetPort || missing.some(n => n.id === e.from || n.id === e.to)) routeEdge(doc, e); });
    syncLanes(doc);
    return missing.length;
  }

  // ======================================================== edge editing --
  /**
   * Prepares an edge for dragging segment `index` of its polyline.
   * If the segment touches a port, a short stub is inserted so the port stays
   * attached while the segment moves. Returns {pts, a, b, axis}.
   */
  function beginSegmentDrag(doc, edge, index) {
    const s = nodeById(doc, edge.from), t = nodeById(doc, edge.to);
    const pts = AL.edgePolyline(edge, s, t).map(p => ({ x: p.x, y: p.y }));
    if (index < 0 || index >= pts.length - 1) return null;
    const horizontal = Math.abs(pts[index].y - pts[index + 1].y) < 0.5;
    const axis = horizontal ? 'y' : 'x';
    const STUB = 16;
    const NRM = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };
    let a = index, b = index + 1;
    if (b === pts.length - 1) {
      // segment ends at the target port: insert [moving, stub] before the port
      const T = pts[pts.length - 1], nrm = NRM[(edge.targetPort || {}).side || 'top'];
      const st = { x: T.x + nrm[0] * STUB, y: T.y + nrm[1] * STUB };
      const m = horizontal ? { x: st.x, y: pts[a].y } : { x: pts[a].x, y: st.y };
      pts.splice(pts.length - 1, 0, m, st);
      b = a + 1;
    }
    if (a === 0) {
      // segment starts at the source port: insert [stub, moving] after the port
      const S = pts[0], nrm = NRM[(edge.sourcePort || {}).side || 'bottom'];
      const st = { x: S.x + nrm[0] * STUB, y: S.y + nrm[1] * STUB };
      const m = horizontal ? { x: st.x, y: pts[1].y } : { x: pts[1].x, y: st.y };
      pts.splice(1, 0, st, m);
      a = 2; b += 2;
    }
    return { pts, a, b, axis, origin: pts[a][axis] };
  }
  function dragSegment(edge, drag, value) {
    drag.pts[drag.a][drag.axis] = value;
    drag.pts[drag.b][drag.axis] = value;
    edge.waypoints = drag.pts.slice(1, -1).map(p => ({ x: p.x, y: p.y }));
    edge.manual = true;
  }
  function endSegmentDrag(edge, drag) {
    const pts = AL.simplifyPoints(drag.pts);
    edge.waypoints = pts.slice(1, -1);
    edge.manual = true;
  }
  function resetEdge(doc, edge) {
    edge.manual = false;
    edge.waypoints = [];
    delete edge.sourcePort; delete edge.targetPort;
    routeEdge(doc, edge);
  }

  return {
    FORMAT, VERSION, normalize, hasLayout, prepare, autoLayout, serialize, syncLanes, sortedLanes,
    contentHeight, laneById, nodeById, laneAtX, edgePoints, routeEdge, updateEdgesForNode,
    moveNode, reorderLanes, moveLane, resizeLane, minLaneWidth, addLane, deleteLane,
    addNode, updateNode, deleteNode, addEdge, deleteEdge, placeMissing,
    beginSegmentDrag, dragSegment, endSegmentDrag, resetEdge, clone,
  };
}));
