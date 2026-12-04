/*
 * Unified Document Model:
 *  - Multi-format normalization (Professor spec `lanes/from/to/waypoints`,
 *    Project A `swimlanes/source/target/points/has_saved_layout`, and other
 *    teams' `activities/flows/partitions/guard`), preserving extra metadata.
 *  - Lossless persistence & 3-mode loading (`restored`, `partial`, `auto`)
 *    with smart port inference (`inferPortsFromWaypoints`) so imported
 *    waypoints are never overwritten on load.
 *  - Pure interactive editing operations (node drag + lane auto-expand,
 *    lane reorder with side-port re-validation, lane resize, segment drag,
 *    waypoint removal, and shapeMode support).
 *
 * Works in Browser (`window.ActivityModel`) and Node (`require`).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./layout-engine.js'));
  else root.ActivityModel = factory(root.ActivityLayout);
}(typeof self !== 'undefined' ? self : this, function (AL) {
  'use strict';

  const FORMAT = 'activity-diagram-layout';
  const VERSION = 2;
  const HEADER_H = AL.DEFAULTS.laneHeaderHeight;
  const MIN_LANE_W = 110;

  const clone = o => JSON.parse(JSON.stringify(o));
  const num = v => (v === null || v === undefined || v === '' || typeof v === 'boolean' ? NaN : Number(v));
  const pick = (o, keys) => {
    for (const k of keys) if (o && o[k] !== undefined && o[k] !== null) return o[k];
    return undefined;
  };

  // ======================================================== port helpers --
  /** Check if point `pt` lies on `box`'s border (within `tol` px); if so return `{side, ratio}`. */
  function pointOnBoxBorder(pt, box, tol) {
    if (!pt || !box || !(box.width > 0 && box.height > 0)) return null;
    tol = tol || 2.5;
    const inX = pt.x >= box.x - tol && pt.x <= box.x + box.width + tol;
    const inY = pt.y >= box.y - tol && pt.y <= box.y + box.height + tol;
    if (inX && Math.abs(pt.y - (box.y + box.height)) <= tol) {
      return { side: 'bottom', ratio: Math.max(0.08, Math.min(0.92, (pt.x - box.x) / box.width)) };
    }
    if (inX && Math.abs(pt.y - box.y) <= tol) {
      return { side: 'top', ratio: Math.max(0.08, Math.min(0.92, (pt.x - box.x) / box.width)) };
    }
    if (inY && Math.abs(pt.x - box.x) <= tol) {
      return { side: 'left', ratio: Math.max(0.08, Math.min(0.92, (pt.y - box.y) / box.height)) };
    }
    if (inY && Math.abs(pt.x - (box.x + box.width)) <= tol) {
      return { side: 'right', ratio: Math.max(0.08, Math.min(0.92, (pt.y - box.y) / box.height)) };
    }
    return null;
  }

  /** Infer port on `box` facing external point `refPt`, aligning orthogonally when possible. */
  function inferPortFacing(box, refPt, defaultSide) {
    if (!refPt) return { side: defaultSide || 'bottom', ratio: 0.5 };
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    if (refPt.x >= box.x + 2 && refPt.x <= box.x + box.width - 2) {
      if (refPt.y >= box.y + box.height - 1) return { side: 'bottom', ratio: (refPt.x - box.x) / box.width };
      if (refPt.y <= box.y + 1) return { side: 'top', ratio: (refPt.x - box.x) / box.width };
    }
    if (refPt.y >= box.y + 2 && refPt.y <= box.y + box.height - 2) {
      if (refPt.x >= box.x + box.width - 1) return { side: 'right', ratio: (refPt.y - box.y) / box.height };
      if (refPt.x <= box.x + 1) return { side: 'left', ratio: (refPt.y - box.y) / box.height };
    }
    const dx = refPt.x - cx, dy = refPt.y - cy;
    if (Math.abs(dy) >= Math.abs(dx)) {
      return { side: dy >= 0 ? 'bottom' : 'top', ratio: 0.5 };
    }
    return { side: dx >= 0 ? 'right' : 'left', ratio: 0.5 };
  }

  // ============================================================ normalize --
  function normalize(input) {
    const warnings = [];
    if (typeof input === 'string') input = JSON.parse(input);
    if (!input || typeof input !== 'object') throw new Error('Diagram must be a JSON object');
    const src = input.diagram && !input.nodes && !input.activities ? input.diagram : input;
    const explicitUnsaved = src.has_saved_layout === false || src.layoutStatus === 'unlaid';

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
      const lx = num(o.x);
      if (Number.isFinite(lx)) o.x = lx; else delete o.x;
      const ly = num(o.y);
      if (Number.isFinite(ly)) o.y = ly; else delete o.y;
      o._i = i;
      if (laneIds.has(o.id)) {
        warnings.push(`Duplicate lane id "${o.id}" ignored`);
        return;
      }
      laneIds.add(o.id);
      lanes.push(o);
    });

    const nodes = [];
    const nodeIds = new Set();
    nodesIn.forEach((n, i) => {
      const o = Object.assign({}, n);
      o.id = String(pick(o, ['id', 'key', 'name']) ?? ('N' + (i + 1)));
      const rawLabel = pick(o, ['label', 'name', 'text', 'title']);
      o.label = rawLabel !== undefined ? String(rawLabel) : o.id;
      o.type = AL.normType(pick(o, ['type', 'kind', 'nodeType']));
      if (o.type !== 'action' && rawLabel === undefined && /^(start|end|initial|final|fork|join|merge)/i.test(o.id)) {
        o.label = '';
      }
      let lane = pick(o, ['lane', 'swimlane', 'laneId', 'partition']);
      delete o.swimlane; delete o.laneId; delete o.partition;
      if (lane && typeof lane === 'object') lane = lane.id;
      if (lane === undefined) {
        lane = '__unassigned';
        warnings.push(`Node "${o.id}" has no lane; assigned to "(unassigned)"`);
      }
      lane = String(lane);
      if (!laneIds.has(lane)) {
        if (lane !== '__unassigned') warnings.push(`Node "${o.id}" refers to unknown lane "${lane}"; lane was created`);
        laneIds.add(lane);
        lanes.push({ id: lane, name: lane === '__unassigned' ? '(unassigned)' : lane, order: Infinity, _i: lanes.length });
      }
      o.lane = lane;
      for (const k of ['x', 'y', 'width', 'height']) {
        const v = num(o[k]);
        if (Number.isFinite(v) && !(explicitUnsaved && (k === 'x' || k === 'y'))) o[k] = v;
        else delete o[k];
      }
      if (nodeIds.has(o.id)) {
        warnings.push(`Duplicate node id "${o.id}" ignored`);
        return;
      }
      nodeIds.add(o.id);
      nodes.push(o);
    });

    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const edges = [];
    const edgeIds = new Set();
    edgesIn.forEach((e, i) => {
      const o = Object.assign({}, e);
      o.from = pick(o, ['from', 'source', 'src', 'start']);
      o.to = pick(o, ['to', 'target', 'dst', 'end']);
      // `points` (legacy) and `route` (candidate B) are full polylines that
      // include the two border anchors; `waypoints` never do.
      const hadPointsArray = (Array.isArray(o.points) || Array.isArray(o.route)) && !Array.isArray(o.waypoints);
      if (!Array.isArray(o.points) && Array.isArray(o.route) && !Array.isArray(o.waypoints)) o.points = o.route;
      delete o.route;
      delete o.source; delete o.target; delete o.src; delete o.dst;
      if (o.from && typeof o.from === 'object') o.from = o.from.id;
      if (o.to && typeof o.to === 'object') o.to = o.to.id;
      o.from = String(o.from);
      o.to = String(o.to);
      if (!nodeIds.has(o.from) || !nodeIds.has(o.to)) {
        warnings.push(`Edge ${o.id || i + 1} (${o.from} -> ${o.to}) refers to unknown node and was dropped`);
        return;
      }
      let id = String(pick(o, ['id']) ?? ('E' + (i + 1)));
      while (edgeIds.has(id)) id += '_';
      edgeIds.add(id);
      o.id = id;

      const label = pick(o, ['label', 'guard', 'name']);
      if (label !== undefined && label !== '') o.label = String(label);
      else delete o.label;
      delete o.guard;

      const backFlag = pick(o, ['isBackEdge', 'is_back_edge']);
      delete o.is_back_edge;
      if (backFlag !== undefined) o.isBackEdge = Boolean(backFlag);

      const wps = pick(o, ['waypoints', 'points', 'bendpoints']);
      delete o.points; delete o.bendpoints;
      let parsedPts = Array.isArray(wps)
        ? wps.map(p => Array.isArray(p) ? { x: +p[0], y: +p[1] } : (p && typeof p === 'object' ? { x: +p.x, y: +p.y } : null))
            .filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))
        : [];

      // If imported from Project A (`points` includes border anchors `[startPt, ...bends, endPt]`),
      // peel off border endpoints into `sourcePort` / `targetPort` cleanly!
      const sNode = nodeMap.get(o.from), tNode = nodeMap.get(o.to);
      if (hadPointsArray && parsedPts.length >= 2 && sNode && tNode &&
          Number.isFinite(sNode.x) && Number.isFinite(tNode.x)) {
        const sBox = Object.assign({}, AL.nodeSize(sNode, false), sNode);
        const tBox = Object.assign({}, AL.nodeSize(tNode, false), tNode);
        const sp = pointOnBoxBorder(parsedPts[0], sBox, 3.0);
        const tp = pointOnBoxBorder(parsedPts[parsedPts.length - 1], tBox, 3.0);
        if (sp && !o.sourcePort) { o.sourcePort = sp; parsedPts = parsedPts.slice(1); }
        if (tp && !o.targetPort && parsedPts.length >= 1) { o.targetPort = tp; parsedPts = parsedPts.slice(0, -1); }
        if (parsedPts.length > 0 && o.manual === undefined) o.manual = true;
      }

      // Candidate C stores ports as absolute border points {x, y}: convert to {side, ratio}
      const absPort = (port, node, ref, dflt) => {
        if (!port || typeof port !== 'object' || port.side || !Number.isFinite(+port.x) || !Number.isFinite(+port.y)) return port;
        if (!node || !Number.isFinite(node.x) || !Number.isFinite(node.y)) return undefined;
        const box = Object.assign({}, AL.nodeSize(node, false), node);
        const pt = { x: +port.x, y: +port.y };
        return pointOnBoxBorder(pt, box, 3.0) || inferPortFacing(box, ref || pt, dflt);
      };
      if (o.sourcePort !== undefined) o.sourcePort = absPort(o.sourcePort, sNode, parsedPts[0], 'bottom');
      if (o.targetPort !== undefined) o.targetPort = absPort(o.targetPort, tNode, parsedPts[parsedPts.length - 1], 'top');
      if (o.sourcePort === undefined) delete o.sourcePort;
      if (o.targetPort === undefined) delete o.targetPort;

      o.waypoints = parsedPts;
      o.manual = Boolean(o.manual);
      edges.push(o);
    });

    lanes.sort((a, b) => (a.order - b.order) || (a._i - b._i));
    lanes.forEach((l, i) => { l.order = i; delete l._i; });
    const doc = { lanes, nodes, edges, meta: Object.assign({}, src.meta || {}) };
    if ((src.name || src.id) && !doc.meta.name) doc.meta.name = String(src.name || src.id);
    if (src.title && !doc.meta.title) doc.meta.title = String(src.title);
    if (src.diagramId && !doc.meta.diagramId) doc.meta.diagramId = String(src.diagramId);
    if (src.metadata && typeof src.metadata === 'object' && !doc.meta.metadata) doc.meta.metadata = src.metadata;
    // Saved geometry from tools that only draw rectangles (candidate B `route`,
    // candidate C `layoutStatus`) is restored in rectangle mode so every port
    // lands exactly where that tool put it.
    const foreignGeometry = src.format !== FORMAT && !doc.meta.shapeMode &&
      (src.layoutStatus !== undefined || edgesIn.some(e => e && Array.isArray(e.route))) &&
      nodes.some(n => Number.isFinite(n.x));
    if (foreignGeometry) doc.meta.shapeMode = 'rect';
    const importedManual = src.layoutStatus === 'manual' || Boolean(src.layout && src.layout.manual);
    if (importedManual) doc.meta.importedManual = true;
    return { doc, warnings };
  }

  function hasLayout(doc) {
    return doc.nodes.length > 0 && doc.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y));
  }

  // ============================================================ geometry --
  function sortedLanes(doc) {
    return doc.lanes.slice().sort((a, b) => a.order - b.order);
  }

  function shapeModeOf(doc) {
    return (doc && doc.meta && doc.meta.shapeMode) || 'uml';
  }

  /** Recomputes contiguous lane X from order + width (preserving explicit stored widths). */
  function syncLanes(doc) {
    const lanes = sortedLanes(doc);
    let x = 0;
    lanes.forEach((l, i) => {
      l.order = i;
      if (!(l.width > 0)) {
        let reqW = AL.DEFAULTS.minLaneWidth;
        for (const n of doc.nodes) {
          if (n.lane === l.id && Number.isFinite(n.width)) reqW = Math.max(reqW, Math.ceil(n.width + 24));
        }
        l.width = reqW;
      }
      l.x = x;
      x += l.width;
    });
    doc.lanes = lanes;
    const h = contentHeight(doc);
    lanes.forEach(l => { l.height = h; });
    return doc;
  }

  function contentHeight(doc) {
    let maxY = HEADER_H + 220;
    for (const n of doc.nodes) {
      if (Number.isFinite(n.y) && Number.isFinite(n.height)) {
        maxY = Math.max(maxY, n.y + n.height + AL.DEFAULTS.bottomMargin);
      }
    }
    for (const e of doc.edges) {
      for (const p of (e.waypoints || [])) {
        maxY = Math.max(maxY, p.y + AL.DEFAULTS.bottomMargin);
      }
    }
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
    return AL.edgePolyline(edge, s, t, shapeModeOf(doc));
  }

  // ===================================================== load / save ------
  /**
   * Prepare any input document into a ready-to-render diagram:
   *  - `restored`: all nodes already have x & y -> restore verbatim, NEVER re-layout!
   *  - `partial`:  some nodes have x & y -> keep existing, place only missing nodes
   *  - `auto`:     pure logical graph -> run Smart Initial Placement
   */
  function prepare(input, layoutOptions) {
    const opts = Object.assign({}, layoutOptions || {});
    const { doc, warnings } = normalize(input);
    // A saved layout keeps the shape mode it was drawn with (otherwise ports move)
    if (opts.shapeMode && !(hasLayout(doc) && doc.meta.shapeMode)) doc.meta.shapeMode = opts.shapeMode;
    const sm = shapeModeOf(doc);

    let mode;
    if (hasLayout(doc)) {
      mode = 'restored';
      doc.nodes.forEach(n => {
        if (!(n.width > 0 && n.height > 0)) Object.assign(n, AL.nodeSize(n, true, sm));
      });
      // Other tools (B: lanes start at x=42,y=24; C: lanes may have gaps) use a
      // different canvas origin. Translate everything so the first lane starts
      // at (0, 0) and widen lanes to absorb gaps -> nodes stay inside their lane.
      const placedLanes = sortedLanes(doc).filter(l => Number.isFinite(l.x));
      if (placedLanes.length) {
        const dx = Math.min(...placedLanes.map(l => l.x));
        const ys = placedLanes.filter(l => Number.isFinite(l.y)).map(l => l.y);
        const dy = ys.length ? Math.min(...ys) : 0;
        if (dx || dy) {
          doc.nodes.forEach(n => { n.x -= dx; n.y -= dy; });
          doc.edges.forEach(e => (e.waypoints || []).forEach(p => { p.x -= dx; p.y -= dy; }));
          doc.lanes.forEach(l => { if (Number.isFinite(l.x)) l.x -= dx; });
        }
        const sl = sortedLanes(doc);
        sl.forEach((l, i) => {
          const next = sl[i + 1];
          if (Number.isFinite(l.x) && next && Number.isFinite(next.x) && next.x - l.x > (l.width || 0)) l.width = next.x - l.x;
        });
      }
      doc.lanes.forEach(l => { delete l.y; });
      // Preserve explicit stored lane widths verbatim; only derive width when omitted (e.g. minimal spec JSON)
      const lanes = sortedLanes(doc);
      let cursor = 0;
      lanes.forEach((l, i) => {
        l.order = i;
        let reqW = l.width > 0 ? l.width : 0;
        if (!reqW) {
          reqW = AL.DEFAULTS.minLaneWidth;
          for (const n of doc.nodes) {
            if (n.lane === l.id && Number.isFinite(n.x)) {
              reqW = Math.max(reqW, (n.x - cursor) + n.width + 16);
            }
          }
        }
        l.x = cursor;
        l.width = reqW;
        cursor += reqW;
      });
      doc.lanes = lanes;
      syncLanes(doc);

      // Infer missing ports WITHOUT overwriting saved waypoints! (Fixes Project B bug)
      doc.edges.forEach(e => {
        const s = nodeById(doc, e.from), t = nodeById(doc, e.to);
        if (!s || !t) return;
        if (e.waypoints && e.waypoints.length > 0) {
          if (!e.sourcePort) e.sourcePort = inferPortFacing(s, e.waypoints[0], 'bottom');
          if (!e.targetPort) e.targetPort = inferPortFacing(t, e.waypoints[e.waypoints.length - 1], 'top');
        } else if (!e.sourcePort || !e.targetPort) {
          routeEdge(doc, e);
        }
        if (e.isBackEdge === undefined) {
          e.isBackEdge = (e.from === e.to) || (t.y + t.height / 2 < s.y + s.height / 2 - 4);
        }
      });
      doc.meta.layoutState = 'restored';
    } else if (doc.nodes.some(n => Number.isFinite(n.x) && Number.isFinite(n.y))) {
      mode = 'partial';
      syncLanes(doc);
      placeMissing(doc);
    } else {
      mode = 'auto';
      autoLayout(doc, Object.assign({}, opts, { shapeMode: sm }));
    }
    return { doc, mode, warnings };
  }

  /** Re-run Smart Initial Placement on an existing document. */
  function autoLayout(doc, layoutOptions) {
    const opts = Object.assign({}, layoutOptions || {});
    if (opts.shapeMode) doc.meta.shapeMode = opts.shapeMode;
    const sm = shapeModeOf(doc);
    const input = { lanes: sortedLanes(doc), nodes: doc.nodes, edges: doc.edges };
    const laid = AL.layout(input, Object.assign({}, opts, { shapeMode: sm }));
    // Baseline from candidate B's comparison panel: the same graph laid out
    // naively (input lane order, no crossing reduction, no rerouting).
    const naive = AL.layout(input, Object.assign({}, opts,
      { shapeMode: sm, mode: 'fast', laneOrder: 'keep', crossingReduction: false, routeRefinePasses: 0 }));
    doc.lanes = laid.lanes;
    doc.nodes = laid.nodes;
    doc.edges = laid.edges;
    doc.meta = Object.assign({}, doc.meta, {
      lastAutoLayout: laid.layout, layoutState: 'auto',
      naiveMetrics: AL.computeMetrics(naive, sm),
    });
    syncLanes(doc);
    return laid.layout;
  }

  /** Switch visual shape mode ('uml' | 'rect') without losing node center positions. */
  function setShapeMode(doc, shapeMode) {
    doc.meta = doc.meta || {};
    doc.meta.shapeMode = shapeMode === 'rect' ? 'rect' : 'uml';
    for (const n of doc.nodes) {
      const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
      const sz = AL.nodeSize(n, true, doc.meta.shapeMode);
      n.width = sz.width;
      n.height = sz.height;
      n.x = Math.round((cx - n.width / 2) * 2) / 2;
      n.y = Math.round((cy - n.height / 2) * 2) / 2;
    }
    syncLanes(doc);
    for (const n of doc.nodes) {
      const lane = laneById(doc, n.lane);
      if (lane) {
        n.x = Math.max(lane.x + 6, Math.min(lane.x + lane.width - 6 - n.width, n.x));
      }
    }
    for (const e of doc.edges) {
      if (!e.manual) routeEdge(doc, e);
    }
    return doc;
  }

  /** Canonical JSON serialization preserving exact coordinates, dimensions, ports & waypoints. */
  function serialize(doc) {
    syncLanes(doc);
    const sm = shapeModeOf(doc);
    return clone({
      format: FORMAT,
      version: VERSION,
      has_saved_layout: true,
      // interop with candidate C ('unlaid' | 'auto' | 'manual')
      layoutStatus: (doc.meta.layoutState === 'modified' ||
        (doc.meta.layoutState === 'restored' && (doc.meta.importedManual || doc.edges.some(e => e.manual)))) ? 'manual' : 'auto',
      meta: Object.assign({}, doc.meta, { savedAt: new Date().toISOString() }),
      lanes: sortedLanes(doc),
      nodes: doc.nodes,
      edges: doc.edges.map(e => {
        const s = nodeById(doc, e.from), t = nodeById(doc, e.to);
        return Object.assign({}, e, {
          waypoints: e.waypoints || [],
          isBackEdge: Boolean(e.isBackEdge),
          manual: Boolean(e.manual),
          // full absolute polyline (start anchor, bends, end anchor) so that any
          // renderer (e.g. candidate B's `route` consumers) can draw it as-is
          route: s && t ? AL.edgePolyline(e, s, t, sm).map(p => ({ x: p.x, y: p.y })) : undefined,
        });
      }),
    });
  }

  // ======================================================= editing ops ----
  function obstaclesFor(doc) { return doc.nodes; }

  /** Automatic obstacle-avoiding orthogonal route for a single edge. */
  function routeEdge(doc, edge) {
    const s = nodeById(doc, edge.from), t = nodeById(doc, edge.to);
    if (!s || !t) return edge;
    const sm = shapeModeOf(doc);
    const base = {
      selfLoop: s === t,
      sourcePort: edge.sourcePort,
      targetPort: edge.targetPort,
      shapeMode: sm,
    };
    let r = null;
    if (s !== t && doc.edges.length > 1) {
      // Crossing- and overlap-aware live rerouting: avoid running on top of
      // other edges (no shared runs) and prefer routes with fewer crossings.
      const polys = doc.edges.map(o => {
        if (o === edge) return null;
        const os = nodeById(doc, o.from), ot = nodeById(doc, o.to);
        return os && ot ? AL.edgePolyline(o, os, ot, sm) : null;
      });
      const index = AL.buildSegmentIndex(polys);
      const extraXs = [], extraYs = [];
      for (const h of index.hs) extraYs.push(h.c - 12, h.c + 12);
      for (const v of index.vs) extraXs.push(v.c - 12, v.c + 12);
      r = AL.routeEdge(s, t, obstaclesFor(doc), Object.assign({}, base, {
        stepCost: AL.makeStepCost(index, -1, 90, 5), extraXs, extraYs,
      }));
      if (!r.found) r = null;
    }
    if (!r) r = AL.routeEdge(s, t, obstaclesFor(doc), base);
    edge.sourcePort = r.sourcePort;
    edge.targetPort = r.targetPort;
    edge.waypoints = r.waypoints;
    edge.isBackEdge = (s === t) || (t.y + t.height / 2 < s.y + s.height / 2 - 4);
    return edge;
  }

  /**
   * Update connected edges after a node moves:
   *  - Auto edges (`manual: false`) re-route around obstacles via A*.
   *  - Manual edges (`manual: true`) preserve user waypoints, shifting only
   *    the adjacent coordinate so endpoint segments remain orthogonal.
   */
  function updateEdgesForNode(doc, nodeId) {
    const sm = shapeModeOf(doc);
    for (const e of doc.edges) {
      if (e.from !== nodeId && e.to !== nodeId) continue;
      const s = nodeById(doc, e.from), t = nodeById(doc, e.to);
      if (!s || !t) continue;
      e.isBackEdge = (s === t) || (t.y + t.height / 2 < s.y + s.height / 2 - 4);
      if (!e.manual || !e.waypoints || !e.waypoints.length || e.from === e.to) {
        routeEdge(doc, e);
        continue;
      }
      const wps = e.waypoints;
      if (e.from === nodeId) {
        const a = AL.portPoint(s, e.sourcePort, sm);
        const side = (e.sourcePort || {}).side || 'bottom';
        if (side === 'left' || side === 'right') wps[0].y = a.y;
        else wps[0].x = a.x;
      }
      if (e.to === nodeId) {
        const b = AL.portPoint(t, e.targetPort, sm);
        const side = (e.targetPort || {}).side || 'top';
        const last = wps[wps.length - 1];
        if (side === 'left' || side === 'right') last.y = b.y;
        else last.x = b.x;
      }
    }
  }

  /** Move a node (top-left = x, y), reassigning swimlane when dragged across lanes. */
  function moveNode(doc, id, x, y, opts) {
    const n = nodeById(doc, id);
    if (!n) return null;
    n.x = Math.round(x);
    n.y = Math.round(Math.max(HEADER_H + 6, y));
    const lane = laneAtX(doc, n.x + n.width / 2);
    if (lane) {
      n.lane = lane.id;
      if (n.width + 16 > lane.width) {
        resizeLane(doc, lane.id, n.width + 24);
      }
      if (!(opts && opts.free)) {
        const lo = lane.x + 6, hi = lane.x + lane.width - 6 - n.width;
        n.x = hi < lo ? lane.x + (lane.width - n.width) / 2 : Math.min(Math.max(n.x, lo), hi);
      }
    }
    updateEdgesForNode(doc, id);
    return n;
  }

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
    for (const e of doc.edges) {
      for (const p of (e.waypoints || [])) p.x = map(p.x);
    }
  }

  /**
   * Reorder swimlanes; nodes & waypoints translate with their swimlane,
   * and non-manual cross-lane edges whose side ports reversed or hit obstacles
   * are cleanly re-routed (fixing Project B's folded side-port bug).
   */
  function reorderLanes(doc, orderedIds) {
    syncLanes(doc);
    const before = doc.lanes.map(l => ({ id: l.id, x: l.x, width: l.width }));
    const pos = new Map(orderedIds.map((id, i) => [id, i]));
    doc.lanes.forEach(l => { l.order = pos.has(l.id) ? pos.get(l.id) : 1e6 + l.order; });
    syncLanes(doc);
    applyLaneMap(doc, before);

    const sm = shapeModeOf(doc);
    doc.edges.forEach(e => {
      if (e.manual) return;
      if (e.from === e.to) { routeEdge(doc, e); return; }
      const s = nodeById(doc, e.from), t = nodeById(doc, e.to);
      if (!s || !t || s.lane === t.lane) return;
      const scx = s.x + s.width / 2, tcx = t.x + t.width / 2;
      const sSide = (e.sourcePort || {}).side;
      const tSide = (e.targetPort || {}).side;
      const sideFlipped =
        (sSide === 'right' && tcx < scx) ||
        (sSide === 'left' && tcx > scx) ||
        (tSide === 'right' && scx < tcx) ||
        (tSide === 'left' && scx > tcx);
      let hitsNode = false;
      if (!sideFlipped) {
        const pts = AL.edgePolyline(e, s, t, sm);
        for (const n of doc.nodes) {
          if (n.id === e.from || n.id === e.to) continue;
          for (let i = 0; i + 1 < pts.length; i++) {
            if (AL.segmentHitsBox(pts[i], pts[i + 1], n)) { hitsNode = true; break; }
          }
          if (hitsNode) break;
        }
      }
      if (sideFlipped || hitsNode) {
        delete e.sourcePort;
        delete e.targetPort;
        routeEdge(doc, e);
      }
    });
  }

  function moveLane(doc, id, delta) {
    const ids = sortedLanes(doc).map(l => l.id);
    const i = ids.indexOf(id), j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return false;
    ids.splice(i, 1);
    ids.splice(j, 0, id);
    reorderLanes(doc, ids);
    return true;
  }

  function minLaneWidth(doc, id) {
    let w = MIN_LANE_W;
    for (const n of doc.nodes) if (n.lane === id) w = Math.max(w, n.width + 16);
    return w;
  }

  function resizeLane(doc, id, width) {
    syncLanes(doc);
    const lane = laneById(doc, id);
    if (!lane) return;
    width = Math.max(minLaneWidth(doc, id), Math.round(width));
    const right = lane.x + lane.width;
    lane.width = width;
    syncLanes(doc);
    const delta = lane.x + width - right;
    for (const n of doc.nodes) {
      const cx = n.x + n.width / 2;
      if (cx >= right) n.x += delta;
      else if (n.lane === id && n.x + n.width > lane.x + width - 6) {
        n.x = lane.x + width - 6 - n.width;
        updateEdgesForNode(doc, n.id);
      }
    }
    for (const e of doc.edges) {
      for (const p of (e.waypoints || [])) {
        if (p.x >= right) p.x += delta;
        else if (p.x > lane.x + width && p.x < right) p.x = lane.x + width - 4;
      }
    }
  }

  let seq = 0;
  function uniqueId(prefix, taken) {
    let id;
    do { id = prefix + (++seq); } while (taken.has(id));
    return id;
  }

  function addLane(doc, name) {
    syncLanes(doc);
    const id = uniqueId('L', new Set(doc.lanes.map(l => l.id)));
    doc.lanes.push({ id, name: name || '新泳道', order: doc.lanes.length, width: AL.DEFAULTS.minLaneWidth });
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
    if (doc.lanes.length) applyLaneMap(doc, before);
  }

  function addNode(doc, props) {
    const id = props.id || uniqueId('N', new Set(doc.nodes.map(n => n.id)));
    const node = Object.assign({ id, label: '新活動', type: 'action' }, props, { id });
    node.type = AL.normType(node.type);
    Object.assign(node, AL.nodeSize(node, true, shapeModeOf(doc)));
    const cx = Number.isFinite(props.cx) ? props.cx : props.x + node.width / 2;
    const cy = Number.isFinite(props.cy) ? props.cy : props.y + node.height / 2;
    delete node.cx; delete node.cy;
    node.x = cx - node.width / 2;
    node.y = cy - node.height / 2;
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
      Object.assign(n, AL.nodeSize(n, true, shapeModeOf(doc)));
      n.x = Math.round(cx - n.width / 2);
      n.y = Math.round(cy - n.height / 2);
    }
    if ('lane' in props) {
      const lane = laneById(doc, props.lane);
      if (lane) n.x = Math.round(lane.x + (lane.width - n.width) / 2);
    }
    moveNode(doc, id, n.x, n.y);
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

  function deleteEdge(doc, id) {
    doc.edges = doc.edges.filter(e => e.id !== id);
  }

  /** Place newly added nodes that lack coordinates without disturbing existing ones. */
  function placeMissing(doc) {
    syncLanes(doc);
    const sm = shapeModeOf(doc);
    const missing = doc.nodes.filter(n => !(Number.isFinite(n.x) && Number.isFinite(n.y)));
    for (const n of missing) {
      Object.assign(n, AL.nodeSize(n, true, sm));
      const lane = laneById(doc, n.lane) || sortedLanes(doc)[0];
      const placedPred = doc.edges.map(e => e.to === n.id ? nodeById(doc, e.from) : null)
        .find(p => p && Number.isFinite(p.x) && Number.isFinite(p.y));
      let y = placedPred ? placedPred.y + placedPred.height + 52 : HEADER_H + 32;
      const x = lane.x + (lane.width - n.width) / 2;
      const placed = doc.nodes.filter(o => o !== n && Number.isFinite(o.x) && Number.isFinite(o.y));
      const hit = yy => placed.some(o => x < o.x + o.width + 10 && o.x < x + n.width + 10 && yy < o.y + o.height + 16 && o.y < yy + n.height + 16);
      let guard = 0;
      while (hit(y) && guard++ < 500) y += 22;
      n.x = Math.round(x);
      n.y = Math.round(y);
    }
    doc.edges.forEach(e => {
      if (!e.sourcePort || !e.targetPort || missing.some(n => n.id === e.from || n.id === e.to)) {
        routeEdge(doc, e);
      }
    });
    syncLanes(doc);
    return missing.length;
  }

  // ======================================================== edge editing --
  function beginSegmentDrag(doc, edge, index) {
    const s = nodeById(doc, edge.from), t = nodeById(doc, edge.to);
    const pts = AL.edgePolyline(edge, s, t, shapeModeOf(doc)).map(p => ({ x: p.x, y: p.y }));
    if (index < 0 || index >= pts.length - 1) return null;
    const horizontal = Math.abs(pts[index].y - pts[index + 1].y) < 0.5;
    const axis = horizontal ? 'y' : 'x';
    const STUB = 16;
    const NRM = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };
    let a = index, b = index + 1;
    if (b === pts.length - 1) {
      const T = pts[pts.length - 1], nrm = NRM[(edge.targetPort || {}).side || 'top'];
      const st = { x: T.x + nrm[0] * STUB, y: T.y + nrm[1] * STUB };
      const m = horizontal ? { x: st.x, y: pts[a].y } : { x: pts[a].x, y: st.y };
      pts.splice(pts.length - 1, 0, m, st);
      b = a + 1;
    }
    if (a === 0) {
      const S = pts[0], nrm = NRM[(edge.sourcePort || {}).side || 'bottom'];
      const st = { x: S.x + nrm[0] * STUB, y: S.y + nrm[1] * STUB };
      const m = horizontal ? { x: st.x, y: pts[1].y } : { x: pts[1].x, y: st.y };
      pts.splice(1, 0, st, m);
      a = 2;
      b += 2;
    }
    // A leg that connects the dragged segment to a port must keep leaving /
    // entering along the port normal, otherwise it would run back through the
    // node. Clamp the drag so the leg keeps at least STUB px.
    let min = -Infinity, max = Infinity;
    const limit = (P, side) => {
      const n = NRM[side];
      if (!n || (axis === 'y' ? n[1] : n[0]) === 0) return;
      const edgeVal = axis === 'y' ? P.y : P.x;
      if ((axis === 'y' ? n[1] : n[0]) > 0) min = Math.max(min, edgeVal + STUB);
      else max = Math.min(max, edgeVal - STUB);
    };
    if (b === pts.length - 2) limit(pts[pts.length - 1], (edge.targetPort || {}).side || 'top');
    if (a === 1) limit(pts[0], (edge.sourcePort || {}).side || 'bottom');
    return { pts, a, b, axis, origin: pts[a][axis], min, max };
  }

  function dragSegment(edge, drag, value) {
    if (drag.min <= drag.max) value = Math.min(drag.max, Math.max(drag.min, value));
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

  /** Remove an interior bend point (integrated from Project A's double-click waypoint removal). */
  function removeWaypoint(doc, edge, polyPointIndex) {
    const s = nodeById(doc, edge.from), t = nodeById(doc, edge.to);
    if (!s || !t) return;
    const pts = AL.edgePolyline(edge, s, t, shapeModeOf(doc)).map(p => ({ x: p.x, y: p.y }));
    if (polyPointIndex <= 0 || polyPointIndex >= pts.length - 1) return;
    pts.splice(polyPointIndex, 1);
    const ortho = AL.orthogonalize(pts, (edge.sourcePort || {}).side || 'bottom', (edge.targetPort || {}).side || 'top');
    edge.waypoints = ortho.slice(1, -1);
    edge.manual = edge.waypoints.length > 0;
  }

  function resetEdge(doc, edge) {
    edge.manual = false;
    edge.waypoints = [];
    delete edge.sourcePort;
    delete edge.targetPort;
    routeEdge(doc, edge);
  }

  return {
    FORMAT, VERSION, normalize, hasLayout, prepare, autoLayout, setShapeMode, serialize,
    syncLanes, sortedLanes, contentHeight, laneById, nodeById, laneAtX, edgePoints,
    routeEdge, updateEdgesForNode, moveNode, reorderLanes, moveLane, resizeLane, minLaneWidth,
    addLane, deleteLane, addNode, updateNode, deleteNode, addEdge, deleteEdge, placeMissing,
    beginSegmentDrag, dragSegment, endSegmentDrag, removeWaypoint, resetEdge, clone,
  };
}));
