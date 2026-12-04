/*
 * Unified Swimlane-Aware Sugiyama Layout Engine for UML Activity Diagrams.
 *
 * Pipeline:
 *   1. Graph analysis & cycle removal: `initial`-node priority + Eades
 *      (inDeg - outDeg) tie-breaking for cyclic components.
 *   2. Layer assignment: longest-path + 24-pass Network-Simplex-like edge-span
 *      balancing + per-(lane, layer) congestion relief.
 *   3. Long-edge splitting: congestion-aware dummy chains for both forward
 *      and reversed loop edges so back-edges receive dedicated non-crossing
 *      vertical columns and horizontal channel tracks.
 *   4. Joint swimlane ordering (for nLanes >= 2): exhaustive Heap's search
 *      (k <= 8) or multi-start insertion + 2-opt search (k > 8), combining
 *      cross-lane span, left-to-right forward flow bias, start-lane orientation,
 *      input-order stability tie-breaking, full crossing evaluation & hill climbing.
 *   5. Crossing reduction: Fenwick-tree O(E log V) bilayer crossing count +
 *      true lane-band coordinate (0.7 * barycenter + 0.3 * median) sweeps
 *      (immune to empty-lane index distortion) + adjacent transpose.
 *   6. Coordinate assignment: CJK-aware multi-line label sizing, O(n)
 *      Pool-Adjacent-Violators (PAV) isotonic regression, plus chain &
 *      incident-segment straightening passes.
 *   7. Orthogonal edge routing: conflict-free diamond 4-tip port distribution
 *      (both bottom split & top merge/loop tips), arc-spread circle ports,
 *      and topological track assignment (`assignTracks`) in inter-layer channels.
 *   8. Real-time A* obstacle-avoiding orthogonal router (`routeEdge`) for
 *      interactive editing, plus `computeMetrics` with `collinearOverlaps`.
 *
 * Zero dependencies. Works in Browser (`window.ActivityLayout`) and Node (`require`).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ActivityLayout = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULTS = {
    laneHeaderHeight: 44,
    topMargin: 28,
    bottomMargin: 44,
    lanePadding: 26,
    minLaneWidth: 205,
    nodeGap: 38,
    dummyWidth: 12,
    dummyGap: 14,
    layerGap: 48,
    trackSpacing: 12,
    laneOrder: 'optimize', // 'optimize' | 'keep'
    shapeMode: 'uml',      // 'uml' | 'rect'
    crossingReduction: true,
    maxSweeps: 28,
    exhaustiveLaneLimit: 8,
    laneCandidates: 8,
    laneSpanWeight: 0.45,
    backwardFlowWeight: 0.08,
    startBiasWeight: 0.05,
    coordIterations: 14,
    portSpacing: 18,
    routeRefinePasses: 3,     // crossing-aware rerouting passes (0 = off)
    routeRefineBudgetMs: 1500,
  };

  // Layout effort presets (idea adopted from candidate C's fast/balanced/quality).
  // Values are search budgets, not time guarantees.
  const MODES = {
    fast: { laneCandidates: 4, maxSweeps: 12, routeRefinePasses: 0 },
    balanced: {},
    quality: { laneCandidates: 24, maxSweeps: 60, routeRefinePasses: 5, routeRefineBudgetMs: 6000 },
  };

  // ------------------------------------------------------------------ text --
  const FONT_SIZE = 13;
  const LINE_HEIGHT = 17;
  const CJK = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
  const TOKEN = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]|[^\s\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]+|\s+/g;

  function charWidth(ch) {
    if (CJK.test(ch)) return FONT_SIZE;
    if (ch === ' ') return FONT_SIZE * 0.3;
    if (/[A-Z0-9]/.test(ch)) return FONT_SIZE * 0.64;
    if (/[mw]/.test(ch)) return FONT_SIZE * 0.8;
    if (/[il.,:;'|!]/.test(ch)) return FONT_SIZE * 0.3;
    return FONT_SIZE * 0.55;
  }

  function textWidth(s) {
    let w = 0;
    for (const ch of String(s == null ? '' : s)) w += charWidth(ch);
    return w;
  }

  function wrapLabel(label, maxWidth) {
    const tokens = String(label == null ? '' : label).match(TOKEN) || [];
    const lines = [];
    let cur = '';
    for (const t of tokens) {
      if (/^\s+$/.test(t)) {
        if (cur) cur += ' ';
        continue;
      }
      const cand = cur + t;
      if (!cur.trim() || textWidth(cand) <= maxWidth) cur = cand;
      else {
        lines.push(cur.trimEnd());
        cur = t;
      }
    }
    if (cur.trim()) lines.push(cur.trimEnd());
    return lines.length ? lines : [''];
  }

  // ----------------------------------------------------------- node types --
  const TYPE_ALIASES = {
    start: 'initial', initial: 'initial', initialnode: 'initial',
    end: 'final', final: 'final', activityfinal: 'final', flowfinal: 'final', finalnode: 'final',
    decision: 'decision', branch: 'decision', choice: 'decision',
    merge: 'merge', fork: 'fork', join: 'join', sync: 'fork', synchronization: 'fork',
  };

  function normType(t) {
    const k = String(t || 'action').toLowerCase().replace(/[\s_-]/g, '');
    return TYPE_ALIASES[k] || 'action';
  }

  function shapeOf(type, shapeMode) {
    if (shapeMode === 'rect') return 'rect';
    type = normType(type);
    if (type === 'initial' || type === 'final') return 'circle';
    if (type === 'decision' || type === 'merge') return 'diamond';
    if (type === 'fork' || type === 'join') return 'bar';
    return 'rect';
  }

  function nodeSize(node, ignoreStored, shapeMode) {
    if (!ignoreStored && node && node.width > 0 && node.height > 0) {
      return { width: +node.width, height: +node.height };
    }
    const t = normType(node && node.type);
    if (shapeMode !== 'rect') {
      switch (t) {
        case 'initial': return { width: 30, height: 30 };
        case 'final': return { width: 34, height: 34 };
        case 'decision':
        case 'merge': return { width: 56, height: 56 };
        case 'fork':
        case 'join': return { width: 120, height: 10 };
      }
    }
    const fallbackLabel = (node && node.label) ? node.label : (t !== 'action' ? t.toUpperCase() : '');
    const lines = wrapLabel(fallbackLabel, 172);
    const tw = Math.max.apply(null, lines.map(textWidth));
    return {
      width: Math.round(clamp(tw + 32, 114, 214)),
      height: Math.max(46, lines.length * LINE_HEIGHT + 22),
    };
  }

  // ------------------------------------------------------------- geometry --
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  /** Absolute coordinate of a port on `n = {x,y,width,height,type}`. */
  function portPoint(n, port, shapeMode) {
    const side = (port && port.side) || 'bottom';
    let r = port && Number.isFinite(port.ratio) ? clamp(port.ratio, 0.08, 0.92) : 0.5;
    const sh = shapeOf(n.type, shapeMode);
    if (sh === 'diamond') {
      const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
      const hw = n.width / 2, hh = n.height / 2;
      if (side === 'left') return { x: n.x, y: cy };
      if (side === 'right') return { x: n.x + n.width, y: cy };
      const dx = clamp((r - 0.5) * n.width, -hw * 0.65, hw * 0.65);
      const insetY = hh * (Math.abs(dx) / Math.max(hw, 1));
      return {
        x: Math.round((cx + dx) * 2) / 2,
        y: Math.round((side === 'top' ? n.y + insetY : n.y + n.height - insetY) * 2) / 2,
      };
    }
    if (sh === 'bar' && (side === 'left' || side === 'right')) r = 0.5;
    if (sh === 'circle') {
      const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
      const rad = Math.min(n.width, n.height) / 2;
      if (side === 'top' || side === 'bottom') {
        const dx = clamp((r - 0.5) * n.width, -rad * 0.75, rad * 0.75);
        const dy = Math.sqrt(Math.max(0, rad * rad - dx * dx));
        return { x: Math.round((cx + dx) * 2) / 2, y: Math.round((cy + (side === 'top' ? -dy : dy)) * 2) / 2 };
      }
      const dy = clamp((r - 0.5) * n.height, -rad * 0.75, rad * 0.75);
      const dx = Math.sqrt(Math.max(0, rad * rad - dy * dy));
      return { x: Math.round((cx + (side === 'left' ? -dx : dx)) * 2) / 2, y: Math.round((cy + dy) * 2) / 2 };
    }
    switch (side) {
      case 'top': return { x: n.x + r * n.width, y: n.y };
      case 'left': return { x: n.x, y: n.y + r * n.height };
      case 'right': return { x: n.x + n.width, y: n.y + r * n.height };
      default: return { x: n.x + r * n.width, y: n.y + n.height };
    }
  }

  const NORMALS = {
    top: { x: 0, y: -1 },
    bottom: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 },
  };
  function isHorizontalSide(side) { return side === 'left' || side === 'right'; }

  function simplifyPoints(pts) {
    const out = [];
    for (const p of pts) {
      const q = out[out.length - 1];
      if (q && Math.abs(q.x - p.x) < 0.5 && Math.abs(q.y - p.y) < 0.5) continue;
      out.push({ x: p.x, y: p.y });
    }
    for (let i = out.length - 2; i >= 1; i--) {
      const a = out[i - 1], b = out[i], c = out[i + 1];
      const colX = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5;
      const colY = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5;
      if (colX || colY) out.splice(i, 1);
    }
    return out;
  }

  function orthogonalize(pts, sourceSide, targetSide) {
    if (pts.length < 2) return pts.slice();
    const out = [pts[0]];
    let prev = isHorizontalSide(sourceSide) ? 'v' : 'h';
    for (let i = 1; i < pts.length; i++) {
      const p = out[out.length - 1], q = pts[i];
      const dx = Math.abs(p.x - q.x), dy = Math.abs(p.y - q.y);
      if (dx < 0.5 || dy < 0.5) {
        out.push(q);
        if (!(dx < 0.5 && dy < 0.5)) prev = dx < 0.5 ? 'v' : 'h';
        continue;
      }
      let verticalFirst = prev === 'h';
      if (i === pts.length - 1) verticalFirst = isHorizontalSide(targetSide);
      out.push(verticalFirst ? { x: p.x, y: q.y } : { x: q.x, y: p.y }, q);
      prev = verticalFirst ? 'h' : 'v';
    }
    return simplifyPoints(out);
  }

  function edgePolyline(edge, src, tgt, shapeMode) {
    const a = portPoint(src, edge.sourcePort, shapeMode);
    const b = portPoint(tgt, edge.targetPort, shapeMode);
    const pts = [a].concat((edge.waypoints || []).map(p => ({ x: p.x, y: p.y })), [b]);
    return orthogonalize(pts, (edge.sourcePort || {}).side || 'bottom', (edge.targetPort || {}).side || 'top');
  }

  function now() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }
  function range(n) {
    const a = new Array(n);
    for (let i = 0; i < n; i++) a[i] = i;
    return a;
  }

  /** Bilayer crossing count via Fenwick tree (BIT) in O(E log V). */
  function countLayerCrossings(upper, pos, down, lowerSize) {
    const pairs = [];
    for (const a of upper) {
      for (const nb of down[a]) pairs.push(pos[a] * 100000 + pos[nb.e]);
    }
    if (pairs.length < 2) return 0;
    pairs.sort((x, y) => x - y);
    const tree = new Int32Array(lowerSize + 1);
    let total = 0, inserted = 0;
    for (const key of pairs) {
      const pb = key % 100000;
      let s = 0;
      for (let i = pb + 1; i > 0; i -= i & -i) s += tree[i];
      total += inserted - s;
      for (let i = pb + 1; i <= lowerSize; i += i & -i) tree[i]++;
      inserted++;
    }
    return total;
  }

  // ===================================================================== //
  //                                LAYOUT                                  //
  // ===================================================================== //
  function layout(input, options) {
    const mode = (options && MODES[options.mode]) ? options.mode : 'balanced';
    const opt = Object.assign({}, DEFAULTS, MODES[mode], options || {});
    const t0 = now();

    // ---------------------------------------------------- 1. analysis --
    const lanes = (input.lanes || []).map(l => Object.assign({}, l, { name: l.name == null ? String(l.id) : String(l.name) }));
    const laneIdx = new Map(lanes.map((l, i) => [l.id, i]));
    const nodes = (input.nodes || []).map(n => {
      const type = normType(n.type);
      const size = nodeSize(Object.assign({}, n, { type }), true, opt.shapeMode);
      const lid = n.lane == null ? '__unassigned' : n.lane;
      if (!laneIdx.has(lid)) {
        laneIdx.set(lid, lanes.length);
        lanes.push({ id: lid, name: lid === '__unassigned' ? '(unassigned)' : String(lid) });
      }
      return { src: n, id: n.id, type, lane: laneIdx.get(lid), w: size.width, h: size.height };
    });

    const nN = nodes.length;
    if (nN === 0) {
      let lx = 0;
      const outLanes = lanes.map((l, ord) => {
        const w = Math.max(opt.minLaneWidth, Math.ceil(textWidth(l.name) * 1.1 + 44));
        const item = Object.assign({}, l, { order: ord, x: lx, width: w, height: opt.laneHeaderHeight + 200 });
        lx += w;
        return item;
      });
      return {
        lanes: outLanes, nodes: [], edges: [],
        layout: {
          algorithm: 'hybrid-swimlane-sugiyama',
          layers: 0, reversedEdges: 0, dummyNodes: 0,
          laneOrderInput: lanes.map(l => l.id), laneOrder: lanes.map(l => l.id),
          laneSearch: 'none', candidatesEvaluated: 0, layeredCrossings: 0, laneSpan: 0,
          timeMs: Math.round((now() - t0) * 10) / 10,
        },
      };
    }

    const nLanes = lanes.length;
    const nodeIdx = new Map(nodes.map((n, i) => [n.id, i]));
    const edges = [];
    (input.edges || []).forEach(e => {
      const u = nodeIdx.get(e.from), v = nodeIdx.get(e.to);
      if (u === undefined || v === undefined) return;
      edges.push({ src: e, u, v, self: u === v });
    });

    const outAdj = range(nN).map(() => []);
    const inDeg = new Int32Array(nN);
    const outDeg = new Int32Array(nN);
    edges.forEach((e, k) => {
      if (!e.self) {
        outAdj[e.u].push(k);
        inDeg[e.v]++;
        outDeg[e.u]++;
      }
    });

    // ---------------------------------------------- 2. cycle removal --
    const tierOf = i => (nodes[i].type === 'initial' ? 0 : inDeg[i] === 0 ? 1 : 2);
    const visitOrder = range(nN).sort((a, b) =>
      (tierOf(a) - tierOf(b)) || ((inDeg[a] - outDeg[a]) - (inDeg[b] - outDeg[b])) || (a - b)
    );
    const dfsState = new Uint8Array(nN);
    const reversed = new Set();
    for (const s of visitOrder) {
      if (dfsState[s]) continue;
      const stack = [[s, 0]];
      dfsState[s] = 1;
      while (stack.length) {
        const top = stack[stack.length - 1];
        const v = top[0];
        if (top[1] < outAdj[v].length) {
          const k = outAdj[v][top[1]++];
          const w = edges[k].v;
          if (dfsState[w] === 1) reversed.add(k);
          else if (dfsState[w] === 0) {
            dfsState[w] = 1;
            stack.push([w, 0]);
          }
        } else {
          dfsState[v] = 2;
          stack.pop();
        }
      }
    }
    edges.forEach((e, k) => {
      e.reversed = reversed.has(k);
      e.a = e.reversed ? e.v : e.u; // upper node in DAG
      e.b = e.reversed ? e.u : e.v; // lower node in DAG
    });

    // ------------------------------------------- 3. layer assignment --
    const preds = range(nN).map(() => []), succs = range(nN).map(() => []);
    edges.forEach(e => {
      if (!e.self) {
        succs[e.a].push(e.b);
        preds[e.b].push(e.a);
      }
    });
    const remDeg = preds.map(p => p.length);
    const topo = [];
    const queue = range(nN).filter(i => remDeg[i] === 0).sort((a, b) => tierOf(a) - tierOf(b) || a - b);
    while (queue.length) {
      const v = queue.shift();
      topo.push(v);
      for (const w of succs[v]) if (--remDeg[w] === 0) queue.push(w);
    }
    if (topo.length < nN) {
      const seen = new Set(topo);
      for (let i = 0; i < nN; i++) if (!seen.has(i)) topo.push(i);
    }

    const layer = new Int32Array(nN);
    for (const v of topo) {
      for (const w of succs[v]) layer[w] = Math.max(layer[w], layer[v] + 1);
    }

    const congestion = new Map();
    const ckey = (lane, l) => lane * 100003 + l;
    const addC = (lane, l, d) => congestion.set(ckey(lane, l), (congestion.get(ckey(lane, l)) || 0) + d);
    for (let i = 0; i < nN; i++) addC(nodes[i].lane, layer[i], 1);

    for (let pass = 0; pass < 24; pass++) {
      let changed = false;
      for (const v of topo) {
        if (nodes[v].type === 'initial') continue;
        const pin = preds[v].length, pout = succs[v].length;
        if (pin === 0 && pout === 0) continue;
        const lo = pin ? Math.max.apply(null, preds[v].map(a => layer[a] + 1)) : 0;
        const hi = pout ? Math.min.apply(null, succs[v].map(b => layer[b] - 1)) : lo;
        if (lo > hi) continue;
        let target = layer[v];
        if (pin < pout) target = hi;
        else if (pin > pout) target = lo;
        else {
          let best = Infinity;
          for (let l = lo; l <= hi; l++) {
            const c = (congestion.get(ckey(nodes[v].lane, l)) || 0) - (l === layer[v] ? 1 : 0);
            const score = c * 10 + Math.abs(l - layer[v]) * 0.1;
            if (score < best) { best = score; target = l; }
          }
        }
        if (target !== layer[v]) {
          addC(nodes[v].lane, layer[v], -1);
          addC(nodes[v].lane, target, 1);
          layer[v] = target;
          changed = true;
        }
      }
      if (!changed) break;
    }

    let minL = Infinity;
    for (let i = 0; i < nN; i++) minL = Math.min(minL, layer[i]);
    for (let i = 0; i < nN; i++) layer[i] -= minL;
    let nLayers = 0;
    for (let i = 0; i < nN; i++) nLayers = Math.max(nLayers, layer[i] + 1);

    // ------------------------------------------ 4. long edge splitting --
    // Both forward and reversed back-edges get dummy chains so back-edges
    // participate in crossing minimization, PAV columns, and channel tracks!
    const el = nodes.map((n, i) => ({ real: i, lane: n.lane, layer: layer[i], w: n.w }));
    const realPerLaneLayer = new Map();
    for (let i = 0; i < nN; i++) {
      const k = ckey(nodes[i].lane, layer[i]);
      realPerLaneLayer.set(k, (realPerLaneLayer.get(k) || 0) + 1);
    }

    const chains = new Array(edges.length).fill(null);
    edges.forEach((e, k) => {
      if (e.self) return;
      const la = layer[e.a], lb = layer[e.b];
      const chain = [e.a];
      if (lb - la > 1) {
        const laneA = nodes[e.a].lane, laneB = nodes[e.b].lane;
        let dl = laneA;
        if (laneA !== laneB) {
          let ca = 0, cb = 0;
          for (let l = la + 1; l < lb; l++) {
            ca += realPerLaneLayer.get(ckey(laneA, l)) || 0;
            cb += realPerLaneLayer.get(ckey(laneB, l)) || 0;
          }
          dl = cb < ca ? laneB : laneA;
        }
        for (let l = la + 1; l < lb; l++) {
          chain.push(el.length);
          el.push({ real: -1, edge: k, lane: dl, layer: l, w: opt.dummyWidth });
        }
      }
      chain.push(e.b);
      chains[k] = chain;
    });

    const nE = el.length;
    const up = range(nE).map(() => []), down = range(nE).map(() => []);
    chains.forEach(chain => {
      if (!chain) return;
      for (let i = 0; i + 1 < chain.length; i++) {
        const a = chain[i], b = chain[i + 1];
        const w = (el[a].real < 0 && el[b].real < 0) ? 8 : (el[a].real < 0 || el[b].real < 0) ? 2 : 1;
        down[a].push({ e: b, w });
        up[b].push({ e: a, w });
      }
    });

    const layersBase = range(nLayers).map(() => []);
    for (let i = 0; i < nE; i++) layersBase[el[i].layer].push(i);

    // --------------------------------------- 6. crossing reduction ----
    function crossingsOf(order, pos) {
      let c = 0;
      for (let l = 0; l + 1 < order.length; l++) {
        c += countLayerCrossings(order[l], pos, down, order[l + 1].length);
      }
      return c;
    }

    function orderLayers(laneRank) {
      const pos = new Int32Array(nE);
      const bandX = new Float64Array(nE);
      const order = layersBase.map(l => l.slice());

      const refreshLayerCoords = layerArr => {
        const laneCounts = new Int32Array(nLanes);
        const laneSeen = new Int32Array(nLanes);
        for (let i = 0; i < layerArr.length; i++) {
          const e = layerArr[i];
          pos[e] = i;
          laneCounts[el[e].lane]++;
        }
        for (let i = 0; i < layerArr.length; i++) {
          const e = layerArr[i];
          const li = el[e].lane;
          const idxInLane = laneSeen[li]++;
          bandX[e] = laneRank[li] * 100 + ((idxInLane + 0.5) / laneCounts[li]) * 80;
        }
      };

      const key = new Float64Array(nE);
      const sortBy = layerArr => {
        layerArr.sort((a, b) => (laneRank[el[a].lane] - laneRank[el[b].lane]) || (key[a] - key[b]) || (pos[a] - pos[b]));
        refreshLayerCoords(layerArr);
      };

      order.forEach(refreshLayerCoords);
      if (!opt.crossingReduction) {
        for (const lay of order) {
          for (const e of lay) key[e] = e;
          sortBy(lay);
        }
        return { order, crossings: crossingsOf(order, pos) };
      }

      const hybridScore = (nbs, fallback) => {
        if (!nbs.length) return fallback;
        if (nbs.length === 1) return bandX[nbs[0].e];
        const vals = nbs.map(nb => bandX[nb.e]).sort((a, b) => a - b);
        let sum = 0;
        for (let i = 0; i < vals.length; i++) sum += vals[i];
        const bary = sum / vals.length;
        const mid = vals.length >> 1;
        const med = (vals.length & 1) ? vals[mid] : 0.5 * (vals[mid - 1] + vals[mid]);
        return 0.7 * bary + 0.3 * med;
      };

      if (order.length) {
        order[0].forEach(e => { key[e] = e; });
        sortBy(order[0]);
      }
      for (let l = 1; l < order.length; l++) {
        for (const e of order[l]) key[e] = hybridScore(up[e], bandX[e] + 1e-3 * e);
        sortBy(order[l]);
      }

      let best = order.map(l => l.slice());
      let bestC = crossingsOf(order, pos);
      if (bestC === 0) return { order: best, crossings: bestC };

      let stale = 0;
      for (let it = 0; it < opt.maxSweeps && bestC > 0; it++) {
        if (it % 2 === 0) {
          for (let l = 1; l < order.length; l++) {
            for (const e of order[l]) key[e] = hybridScore(up[e], down[e].length ? hybridScore(down[e], bandX[e]) : bandX[e]);
            sortBy(order[l]);
          }
        } else {
          for (let l = order.length - 2; l >= 0; l--) {
            for (const e of order[l]) key[e] = hybridScore(down[e], up[e].length ? hybridScore(up[e], bandX[e]) : bandX[e]);
            sortBy(order[l]);
          }
        }
        transpose(order, pos, refreshLayerCoords, laneRank);
        const c = crossingsOf(order, pos);
        if (c < bestC) {
          bestC = c;
          best = order.map(l => l.slice());
          stale = 0;
        } else if (++stale >= 6) break;
      }
      return { order: best, crossings: bestC };
    }

    function pairCross(a, b, pos) {
      let c = 0;
      for (const x of up[a]) for (const y of up[b]) if (pos[x.e] > pos[y.e]) c++;
      for (const x of down[a]) for (const y of down[b]) if (pos[x.e] > pos[y.e]) c++;
      return c;
    }

    function transpose(order, pos, refreshLayerCoords, laneRank) {
      let improved = true, rounds = 0;
      while (improved && rounds++ < 8) {
        improved = false;
        for (const lay of order) {
          let layChanged = false;
          for (let i = 0; i + 1 < lay.length; i++) {
            const a = lay[i], b = lay[i + 1];
            if (laneRank[el[a].lane] !== laneRank[el[b].lane]) continue;
            if (pairCross(b, a, pos) < pairCross(a, b, pos)) {
              lay[i] = b; lay[i + 1] = a;
              pos[b] = i; pos[a] = i + 1;
              improved = true; layChanged = true;
            }
          }
          if (layChanged) refreshLayerCoords(lay);
        }
      }
    }

    // -------------------------------------------- 5. lane ordering ----
    const W = range(nLanes).map(() => new Float64Array(nLanes));
    const D = range(nLanes).map(() => new Float64Array(nLanes));
    edges.forEach(e => {
      const la = nodes[e.u].lane, lb = nodes[e.v].lane;
      if (la !== lb) {
        W[la][lb] += 1;
        W[lb][la] += 1;
        if (!e.reversed) D[la][lb] += 1;
      }
    });

    const startWeight = new Float64Array(nLanes);
    for (let i = 0; i < nN; i++) {
      if (nodes[i].type === 'initial') startWeight[nodes[i].lane] += 3.0;
      else if (inDeg[i] === 0 || layer[i] === 0) startWeight[nodes[i].lane] += 1.0;
    }

    const spanCost = perm => {
      const rank = rankOf(perm);
      let c = 0;
      for (let a = 0; a < nLanes; a++) {
        for (let b = a + 1; b < nLanes; b++) {
          if (W[a][b]) c += W[a][b] * Math.abs(rank[a] - rank[b]);
        }
      }
      return c;
    };

    const flowBiasCost = perm => {
      let backward = 0, startBias = 0;
      for (let i = 0; i < nLanes; i++) {
        const la = perm[i];
        startBias += startWeight[la] * i;
        for (let j = i + 1; j < nLanes; j++) {
          const lb = perm[j];
          backward += D[lb][la];
        }
      }
      return opt.backwardFlowWeight * backward + opt.startBiasWeight * startBias;
    };

    const inversionsVsInput = perm => {
      let inv = 0;
      for (let i = 0; i < perm.length; i++) {
        for (let j = i + 1; j < perm.length; j++) if (perm[i] > perm[j]) inv++;
      }
      return inv;
    };

    const proxyCost = perm => opt.laneSpanWeight * spanCost(perm) + flowBiasCost(perm) + 0.001 * inversionsVsInput(perm);

    const evalCache = new Map();
    function evaluate(perm) {
      const key = perm.join(',');
      if (evalCache.has(key)) return evalCache.get(key);
      const res = orderLayers(rankOf(perm));
      res.perm = perm.slice();
      res.span = spanCost(perm);
      res.score = res.crossings + opt.laneSpanWeight * res.span + flowBiasCost(perm) + 0.001 * inversionsVsInput(perm);
      evalCache.set(key, res);
      return res;
    }

    const bestOrientation = perm => {
      const rev = perm.slice().reverse();
      return proxyCost(rev) < proxyCost(perm) - 1e-9 ? rev : perm;
    };

    const inputPerm = range(nLanes);
    let candidates = [inputPerm];
    let searchInfo = { method: 'keep', candidatesEvaluated: 1 };

    if (opt.laneOrder !== 'keep' && nLanes >= 2) {
      if (nLanes === 2) {
        candidates = [[0, 1], [1, 0]];
        searchInfo.method = 'exhaustive';
      } else {
        let ranked = [];
        if (nLanes <= opt.exhaustiveLaneLimit) {
          const p = inputPerm.slice(), c = new Int32Array(nLanes);
          const consider = () => {
            if (p[0] > p[nLanes - 1]) return;
            const oriented = bestOrientation(p);
            ranked.push({ perm: oriented, cost: proxyCost(oriented) });
            if (ranked.length > opt.laneCandidates * 10) {
              ranked.sort((x, y) => x.cost - y.cost);
              ranked.length = opt.laneCandidates * 3;
            }
          };
          consider();
          let i = 0;
          while (i < nLanes) {
            if (c[i] < i) {
              if (i % 2 === 0) { const t = p[0]; p[0] = p[i]; p[i] = t; }
              else { const t = p[c[i]]; p[c[i]] = p[i]; p[i] = t; }
              consider(); c[i]++; i = 0;
            } else { c[i] = 0; i++; }
          }
          searchInfo.method = 'exhaustive';
        } else {
          const startLane = visitOrder.length ? nodes[visitOrder[0]].lane : 0;
          const starts = [inputPerm.slice(), barycentricLaneOrder(W, D, nLanes, startLane)];
          for (const s of starts) {
            const ins = insertionSearch(s, proxyCost);
            const opt2 = twoOptSearch(ins, proxyCost);
            const oriented = bestOrientation(opt2);
            ranked.push({ perm: oriented, cost: proxyCost(oriented) });
          }
          searchInfo.method = 'heuristic';
        }
        ranked.sort((x, y) => x.cost - y.cost);
        const seen = new Set();
        candidates = [];
        for (const r of [{ perm: inputPerm }, { perm: bestOrientation(inputPerm) }].concat(ranked)) {
          const k = r.perm.join(',');
          if (seen.has(k)) continue;
          seen.add(k);
          candidates.push(r.perm);
          if (candidates.length >= opt.laneCandidates + 2) break;
        }
      }
    }

    let best = null;
    for (const perm of candidates) {
      const r = evaluate(perm);
      if (!best || r.score < best.score - 1e-9) best = r;
    }
    if (opt.laneOrder !== 'keep' && nLanes >= 2) {
      for (let round = 0; round < 3; round++) {
        let improved = false;
        for (let i = 0; i + 1 < nLanes; i++) {
          const p = best.perm.slice();
          const t = p[i]; p[i] = p[i + 1]; p[i + 1] = t;
          for (const cand of [p, bestOrientation(p)]) {
            const r = evaluate(cand);
            if (r.score < best.score - 1e-9) { best = r; improved = true; }
          }
        }
        if (!improved) break;
      }
      searchInfo.candidatesEvaluated = evalCache.size;
    }

    const perm = best.perm;
    const order = best.order;

    // ------------------------------------ 7. coordinate assignment ----
    const x = new Float64Array(nE);
    const gapBetween = (a, b) => (el[a].real >= 0 && el[b].real >= 0) ? opt.nodeGap : opt.dummyGap;
    const groups = order.map(lay => {
      const g = range(nLanes).map(() => []);
      for (const e of lay) g[el[e].lane].push(e);
      return g;
    });

    const inner = new Float64Array(nLanes);
    for (const g of groups) {
      for (let li = 0; li < nLanes; li++) {
        const arr = g[li];
        if (!arr.length) continue;
        let w = 0;
        for (let i = 0; i < arr.length; i++) w += el[arr[i]].w + (i ? gapBetween(arr[i - 1], arr[i]) : 0);
        inner[li] = Math.max(inner[li], w);
      }
    }

    const selfLoopLane = new Set();
    edges.forEach(e => { if (e.self) selfLoopLane.add(nodes[e.u].lane); });
    const laneWidth = range(nLanes).map(li => Math.ceil(Math.max(
      opt.minLaneWidth,
      inner[li] + 2 * opt.lanePadding + (selfLoopLane.has(li) ? 30 : 0),
      textWidth(lanes[li].name) * 1.12 + 44
    )));

    const laneLeft = new Float64Array(nLanes);
    {
      let cx = 0;
      for (const li of perm) { laneLeft[li] = cx; cx += laneWidth[li]; }
    }

    for (const g of groups) {
      for (let li = 0; li < nLanes; li++) {
        const arr = g[li];
        if (!arr.length) continue;
        let w = 0;
        for (let i = 0; i < arr.length; i++) w += el[arr[i]].w + (i ? gapBetween(arr[i - 1], arr[i]) : 0);
        let cx = laneLeft[li] + (laneWidth[li] - w) / 2;
        for (let i = 0; i < arr.length; i++) {
          if (i) cx += gapBetween(arr[i - 1], arr[i]);
          x[arr[i]] = cx + el[arr[i]].w / 2;
          cx += el[arr[i]].w;
        }
      }
    }

    const placeGroup = (arr, li, mode) => {
      const n = arr.length;
      const target = new Float64Array(n), weight = new Float64Array(n), off = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const e = arr[i];
        const refs = mode === 'down' ? up[e] : mode === 'up' ? down[e] : up[e].concat(down[e]);
        let s = 0, sw = 0;
        for (const nb of refs) {
          const ww = nb.w * (el[nb.e].lane === el[e].lane ? 1 : 0.15);
          s += ww * x[nb.e]; sw += ww;
        }
        s += 0.02 * x[e]; sw += 0.02;
        target[i] = s / sw; weight[i] = sw;
        if (i) off[i] = off[i - 1] + (el[arr[i - 1]].w + el[e].w) / 2 + gapBetween(arr[i - 1], e);
      }
      const blocks = [];
      for (let i = 0; i < n; i++) {
        blocks.push({ s: weight[i] * (target[i] - off[i]), w: weight[i], from: i, to: i });
        while (blocks.length > 1) {
          const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
          if (a.s / a.w <= b.s / b.w) break;
          a.s += b.s; a.w += b.w; a.to = b.to; blocks.pop();
        }
      }
      const nx = new Float64Array(n);
      for (const b of blocks) for (let i = b.from; i <= b.to; i++) nx[i] = b.s / b.w + off[i];
      const lo = laneLeft[li] + opt.lanePadding, hi = laneLeft[li] + laneWidth[li] - opt.lanePadding;
      for (let i = 0; i < n; i++) {
        const min = i ? nx[i - 1] + off[i] - off[i - 1] : lo + el[arr[i]].w / 2;
        nx[i] = Math.max(nx[i], min, lo + el[arr[i]].w / 2);
      }
      for (let i = n - 1; i >= 0; i--) {
        const max = i < n - 1 ? nx[i + 1] - (off[i + 1] - off[i]) : hi - el[arr[i]].w / 2;
        nx[i] = Math.min(nx[i], max, hi - el[arr[i]].w / 2);
      }
      for (let i = 0; i < n; i++) x[arr[i]] = nx[i];
    };

    for (let it = 0; it < opt.coordIterations; it++) {
      const mode = it >= opt.coordIterations - 2 ? 'both' : (it % 2 === 0 ? 'down' : 'up');
      const seq = mode === 'up' ? range(groups.length).reverse() : range(groups.length);
      for (const l of seq) {
        for (let li = 0; li < nLanes; li++) {
          if (groups[l][li].length) placeGroup(groups[l][li], li, mode);
        }
      }
    }
    for (let i = 0; i < nE; i++) x[i] = Math.round(x[i] * 2) / 2;

    // ------------------------------------------------ 8. edge routing --
    const portsStart = new Array(edges.length), portsEnd = new Array(edges.length);
    const blockedRow = (e, fromX, toX) => {
      const lay = order[el[e].layer];
      const lo = Math.min(fromX, toX), hi = Math.max(fromX, toX);
      for (const o of lay) {
        if (o === e) continue;
        const half = el[o].w / 2 + 4;
        if (x[o] + half > lo && x[o] - half < hi) return true;
      }
      return false;
    };

    const assignPorts = () => {
      for (let v = 0; v < nN; v++) {
        const shape = shapeOf(nodes[v].type, opt.shapeMode);
        const w = nodes[v].w;
        const bottom = [], top = [];
        edges.forEach((e, k) => {
          if (e.self) return;
          if (e.a === v) bottom.push({ k, nx: x[chains[k][1]], rev: e.reversed });
          if (e.b === v) top.push({ k, nx: x[chains[k][chains[k].length - 2]], rev: e.reversed });
        });

        const usedDiamondTips = new Set();
        const assign = (items, side, store) => {
          items.sort((p, q) => p.nx - q.nx || p.k - q.k);
          const n = items.length;
          if (!n) return;

          if (shape === 'circle') {
            // Spread multiple edges gently across the circle's arc so stubs never collinearly overlap!
            const maxSpread = 0.52;
            const spacing = n > 1 ? Math.min(9, w * maxSpread / (n - 1)) : 0;
            items.forEach((it, i) => {
              store[it.k] = { side, ratio: 0.5 + Math.round((i - (n - 1) / 2) * spacing) / w };
            });
            return;
          }

          if (shape === 'diamond') {
            items.forEach(it => { store[it.k] = { side, ratio: 0.5 }; });
            if (n > 1) {
              let centre = 0, bestCost = Infinity;
              items.forEach((it, i) => {
                const d = Math.abs(it.nx - x[v]);
                if (d < bestCost) { bestCost = d; centre = i; }
              });
              items.forEach((it, i) => {
                if (i === centre) return;
                if (side === 'top' && chains[it.k].length === 2 && portsStart[it.k] && isHorizontalSide(portsStart[it.k].side)) {
                  return;
                }
                const sideTip = it.nx < x[v] ? 'left' : 'right';
                if (usedDiamondTips.has(sideTip)) return;
                const tipX = x[v] + (sideTip === 'left' ? -w / 2 : w / 2);
                if (Math.abs(it.nx - x[v]) > w / 2 + 6 && !blockedRow(v, tipX, it.nx)) {
                  store[it.k] = { side: sideTip, ratio: 0.5 };
                  usedDiamondTips.add(sideTip);
                }
              });
              // If >1 items still remain on this tip (`top` or `bottom`), spread them gently along the diamond's slanted border
              const rem = items.filter(it => store[it.k].side === side);
              if (rem.length > 1) {
                const spc = Math.min(14, (w * 0.56) / (rem.length - 1));
                rem.forEach((it, idx) => {
                  store[it.k] = { side, ratio: 0.5 + Math.round((idx - (rem.length - 1) / 2) * spc) / w };
                });
              }
            }
            return;
          }

          const maxSpread = shape === 'bar' ? 0.84 : 0.72;
          const spacing = n > 1 ? Math.min(shape === 'bar' ? 40 : opt.portSpacing, w * maxSpread / (n - 1)) : 0;
          items.forEach((it, i) => {
            // keep inside portPoint's clamp range, otherwise drawn and routed ports differ
            store[it.k] = { side, ratio: clamp(0.5 + Math.round((i - (n - 1) / 2) * spacing) / w, 0.08, 0.92) };
          });
        };

        assign(bottom, 'bottom', portsStart);
        assign(top, 'top', portsEnd);
      }
    };

    const portX = (v, port) => {
      const n = nodes[v];
      return portPoint({ x: x[v] - n.w / 2, y: 0, width: n.w, height: n.h, type: n.type }, port, opt.shapeMode).x;
    };

    const boundsOf = e => {
      const l = el[e].layer, li = el[e].lane, arr = groups[l][li], i = arr.indexOf(e);
      const lo = i ? x[arr[i - 1]] + (el[arr[i - 1]].w + el[e].w) / 2 + gapBetween(arr[i - 1], e)
                   : laneLeft[li] + opt.lanePadding + el[e].w / 2;
      const hi = i < arr.length - 1 ? x[arr[i + 1]] - (el[arr[i + 1]].w + el[e].w) / 2 - gapBetween(e, arr[i + 1])
                   : laneLeft[li] + laneWidth[li] - opt.lanePadding - el[e].w / 2;
      return [lo, hi];
    };

    const straightenChains = () => {
      chains.forEach((ch, k) => {
        if (!ch || ch.length < 3) return;
        const e = edges[k];
        const dummies = ch.slice(1, -1);
        const startX = isHorizontalSide(portsStart[k].side) ? null : portX(e.a, portsStart[k]);
        const endX = isHorizontalSide(portsEnd[k].side) ? null : portX(e.b, portsEnd[k]);
        const cands = new Set(dummies.map(d => x[d]));
        if (startX !== null) cands.add(startX);
        if (endX !== null) cands.add(endX);
        const bounds = dummies.map(boundsOf);
        const bendsFor = xs => {
          let b = 0;
          const seq = [startX === null ? xs[0] : startX].concat(xs, [endX === null ? xs[xs.length - 1] : endX]);
          for (let i = 0; i + 1 < seq.length; i++) if (Math.abs(seq[i] - seq[i + 1]) > 0.5) b++;
          return b;
        };
        let bestX = null, bestB = bendsFor(dummies.map(d => x[d]));
        for (const c of cands) {
          if (!bounds.every(([lo, hi]) => c >= lo - 0.01 && c <= hi + 0.01)) continue;
          const b = bendsFor(dummies.map(() => c));
          if (b < bestB) { bestB = b; bestX = c; }
        }
        if (bestX !== null) dummies.forEach(d => { x[d] = bestX; });
      });
    };

    const straighten = () => {
      const incident = range(nE).map(() => []);
      chains.forEach((ch, k) => {
        if (!ch) return;
        const e = edges[k];
        const offAt = i => {
          if (i === 0) return isHorizontalSide(portsStart[k].side) ? null : portX(e.a, portsStart[k]) - x[e.a];
          if (i === ch.length - 1) return isHorizontalSide(portsEnd[k].side) ? null : portX(e.b, portsEnd[k]) - x[e.b];
          return 0;
        };
        for (let i = 0; i + 1 < ch.length; i++) {
          const oa = offAt(i), ob = offAt(i + 1);
          if (oa === null || ob === null) continue;
          const w = el[ch[i]].lane === el[ch[i + 1]].lane ? 1 : 0.5;
          incident[ch[i]].push({ o: ch[i + 1], my: oa, other: ob, w });
          incident[ch[i + 1]].push({ o: ch[i], my: ob, other: oa, w });
        }
      });
      for (let pass = 0; pass < 4; pass++) {
        let moved = false;
        for (const g of groups) {
          for (let li = 0; li < nLanes; li++) {
            const arr = g[li];
            for (let i = 0; i < arr.length; i++) {
              const e = arr[i];
              if (!incident[e].length) continue;
              const [lo, hi] = boundsOf(e);
              const score = d => {
                let s = 0;
                for (const it of incident[e]) if (Math.abs(x[e] + d + it.my - x[it.o] - it.other) < 0.5) s += it.w;
                return s;
              };
              let bestD = 0, bestS = score(0);
              for (const it of incident[e]) {
                const d = x[it.o] + it.other - x[e] - it.my;
                if (Math.abs(d) < 0.5 || x[e] + d < lo - 0.01 || x[e] + d > hi + 0.01) continue;
                const sc = score(d);
                if (sc > bestS + 1e-9 || (Math.abs(sc - bestS) < 1e-9 && bestS > 0 && Math.abs(d) < Math.abs(bestD))) {
                  bestS = sc; bestD = d;
                }
              }
              if (bestD !== 0) { x[e] += bestD; moved = true; }
            }
          }
        }
        if (!moved) break;
      }
    };

    assignPorts();
    straightenChains();
    straighten();
    assignPorts();
    straightenChains();
    // Snap every column to an integer: node boxes, ports (integer offsets) and
    // channel columns then agree exactly, so "straight" edges are truly vertical
    // instead of drifting 0.5 px (visible as hairline diagonals).
    for (let i = 0; i < x.length; i++) x[i] = Math.round(x[i]);

    // Build per-channel horizontal segments and assign non-crossing tracks
    const channelSegs = range(Math.max(nLayers - 1, 0)).map(() => []);
    const cols = new Array(edges.length);
    edges.forEach((e, k) => {
      if (e.self) return;
      const ch = chains[k];
      const c = ch.map(id => x[id]);
      c[0] = isHorizontalSide(portsStart[k].side) ? c[1] : portX(e.a, portsStart[k]);
      if (isHorizontalSide(portsEnd[k].side)) {
        const prevCol = c[c.length - 2];
        const tipX = portX(e.b, portsEnd[k]);
        if (!blockedRow(e.b, tipX, prevCol)) c[c.length - 1] = prevCol;
        else {
          portsEnd[k] = { side: 'top', ratio: 0.5 };
          c[c.length - 1] = portX(e.b, portsEnd[k]);
        }
      } else {
        c[c.length - 1] = portX(e.b, portsEnd[k]);
      }
      cols[k] = c;
      for (let i = 0; i + 1 < ch.length; i++) {
        if (Math.abs(c[i] - c[i + 1]) > 0.01) {
          channelSegs[el[ch[i]].layer].push({
            k, i, from: c[i], to: c[i + 1],
            lo: Math.min(c[i], c[i + 1]), hi: Math.max(c[i], c[i + 1]),
          });
        }
      }
    });
    const trackCount = channelSegs.map(segs => assignTracks(segs));

    // Compute Y positions
    const rowH = range(nLayers).map(() => 0);
    for (let v = 0; v < nN; v++) rowH[layer[v]] = Math.max(rowH[layer[v]], nodes[v].h);
    const channelH = range(Math.max(nLayers - 1, 0)).map(l =>
      Math.max(opt.layerGap, (trackCount[l] + 1) * opt.trackSpacing)
    );
    const rowTop = new Float64Array(nLayers), channelTop = new Float64Array(Math.max(nLayers - 1, 0));
    let cy = opt.laneHeaderHeight + opt.topMargin;
    for (let l = 0; l < nLayers; l++) {
      rowTop[l] = cy; cy += rowH[l];
      if (l < nLayers - 1) { channelTop[l] = cy; cy += channelH[l]; }
    }
    const totalHeight = Math.ceil(Math.max(cy + opt.bottomMargin, opt.laneHeaderHeight + 200));

    const boxes = range(nN).map(v => ({
      x: Math.round((x[v] - nodes[v].w / 2) * 2) / 2,
      y: Math.round((rowTop[layer[v]] + (rowH[layer[v]] - nodes[v].h) / 2) * 2) / 2,
      width: nodes[v].w,
      height: nodes[v].h,
      type: nodes[v].type,
    }));
    const trackY = (l, t) => channelTop[l] + (t + 1) * channelH[l] / (trackCount[l] + 1);

    const outEdges = edges.map((e, k) => {
      const base = Object.assign({}, e.src);
      if (e.self) {
        const b = boxes[e.u];
        const rx = b.x + b.width + 18;
        return Object.assign(base, {
          sourcePort: { side: 'right', ratio: 0.3 },
          targetPort: { side: 'right', ratio: 0.7 },
          waypoints: [{ x: rx, y: b.y + 0.3 * b.height }, { x: rx, y: b.y + 0.7 * b.height }],
          isBackEdge: true,
          manual: false,
        });
      }
      const ch = chains[k], c = cols[k];
      const S = portPoint(boxes[e.a], portsStart[k], opt.shapeMode);
      const T = portPoint(boxes[e.b], portsEnd[k], opt.shapeMode);
      const pts = [S];
      if (isHorizontalSide(portsStart[k].side)) pts.push({ x: c[1], y: S.y });
      for (let i = 0; i + 1 < ch.length; i++) {
        if (Math.abs(c[i] - c[i + 1]) <= 0.01) continue;
        const l = el[ch[i]].layer;
        const seg = channelSegs[l].find(s => s.k === k && s.i === i);
        const y = Math.round(trackY(l, seg.track) * 2) / 2;
        pts.push({ x: c[i], y }, { x: c[i + 1], y });
      }
      if (isHorizontalSide(portsEnd[k].side)) pts.push({ x: c[c.length - 1], y: T.y });
      pts.push(T);

      let full = simplifyPoints(pts);
      let sp = portsStart[k], tp = portsEnd[k];
      if (e.reversed) {
        full = full.reverse();
        const tmp = sp; sp = tp; tp = tmp;
      }
      return Object.assign(base, {
        sourcePort: sp,
        targetPort: tp,
        waypoints: full.slice(1, -1),
        isBackEdge: Boolean(e.reversed),
        manual: false,
      });
    });

    const outLanes = perm.map((li, ord) => Object.assign({}, lanes[li], {
      order: ord, x: laneLeft[li], width: laneWidth[li], height: totalHeight,
    }));
    const outNodes = nodes.map((n, v) => Object.assign({}, n.src, {
      type: n.type, lane: lanes[n.lane].id,
      x: boxes[v].x, y: boxes[v].y,
      width: n.w, height: n.h,
    }));

    // ---------------------------------- 9. crossing-aware rerouting ----
    let crossingsRemovedByRouting = 0;
    if (opt.routeRefinePasses > 0 && opt.crossingReduction) {
      const refineEdges = outEdges.map(e => Object.assign({}, e));
      crossingsRemovedByRouting = refineCrossings(outNodes, refineEdges, {
        shapeMode: opt.shapeMode, passes: opt.routeRefinePasses, timeBudgetMs: opt.routeRefineBudgetMs,
      });
      refineEdges.forEach((e, k) => { outEdges[k].waypoints = e.waypoints; });
    }

    return {
      lanes: outLanes,
      nodes: outNodes,
      edges: outEdges,
      layout: {
        algorithm: 'hybrid-swimlane-sugiyama',
        layers: nLayers,
        reversedEdges: reversed.size,
        dummyNodes: nE - nN,
        laneOrderInput: lanes.map(l => l.id),
        laneOrder: perm.map(li => lanes[li].id),
        laneSearch: searchInfo.method,
        candidatesEvaluated: searchInfo.candidatesEvaluated,
        layeredCrossings: best.crossings,
        crossingsRemovedByRouting,
        mode,
        laneSpan: Math.round(best.span * 10) / 10,
        timeMs: Math.round((now() - t0) * 10) / 10,
      },
    };
  }

  function rankOf(perm) {
    const r = new Int32Array(perm.length);
    perm.forEach((li, i) => { r[li] = i; });
    return r;
  }

  function barycentricLaneOrder(W, D, n, startLane) {
    const placed = [startLane], used = new Set(placed);
    while (placed.length < n) {
      let bestL = -1, bestS = -Infinity;
      for (let l = 0; l < n; l++) {
        if (used.has(l)) continue;
        let s = 0;
        placed.forEach((p, i) => {
          s += W[l][p] * (1 + i / n) + D[p][l] * 0.2;
        });
        if (s > bestS) { bestS = s; bestL = l; }
      }
      placed.push(bestL);
      used.add(bestL);
    }
    return placed;
  }

  function insertionSearch(perm, cost) {
    let cur = perm.slice(), curC = cost(cur), improved = true, guard = 0;
    while (improved && guard++ < 40) {
      improved = false;
      for (let i = 0; i < cur.length; i++) {
        for (let j = 0; j < cur.length; j++) {
          if (i === j) continue;
          const p = cur.slice();
          const [m] = p.splice(i, 1);
          p.splice(j, 0, m);
          const c = cost(p);
          if (c < curC - 1e-9) { cur = p; curC = c; improved = true; }
        }
      }
    }
    return cur;
  }

  function twoOptSearch(perm, cost) {
    let cur = perm.slice(), curC = cost(cur), improved = true, guard = 0;
    while (improved && guard++ < 30) {
      improved = false;
      for (let i = 0; i < cur.length; i++) {
        for (let j = i + 2; j < cur.length; j++) {
          const p = cur.slice();
          let a = i, b = j;
          while (a < b) { const t = p[a]; p[a] = p[b]; p[b] = t; a++; b--; }
          const c = cost(p);
          if (c < curC - 1e-9) { cur = p; curC = c; improved = true; }
        }
      }
    }
    return cur;
  }

  function assignTracks(segs) {
    const n = segs.length;
    if (!n) return 0;
    const margin = 6;
    const overlap = (a, b) => a.lo < b.hi + margin && b.lo < a.hi + margin;
    const inside = (v, s) => v > s.lo - 0.5 && v < s.hi + 0.5;
    const costAbove = (a, b) => (inside(b.from, a) ? 1 : 0) + (inside(a.to, b) ? 1 : 0);
    const above = range(n).map(() => []);
    const indeg = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (!overlap(segs[i], segs[j])) continue;
        const ci = costAbove(segs[i], segs[j]), cj = costAbove(segs[j], segs[i]);
        let first = i, second = j;
        if (cj < ci || (cj === ci && segs[j].lo < segs[i].lo)) { first = j; second = i; }
        above[second].push(first);
        indeg[second]++;
      }
    }
    const below = range(n).map(() => []);
    for (let j = 0; j < n; j++) for (const i of above[j]) below[i].push(j);
    const done = new Uint8Array(n), orderList = [];
    const deg = Int32Array.from(indeg);
    while (orderList.length < n) {
      let pick = -1;
      for (let i = 0; i < n; i++) {
        if (!done[i] && (pick < 0 || deg[i] < deg[pick] || (deg[i] === deg[pick] && segs[i].lo < segs[pick].lo))) pick = i;
      }
      done[pick] = 1;
      orderList.push(pick);
      for (const j of below[pick]) deg[j]--;
    }
    const placedTrack = new Int32Array(n).fill(-1);
    let maxT = 0;
    for (const i of orderList) {
      let t = 0;
      for (const a of above[i]) if (placedTrack[a] >= 0) t = Math.max(t, placedTrack[a] + 1);
      const busy = new Set();
      for (let j = 0; j < n; j++) if (placedTrack[j] >= 0 && overlap(segs[i], segs[j])) busy.add(placedTrack[j]);
      while (busy.has(t)) t++;
      placedTrack[i] = t;
      segs[i].track = t;
      maxT = Math.max(maxT, t + 1);
    }
    return maxT;
  }

  // ===================================================================== //
  //                    obstacle-avoiding orthogonal router                 //
  // ===================================================================== //
  function choosePorts(s, t, prefS, prefT) {
    const scx = s.x + s.width / 2, tcx = t.x + t.width / 2;
    let a, b;
    if (t.y >= s.y + s.height + 16) { a = 'bottom'; b = 'top'; }
    else if (t.y + t.height <= s.y - 16) {
      const side = tcx < scx - 1 ? 'left' : 'right';
      a = side; b = side;
    } else if (t.x >= s.x + s.width) { a = 'right'; b = 'left'; }
    else if (t.x + t.width <= s.x) { a = 'left'; b = 'right'; }
    else { a = 'bottom'; b = 'top'; }
    const sp = { side: a, ratio: prefS && prefS.side === a && Number.isFinite(prefS.ratio) ? prefS.ratio : 0.5 };
    const tp = { side: b, ratio: prefT && prefT.side === b && Number.isFinite(prefT.ratio) ? prefT.ratio : 0.5 };
    return [sp, tp];
  }

  function collinearOverlapLength(a1, a2, b1, b2) {
    const aVert = Math.abs(a1.x - a2.x) < 0.5 && Math.abs(a1.y - a2.y) >= 0.5;
    const bVert = Math.abs(b1.x - b2.x) < 0.5 && Math.abs(b1.y - b2.y) >= 0.5;
    if (aVert && bVert && Math.abs(a1.x - b1.x) < 1.2) {
      const lo = Math.max(Math.min(a1.y, a2.y), Math.min(b1.y, b2.y));
      const hi = Math.min(Math.max(a1.y, a2.y), Math.max(b1.y, b2.y));
      return Math.max(0, hi - lo);
    }
    const aHoriz = Math.abs(a1.y - a2.y) < 0.5 && Math.abs(a1.x - a2.x) >= 0.5;
    const bHoriz = Math.abs(b1.y - b2.y) < 0.5 && Math.abs(b1.x - b2.x) >= 0.5;
    if (aHoriz && bHoriz && Math.abs(a1.y - b1.y) < 1.2) {
      const lo = Math.max(Math.min(a1.x, a2.x), Math.min(b1.x, b2.x));
      const hi = Math.min(Math.max(a1.x, a2.x), Math.max(b1.x, b2.x));
      return Math.max(0, hi - lo);
    }
    return 0;
  }

  function routeEdge(s, t, obstacles, opts) {
    opts = opts || {};
    const margin = opts.margin || 14;
    const bendPenalty = opts.bendPenalty == null ? 24 : opts.bendPenalty;
    const shapeMode = opts.shapeMode || 'uml';
    const stepCost = opts.stepCost || null;

    if (s === t || opts.selfLoop) {
      const rx = s.x + s.width + 18;
      return {
        sourcePort: { side: 'right', ratio: 0.3 },
        targetPort: { side: 'right', ratio: 0.7 },
        waypoints: [{ x: rx, y: s.y + 0.3 * s.height }, { x: rx, y: s.y + 0.7 * s.height }],
      };
    }

    const [sp, tp] = opts.ports || choosePorts(s, t, opts.sourcePort, opts.targetPort);
    const S = portPoint(s, sp, shapeMode), T = portPoint(t, tp, shapeMode);
    const ns = NORMALS[sp.side], nt = NORMALS[tp.side];
    const S1 = { x: S.x + ns.x * margin, y: S.y + ns.y * margin };
    const T1 = { x: T.x + nt.x * margin, y: T.y + nt.y * margin };

    const minX0 = Math.min(S1.x, T1.x, s.x, t.x), maxX0 = Math.max(S1.x, T1.x, s.x + s.width, t.x + t.width);
    const minY0 = Math.min(S1.y, T1.y, s.y, t.y), maxY0 = Math.max(S1.y, T1.y, s.y + s.height, t.y + t.height);
    const ext = opts.extent || 160;
    const bx0 = minX0 - ext, bx1 = maxX0 + ext, by0 = minY0 - ext, by1 = maxY0 + ext;
    const obs = (obstacles || []).filter(o => o.x < bx1 && o.x + o.width > bx0 && o.y < by1 && o.y + o.height > by0);
    if (obs.indexOf(s) < 0) obs.push(s);
    if (obs.indexOf(t) < 0) obs.push(t);

    const xsSet = new Set([S1.x, T1.x, bx0, bx1]), ysSet = new Set([S1.y, T1.y, by0, by1]);
    if (opts.extraXs) for (const v of opts.extraXs) if (v > bx0 && v < bx1) xsSet.add(v);
    if (opts.extraYs) for (const v of opts.extraYs) if (v > by0 && v < by1) ysSet.add(v);
    for (const o of obs) {
      xsSet.add(o.x - margin); xsSet.add(o.x + o.width + margin);
      ysSet.add(o.y - margin); ysSet.add(o.y + o.height + margin);
    }
    const withMid = set => {
      const a = Array.from(set).filter(v => Number.isFinite(v)).sort((p, q) => p - q);
      const out = [];
      for (let i = 0; i < a.length; i++) {
        if (i && a[i] - a[i - 1] < 0.5) continue;
        if (i && a[i] - a[i - 1] > 2 * margin) out.push((a[i] + a[i - 1]) / 2);
        out.push(a[i]);
      }
      return out.sort((p, q) => p - q);
    };
    const xs = withMid(xsSet), ys = withMid(ysSet);
    const NX = xs.length, NY = ys.length;
    const inflate = margin - 1;
    const blocked = (px, py) => {
      for (const o of obs) {
        if (px > o.x - inflate && px < o.x + o.width + inflate && py > o.y - inflate && py < o.y + o.height + inflate) return true;
      }
      return false;
    };
    const ix = v => xs.findIndex(q => Math.abs(q - v) < 0.5);
    const si = ix(S1.x), sj = ys.findIndex(q => Math.abs(q - S1.y) < 0.5);
    const ti = ix(T1.x), tj = ys.findIndex(q => Math.abs(q - T1.y) < 0.5);
    const cellBlocked = new Uint8Array(NX * NY);
    for (let i = 0; i < NX; i++) for (let j = 0; j < NY; j++) cellBlocked[j * NX + i] = blocked(xs[i], ys[j]) ? 1 : 0;
    cellBlocked[sj * NX + si] = 0;
    cellBlocked[tj * NX + ti] = 0;

    const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
    const dirOf = side => ({ right: 0, bottom: 1, left: 2, top: 3 })[side];
    const startDir = dirOf(sp.side);
    const endDir = (dirOf(tp.side) + 2) % 4;
    const N = NX * NY * 4;
    const g = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const closed = new Uint8Array(N);
    const heap = new MinHeap();
    const h = (i, j) => Math.abs(xs[i] - xs[ti]) + Math.abs(ys[j] - ys[tj]);
    const sIdx = (sj * NX + si) * 4 + startDir;
    g[sIdx] = 0;
    heap.push(h(si, sj), sIdx);
    let goal = -1;

    while (heap.size()) {
      const cur = heap.pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      const d = cur & 3, cell = cur >> 2, i = cell % NX, j = (cell - i) / NX;
      if (i === ti && j === tj) {
        const extra = d === endDir ? 0 : bendPenalty * (d === (endDir + 2) % 4 ? 2 : 1);
        if (extra === 0) { goal = cur; break; }
        const fIdx = cell * 4 + endDir;
        if (g[cur] + extra < g[fIdx]) {
          g[fIdx] = g[cur] + extra; prev[fIdx] = cur;
          heap.push(g[fIdx], fIdx);
        }
        continue;
      }
      for (let nd = 0; nd < 4; nd++) {
        if (nd === (d + 2) % 4) continue;
        const ni = i + DX[nd], nj = j + DY[nd];
        if (ni < 0 || nj < 0 || ni >= NX || nj >= NY) continue;
        if (cellBlocked[nj * NX + ni]) continue;
        if (blocked((xs[i] + xs[ni]) / 2, (ys[j] + ys[nj]) / 2)) continue;
        let step = Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j]) + (nd === d ? 0 : bendPenalty);
        if (stepCost) {
          const extra = stepCost(xs[i], ys[j], xs[ni], ys[nj]);
          if (extra === Infinity) continue;
          step += extra;
        }
        const nIdx = (nj * NX + ni) * 4 + nd;
        if (g[cur] + step < g[nIdx]) {
          g[nIdx] = g[cur] + step;
          prev[nIdx] = cur;
          heap.push(g[nIdx] + h(ni, nj), nIdx);
        }
      }
    }

    let pts;
    if (goal >= 0) {
      const cells = [];
      for (let c = goal; c >= 0; c = prev[c]) cells.push(c >> 2);
      cells.reverse();
      pts = [S].concat(cells.map(c => ({ x: xs[c % NX], y: ys[(c - (c % NX)) / NX] })), [T]);
    } else {
      pts = [S, S1, isHorizontalSide(sp.side) ? { x: S1.x, y: T1.y } : { x: T1.x, y: S1.y }, T1, T];
    }
    const full = simplifyPoints(orthogonalize(pts, sp.side, tp.side));
    return { sourcePort: sp, targetPort: tp, waypoints: full.slice(1, -1), found: goal >= 0 };
  }

  // ===================================================================== //
  //       crossing-aware rerouting (post-routing refinement pass)          //
  // ===================================================================== //
  // Idea adopted from candidate B ("score the routed geometry, reroute edges
  // that still cross"), but with one hard rule B lacks: a rerouted edge may
  // never run collinearly on top of (or within `gap` px of) another edge, so
  // crossings are not merely hidden inside ambiguous shared runs.
  function buildSegmentIndex(polys) {
    const hs = [], vs = [];
    polys.forEach((pts, id) => {
      if (!pts) return;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1];
        if (Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) >= 0.5) hs.push({ id, c: a.y, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x) });
        else if (Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) >= 0.5) vs.push({ id, c: a.x, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y) });
      }
    });
    hs.sort((p, q) => p.c - q.c);
    vs.sort((p, q) => p.c - q.c);
    return { hs, vs };
  }

  function lowerBound(arr, v) {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].c < v) lo = m + 1; else hi = m; }
    return lo;
  }

  // Cost of one orthogonal step against the other edges' segments.
  function makeStepCost(index, selfId, crossPenalty, gap) {
    const { hs, vs } = index;
    return (ax, ay, bx, by) => {
      const horiz = Math.abs(ay - by) < 0.5;
      const c = horiz ? ay : ax;
      const lo = horiz ? Math.min(ax, bx) : Math.min(ay, by);
      const hi = horiz ? Math.max(ax, bx) : Math.max(ay, by);
      const par = horiz ? hs : vs, perp = horiz ? vs : hs;
      // parallel & too close with overlap -> forbidden (shared run / ambiguity)
      for (let k = lowerBound(par, c - gap); k < par.length && par[k].c <= c + gap; k++) {
        const s = par[k];
        if (s.id === selfId) continue;
        if (Math.min(hi, s.hi) - Math.max(lo, s.lo) > 0.5) return Infinity;
      }
      // perpendicular proper crossings
      let n = 0;
      for (let k = lowerBound(perp, lo + 0.5); k < perp.length && perp[k].c < hi - 0.5; k++) {
        const s = perp[k];
        if (s.id === selfId) continue;
        if (s.lo < c - 0.5 && s.hi > c + 0.5) n++;
      }
      return n * crossPenalty;
    };
  }

  // crossings of one polyline with the indexed others + collinear shared length
  function polyCrossings(pts, index, selfId) {
    const cross = makeStepCost(index, selfId, 1, -1);
    let n = 0, shared = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      n += cross(a.x, a.y, b.x, b.y);
      const horiz = Math.abs(a.y - b.y) < 0.5;
      const c = horiz ? a.y : a.x;
      const lo = horiz ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
      const hi = horiz ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
      const par = horiz ? index.hs : index.vs;
      for (let k = lowerBound(par, c - 1.2); k < par.length && par[k].c <= c + 1.2; k++) {
        if (par[k].id === selfId) continue;
        shared += Math.max(0, Math.min(hi, par[k].hi) - Math.max(lo, par[k].lo));
      }
    }
    return { crossings: n, shared };
  }

  function polyLength(pts) {
    let l = 0;
    for (let i = 0; i + 1 < pts.length; i++) l += Math.abs(pts[i].x - pts[i + 1].x) + Math.abs(pts[i].y - pts[i + 1].y);
    return l;
  }

  /**
   * Reroute edges that still have crossings after layered routing.
   * nodes: [{id,x,y,width,height,type}], edges: [{from,to,sourcePort,targetPort,waypoints}]
   * Mutates edges' waypoints in place; returns number of crossings removed.
   */
  function refineCrossings(nodes, edges, opts) {
    opts = opts || {};
    const shapeMode = opts.shapeMode || 'uml';
    const passes = opts.passes == null ? 2 : opts.passes;
    const crossPenalty = opts.crossPenalty || 160;
    const gap = opts.gap || 6;
    const bendPenalty = 24;
    const deadline = opts.timeBudgetMs ? now() + opts.timeBudgetMs : Infinity;
    if (!passes || edges.length < 2) return 0;
    const byId = new Map(nodes.map(n => [n.id, n]));
    const obstacles = nodes.map(n => ({ x: n.x, y: n.y, width: n.width, height: n.height, type: n.type, id: n.id }));
    const obsById = new Map(obstacles.map(o => [o.id, o]));
    const polys = edges.map(e => {
      const s = byId.get(e.from), t = byId.get(e.to);
      return s && t ? edgePolyline(e, s, t, shapeMode) : null;
    });
    let index = buildSegmentIndex(polys);
    let removed = 0;
    for (let pass = 0; pass < passes; pass++) {
      const cand = [];
      polys.forEach((pts, k) => {
        if (!pts || edges[k].from === edges[k].to || edges[k].manual) return;
        const pm = polyCrossings(pts, index, k);
        if (pm.crossings > 0 || pm.shared > 1) cand.push({ k, c: pm.crossings + (pm.shared > 1 ? 100 : 0) });
      });
      if (!cand.length) break;
      cand.sort((p, q) => q.c - p.c || p.k - q.k);
      let improved = false;
      for (const { k } of cand) {
        if (now() > deadline) return removed;
        const e = edges[k];
        const oldPts = polys[k];
        const oldM = polyCrossings(oldPts, index, k), oldC = oldM.crossings;
        if (!oldC && oldM.shared <= 1) continue;
        const s = obsById.get(e.from), t = obsById.get(e.to);
        const extraXs = [], extraYs = [];
        for (const h of index.hs) if (h.id !== k) { extraYs.push(h.c - 2 * gap, h.c + 2 * gap); }
        for (const v of index.vs) if (v.id !== k) { extraXs.push(v.c - 2 * gap, v.c + 2 * gap); }
        const r = routeEdge(s, t, obstacles, {
          shapeMode, ports: [e.sourcePort, e.targetPort], margin: 14, bendPenalty,
          extent: opts.extent || 220, extraXs, extraYs,
          stepCost: makeStepCost(index, k, crossPenalty, gap),
        });
        if (!r.found) continue;
        const cand2 = Object.assign({}, e, { waypoints: r.waypoints });
        const newPts = edgePolyline(cand2, s, t, shapeMode);
        const newM = polyCrossings(newPts, index, k), newC = newM.crossings;
        const fewerCrossings = newC < oldC && newM.shared <= oldM.shared + 0.5;
        const lessShared = newM.shared < oldM.shared - 1 && newC <= oldC;
        if (!fewerCrossings && !lessShared) continue;
        // never pierce a node (own endpoints included)
        let pierce = false;
        for (let i = 0; i + 1 < newPts.length && !pierce; i++) {
          for (const o of obstacles) {
            if (o === s && i === 0) continue;
            if (o === t && i === newPts.length - 2) continue;
            if (segmentHitsBox(newPts[i], newPts[i + 1], o)) { pierce = true; break; }
          }
        }
        if (pierce) continue;
        const score = (pts, m) => m.crossings * crossPenalty + 8 * m.shared + polyLength(pts) + bendPenalty * Math.max(0, pts.length - 2);
        if (score(newPts, newM) >= score(oldPts, oldM)) continue;
        e.waypoints = r.waypoints;
        polys[k] = newPts;
        index = buildSegmentIndex(polys);
        removed += Math.max(0, oldC - newC);
        improved = true;
      }
      if (!improved) break;
    }
    return removed;
  }

  function MinHeap() {
    const keys = [], vals = [];
    this.size = () => vals.length;
    this.push = (k, v) => {
      keys.push(k); vals.push(v);
      let i = vals.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (keys[p] <= keys[i]) break;
        [keys[p], keys[i]] = [keys[i], keys[p]];
        [vals[p], vals[i]] = [vals[i], vals[p]];
        i = p;
      }
    };
    this.pop = () => {
      const top = vals[0];
      const lk = keys.pop(), lv = vals.pop();
      if (vals.length) {
        keys[0] = lk; vals[0] = lv;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < vals.length && keys[l] < keys[m]) m = l;
          if (r < vals.length && keys[r] < keys[m]) m = r;
          if (m === i) break;
          [keys[m], keys[i]] = [keys[i], keys[m]];
          [vals[m], vals[i]] = [vals[i], vals[m]];
          i = m;
        }
      }
      return top;
    };
  }

  // ===================================================================== //
  //                            quality metrics                             //
  // ===================================================================== //
  function segmentsCross(p1, p2, p3, p4) {
    const d = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
    return ((d1 > 0.01 && d2 < -0.01) || (d1 < -0.01 && d2 > 0.01)) &&
           ((d3 > 0.01 && d4 < -0.01) || (d3 < -0.01 && d4 > 0.01));
  }

  function segmentHitsBox(a, b, box) {
    const x0 = box.x + 1, x1 = box.x + box.width - 1, y0 = box.y + 1, y1 = box.y + box.height - 1;
    if (x1 <= x0 || y1 <= y0) return false;
    if (Math.max(a.x, b.x) <= x0 || Math.min(a.x, b.x) >= x1 || Math.max(a.y, b.y) <= y0 || Math.min(a.y, b.y) >= y1) return false;
    if (Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5) return true;
    let t0 = 0, t1 = 1;
    const dx = b.x - a.x, dy = b.y - a.y;
    const clip = (p, q) => {
      if (p === 0) return q > 0;
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
      return true;
    };
    return clip(-dx, a.x - x0) && clip(dx, x1 - a.x) && clip(-dy, a.y - y0) && clip(dy, y1 - a.y) && t0 < t1;
  }

  function samePt(a, b) {
    return Math.abs(a.x - b.x) < 1.0 && Math.abs(a.y - b.y) < 1.0;
  }

  function computeMetrics(doc, shapeMode) {
    const nodeMap = new Map((doc.nodes || []).map(n => [n.id, n]));
    const lanes = (doc.lanes || []).slice().sort((a, b) => a.order - b.order);
    const laneRank = new Map(lanes.map((l, i) => [l.id, i]));
    let lx = 0;
    const laneBox = new Map();
    lanes.forEach(l => { laneBox.set(l.id, { x0: lx, x1: lx + l.width }); lx += l.width; });

    const polys = [];
    for (const e of (doc.edges || [])) {
      const s = nodeMap.get(e.from), t = nodeMap.get(e.to);
      if (!s || !t) continue;
      polys.push({ e, pts: edgePolyline(e, s, t, shapeMode) });
    }

    let crossings = 0, collinearOverlaps = 0, length = 0, bends = 0, upward = 0, laneSpan = 0, edgeNode = 0;
    for (const p of polys) {
      for (let i = 0; i + 1 < p.pts.length; i++) {
        length += Math.hypot(p.pts[i + 1].x - p.pts[i].x, p.pts[i + 1].y - p.pts[i].y);
      }
      bends += Math.max(0, p.pts.length - 2);
      const s = nodeMap.get(p.e.from), t = nodeMap.get(p.e.to);
      if (p.e.from !== p.e.to && t.y + t.height / 2 < s.y + s.height / 2 - 1) upward++;
      laneSpan += Math.abs((laneRank.get(s.lane) || 0) - (laneRank.get(t.lane) || 0));
      for (const n of doc.nodes) {
        if (n.id === p.e.from || n.id === p.e.to) continue;
        for (let i = 0; i + 1 < p.pts.length; i++) {
          if (segmentHitsBox(p.pts[i], p.pts[i + 1], n)) { edgeNode++; break; }
        }
      }
    }

    for (let a = 0; a < polys.length; a++) {
      for (let b = a + 1; b < polys.length; b++) {
        const A = polys[a].pts, B = polys[b].pts;
        const eA = polys[a].e, eB = polys[b].e;
        for (let i = 0; i + 1 < A.length; i++) {
          for (let j = 0; j + 1 < B.length; j++) {
            if (segmentsCross(A[i], A[i + 1], B[j], B[j + 1])) {
              crossings++;
            } else if (collinearOverlapLength(A[i], A[i + 1], B[j], B[j + 1]) > 1.5) {
              // Allow intentional tree trunk sharing ONLY when two edges fan out of the exact same
              // source port (`i === 0 && j === 0 && eA.from === eB.from && samePt(A[0], B[0])`)
              // or fan into the exact same target port (`i === A.length-2 && j === B.length-2 && eA.to === eB.to`).
              // Opposite-direction head-on port collisions (e.g. inflow vs outflow) ARE flagged!
              const sharedOutTrunk = (i === 0 && j === 0 && eA.from === eB.from && samePt(A[0], B[0]));
              const sharedInTrunk = (i === A.length - 2 && j === B.length - 2 && eA.to === eB.to && samePt(A[A.length - 1], B[B.length - 1]));
              if (!sharedOutTrunk && !sharedInTrunk) collinearOverlaps++;
            }
          }
        }
      }
    }

    let overlaps = 0, outsideLane = 0;
    for (let i = 0; i < doc.nodes.length; i++) {
      const a = doc.nodes[i];
      const lb = laneBox.get(a.lane);
      if (!lb || a.x < lb.x0 - 0.5 || a.x + a.width > lb.x1 + 0.5) outsideLane++;
      for (let j = i + 1; j < doc.nodes.length; j++) {
        const b = doc.nodes[j];
        if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) overlaps++;
      }
    }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of doc.nodes) {
      minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width); maxY = Math.max(maxY, n.y + n.height);
    }

    return {
      nodes: doc.nodes.length,
      edges: doc.edges.length,
      lanes: doc.lanes.length,
      crossings,
      collinearOverlaps,
      edgeNodeIntersections: edgeNode,
      nodeOverlaps: overlaps,
      nodesOutsideLane: outsideLane,
      totalEdgeLength: Math.round(length),
      bends,
      upwardEdges: upward,
      backEdges: (doc.edges || []).filter(e => e.isBackEdge).length,
      laneSpan,
      area: doc.nodes.length ? Math.round((maxX - minX) * (maxY - minY)) : 0,
    };
  }

  return {
    DEFAULTS, MODES, layout, routeEdge, choosePorts, computeMetrics,
    portPoint, edgePolyline, orthogonalize, simplifyPoints, segmentHitsBox,
    nodeSize, normType, shapeOf, wrapLabel, textWidth, LINE_HEIGHT, FONT_SIZE,
    refineCrossings, buildSegmentIndex, makeStepCost,
    _assignTracks: assignTracks,
  };
}));
