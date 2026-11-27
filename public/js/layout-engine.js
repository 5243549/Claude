/*
 * Swimlane-aware Sugiyama layout engine for UML Activity Diagrams.
 *
 * Pipeline (see docs/algorithm.md for the full explanation):
 *   1. Graph analysis       - adjacency, sources, self loops
 *   2. Cycle removal        - DFS from the start node, back edges are reversed
 *   3. Layer assignment     - longest path + iterative edge-length balancing
 *   4. Long edge splitting  - dummy nodes for edges spanning > 1 layer
 *   5. Lane ordering        - candidate orders (exhaustive linear-arrangement
 *                             search) evaluated with FULL crossing reduction,
 *                             followed by hill climbing on adjacent swaps
 *   6. Crossing reduction   - lane-constrained barycenter sweeps + transpose
 *   7. Coordinate assignment- per-lane weighted isotonic regression (PAV)
 *   8. Edge routing         - port distribution, orthogonal channel routing,
 *                             track assignment that avoids extra crossings
 *
 * Works in the browser (window.ActivityLayout) and in Node (require()).
 * No dependencies.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ActivityLayout = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULTS = {
    laneHeaderHeight: 44,
    topMargin: 28,
    bottomMargin: 40,
    lanePadding: 26,
    minLaneWidth: 200,
    nodeGap: 40,          // horizontal gap between two real nodes
    dummyWidth: 12,       // horizontal slot reserved for a long edge
    dummyGap: 14,         // gap next to a long-edge slot
    layerGap: 48,         // minimum vertical gap between two rows
    trackSpacing: 12,     // distance between parallel horizontal edge tracks
    laneOrder: 'optimize',// 'optimize' | 'keep'
    crossingReduction: true,
    maxSweeps: 28,
    exhaustiveLaneLimit: 8,
    laneCandidates: 6,
    laneSpanWeight: 0.5,  // weight of "edge crosses k lanes" vs. one crossing
    coordIterations: 14,
    portSpacing: 18,
  };

  // ------------------------------------------------------------------ text --
  const FONT_SIZE = 13;
  const LINE_HEIGHT = 17;
  const CJK = /[⺀-鿿가-힯豈-﫿＀-￯]/;
  const TOKEN = /[⺀-鿿가-힯豈-﫿＀-￯]|[^\s⺀-鿿가-힯豈-﫿＀-￯]+|\s+/g;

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
  /** Greedy word wrap that understands CJK (breaks between any two CJK chars). */
  function wrapLabel(label, maxWidth) {
    const tokens = String(label == null ? '' : label).match(TOKEN) || [];
    const lines = [];
    let cur = '';
    for (const t of tokens) {
      if (/^\s+$/.test(t)) { if (cur) cur += ' '; continue; }
      const cand = cur + t;
      if (!cur.trim() || textWidth(cand) <= maxWidth) cur = cand;
      else { lines.push(cur.trimEnd()); cur = t; }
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
  function shapeOf(type) {
    type = normType(type);
    if (type === 'initial' || type === 'final') return 'circle';
    if (type === 'decision' || type === 'merge') return 'diamond';
    if (type === 'fork' || type === 'join') return 'bar';
    return 'rect';
  }
  /** Default size of a node, derived from its type and label. */
  function nodeSize(node, ignoreStored) {
    if (!ignoreStored && node && node.width > 0 && node.height > 0) {
      return { width: +node.width, height: +node.height };
    }
    switch (normType(node && node.type)) {
      case 'initial': return { width: 30, height: 30 };
      case 'final': return { width: 34, height: 34 };
      case 'decision': case 'merge': return { width: 56, height: 56 };
      case 'fork': case 'join': return { width: 120, height: 10 };
      default: {
        const lines = wrapLabel(node && node.label, 172);
        const tw = Math.max.apply(null, lines.map(textWidth));
        return {
          width: Math.round(clamp(tw + 30, 110, 210)),
          height: Math.max(46, lines.length * LINE_HEIGHT + 22),
        };
      }
    }
  }

  // ------------------------------------------------------------- geometry --
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  /** Absolute coordinate of a port. node = {x,y,width,height,type} (x,y = top-left). */
  function portPoint(n, port) {
    const side = (port && port.side) || 'bottom';
    let r = port && Number.isFinite(port.ratio) ? port.ratio : 0.5;
    if (shapeOf(n.type) !== 'rect' && shapeOf(n.type) !== 'bar') r = 0.5;
    if (shapeOf(n.type) === 'bar' && (side === 'left' || side === 'right')) r = 0.5;
    switch (side) {
      case 'top': return { x: n.x + r * n.width, y: n.y };
      case 'left': return { x: n.x, y: n.y + r * n.height };
      case 'right': return { x: n.x + n.width, y: n.y + r * n.height };
      default: return { x: n.x + r * n.width, y: n.y + n.height };
    }
  }
  const NORMALS = { top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
  function isHorizontalSide(side) { return side === 'left' || side === 'right'; }

  /** Remove duplicate and collinear interior points. */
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

  /**
   * Make a polyline orthogonal: every diagonal step gets an elbow.
   * The first segment leaves along the source port normal, the last enters
   * along the target port normal whenever possible.
   */
  function orthogonalize(pts, sourceSide, targetSide) {
    if (pts.length < 2) return pts.slice();
    const out = [pts[0]];
    // direction of the "previous" segment; first real move must be along the normal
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

  /** Full polyline of an edge: [source port, ...waypoints, target port]. */
  function edgePolyline(edge, src, tgt) {
    const a = portPoint(src, edge.sourcePort);
    const b = portPoint(tgt, edge.targetPort);
    const pts = [a].concat((edge.waypoints || []).map(p => ({ x: p.x, y: p.y })), [b]);
    return orthogonalize(pts, (edge.sourcePort || {}).side || 'bottom', (edge.targetPort || {}).side || 'top');
  }

  // ------------------------------------------------------------- helpers --
  function now() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
  function range(n) { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = i; return a; }

  /** Number of crossings between two consecutive layers (inversion count with a BIT). */
  function countLayerCrossings(upper, pos, down, lowerSize) {
    const pairs = [];
    for (const a of upper) for (const nb of down[a]) pairs.push(pos[a] * 100000 + pos[nb.e]);
    if (pairs.length < 2) return 0;
    pairs.sort((x, y) => x - y);
    const tree = new Int32Array(lowerSize + 1);
    let total = 0, inserted = 0;
    for (const key of pairs) {
      const pb = key % 100000;
      // count inserted with position > pb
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
  /**
   * @param input {lanes:[{id,name}], nodes:[{id,label,lane,type}], edges:[{id,from,to,label}]}
   * @returns a new document with lanes (ordered, sized), nodes (x,y,width,height)
   *          and edges (sourcePort, targetPort, waypoints) + a `layout` report.
   */
  function layout(input, options) {
    const opt = Object.assign({}, DEFAULTS, options || {});
    const t0 = now();

    // ---------------------------------------------------- 1. analysis --
    const lanes = (input.lanes || []).map(l => Object.assign({}, l, { name: l.name == null ? l.id : l.name }));
    const laneIdx = new Map(lanes.map((l, i) => [l.id, i]));
    const nodes = (input.nodes || []).map(n => {
      const type = normType(n.type);
      const size = nodeSize(Object.assign({}, n, { type }), true);
      if (!laneIdx.has(n.lane)) {
        laneIdx.set(n.lane, lanes.length);
        lanes.push({ id: n.lane, name: n.lane == null ? '(unassigned)' : String(n.lane) });
      }
      return { src: n, id: n.id, type, lane: laneIdx.get(n.lane), w: size.width, h: size.height };
    });
    const nN = nodes.length, nLanes = lanes.length;
    const nodeIdx = new Map(nodes.map((n, i) => [n.id, i]));
    const edges = [];
    (input.edges || []).forEach(e => {
      const u = nodeIdx.get(e.from), v = nodeIdx.get(e.to);
      if (u === undefined || v === undefined) return;
      edges.push({ src: e, u, v, self: u === v });
    });

    const outAdj = range(nN).map(() => []);
    const inDeg = new Int32Array(nN);
    edges.forEach((e, k) => { if (!e.self) { outAdj[e.u].push(k); inDeg[e.v]++; } });

    // ---------------------------------------------- 2. cycle removal --
    const priority = i => (nodes[i].type === 'initial' ? 0 : inDeg[i] === 0 ? 1 : 2);
    const visitOrder = range(nN).sort((a, b) => priority(a) - priority(b) || a - b);
    const state = new Uint8Array(nN);
    const reversed = new Set();
    for (const s of visitOrder) {
      if (state[s]) continue;
      const stack = [[s, 0]];
      state[s] = 1;
      while (stack.length) {
        const top = stack[stack.length - 1];
        const v = top[0];
        if (top[1] < outAdj[v].length) {
          const k = outAdj[v][top[1]++];
          const w = edges[k].v;
          if (state[w] === 1) reversed.add(k);
          else if (state[w] === 0) { state[w] = 1; stack.push([w, 0]); }
        } else { state[v] = 2; stack.pop(); }
      }
    }
    edges.forEach((e, k) => {
      e.reversed = reversed.has(k);
      e.a = e.reversed ? e.v : e.u;   // oriented source (upper)
      e.b = e.reversed ? e.u : e.v;   // oriented target (lower)
    });

    // ------------------------------------------- 3. layer assignment --
    const preds = range(nN).map(() => []), succs = range(nN).map(() => []);
    edges.forEach(e => { if (!e.self) { succs[e.a].push(e.b); preds[e.b].push(e.a); } });
    const indeg = preds.map(p => p.length);
    const topo = [];
    const queue = range(nN).filter(i => indeg[i] === 0).sort((a, b) => priority(a) - priority(b) || a - b);
    while (queue.length) {
      const v = queue.shift();
      topo.push(v);
      for (const w of succs[v]) if (--indeg[w] === 0) queue.push(w);
    }
    const layer = new Int32Array(nN);
    for (const v of topo) for (const w of succs[v]) layer[w] = Math.max(layer[w], layer[v] + 1);

    // Balancing: move every node inside its feasible interval to the layer that
    // minimises total edge length (net-simplex-like local moves). Ties are broken
    // by lane congestion so that a lane does not get many nodes on one row.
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
          addC(nodes[v].lane, layer[v], -1); addC(nodes[v].lane, target, 1);
          layer[v] = target; changed = true;
        }
      }
      if (!changed) break;
    }
    let minL = Infinity;
    for (let i = 0; i < nN; i++) minL = Math.min(minL, layer[i]);
    if (nN) for (let i = 0; i < nN; i++) layer[i] -= minL;
    let nLayers = 0;
    for (let i = 0; i < nN; i++) nLayers = Math.max(nLayers, layer[i] + 1);

    // ------------------------------------------ 4. long edge splitting --
    // elements: real nodes [0..nN) followed by dummy nodes
    const el = nodes.map((n, i) => ({ real: i, lane: n.lane, layer: layer[i], w: n.w }));
    const realPerLaneLayer = new Map();
    for (let i = 0; i < nN; i++) {
      const k = ckey(nodes[i].lane, layer[i]);
      realPerLaneLayer.set(k, (realPerLaneLayer.get(k) || 0) + 1);
    }
    const chains = [];        // chains[k] = element ids from oriented source to target
    edges.forEach((e, k) => {
      if (e.self) { chains[k] = null; return; }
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
      for (let l = 0; l + 1 < order.length; l++) c += countLayerCrossings(order[l], pos, down, order[l + 1].length);
      return c;
    }
    function orderLayers(laneRank) {
      const pos = new Float64Array(nE);
      const order = layersBase.map(l => l.slice());
      const setPos = layerArr => layerArr.forEach((e, i) => { pos[e] = i; });
      const sortBy = (layerArr, key) => {
        layerArr.sort((a, b) => (laneRank[el[a].lane] - laneRank[el[b].lane]) || (key[a] - key[b]) || (pos[a] - pos[b]));
        setPos(layerArr);
      };
      const key = new Float64Array(nE);
      order.forEach(setPos);
      if (!opt.crossingReduction) {
        // naive baseline: input order inside each lane, no optimisation at all
        for (const lay of order) { for (const e of lay) key[e] = e; sortBy(lay, key); }
        return { order, crossings: crossingsOf(order, pos) };
      }
      // initial order: input order in layer 0, barycenters downward
      if (order.length) { order[0].forEach(e => { key[e] = e; }); sortBy(order[0], key); }
      for (let l = 1; l < order.length; l++) {
        for (const e of order[l]) key[e] = up[e].length ? avg(up[e], pos) : pos[e] + 1e-3 * e;
        sortBy(order[l], key);
      }
      let best = order.map(l => l.slice());
      let bestC = crossingsOf(order, pos);
      if (bestC === 0) return { order: best, crossings: bestC };
      let stale = 0;
      for (let it = 0; it < opt.maxSweeps && bestC > 0; it++) {
        if (it % 2 === 0) {
          for (let l = 1; l < order.length; l++) {
            for (const e of order[l]) key[e] = up[e].length ? avg(up[e], pos) : pos[e];
            sortBy(order[l], key);
          }
        } else {
          for (let l = order.length - 2; l >= 0; l--) {
            for (const e of order[l]) key[e] = down[e].length ? avg(down[e], pos) : pos[e];
            sortBy(order[l], key);
          }
        }
        transpose(order, pos, laneRank);
        const c = crossingsOf(order, pos);
        if (c < bestC) { bestC = c; best = order.map(l => l.slice()); stale = 0; }
        else if (++stale >= 6) break;
      }
      return { order: best, crossings: bestC };
    }
    function avg(list, pos) { let s = 0; for (const nb of list) s += pos[nb.e]; return s / list.length; }
    function pairCross(a, b, pos) {
      // crossings among edges of a and b (a left of b) with layers above and below
      let c = 0;
      for (const x of up[a]) for (const y of up[b]) if (pos[x.e] > pos[y.e]) c++;
      for (const x of down[a]) for (const y of down[b]) if (pos[x.e] > pos[y.e]) c++;
      return c;
    }
    function transpose(order, pos, laneRank) {
      let improved = true, rounds = 0;
      while (improved && rounds++ < 8) {
        improved = false;
        for (const lay of order) {
          for (let i = 0; i + 1 < lay.length; i++) {
            const a = lay[i], b = lay[i + 1];
            if (laneRank[el[a].lane] !== laneRank[el[b].lane]) continue;
            if (pairCross(b, a, pos) < pairCross(a, b, pos)) {
              lay[i] = b; lay[i + 1] = a; pos[b] = i; pos[a] = i + 1; improved = true;
            }
          }
        }
      }
    }

    // -------------------------------------------- 5. lane ordering ----
    const W = range(nLanes).map(() => new Float64Array(nLanes));
    edges.forEach(e => {
      const la = nodes[e.u].lane, lb = nodes[e.v].lane;
      if (la !== lb) { W[la][lb] += 1; W[lb][la] += 1; }
    });
    const spanCost = perm => {
      const rank = rankOf(perm);
      let c = 0;
      for (let a = 0; a < nLanes; a++) for (let b = a + 1; b < nLanes; b++) if (W[a][b]) c += W[a][b] * Math.abs(rank[a] - rank[b]);
      return c;
    };
    const inputPerm = range(nLanes);
    const inversionsVsInput = perm => {
      let inv = 0;
      for (let i = 0; i < perm.length; i++) for (let j = i + 1; j < perm.length; j++) if (perm[i] > perm[j]) inv++;
      return inv;
    };
    const evalCache = new Map();
    function evaluate(perm) {
      const key = perm.join(',');
      if (evalCache.has(key)) return evalCache.get(key);
      const res = orderLayers(rankOf(perm));
      res.perm = perm.slice();
      res.span = spanCost(perm);
      res.score = res.crossings + opt.laneSpanWeight * res.span + 0.001 * inversionsVsInput(perm);
      evalCache.set(key, res);
      return res;
    }
    // start lane: lane of the initial node (or first source) should be on the left
    let startLane = 0;
    {
      const s = visitOrder.length ? visitOrder[0] : -1;
      if (s >= 0) startLane = nodes[s].lane;
    }
    const orient = perm => {
      // a mirrored drawing has identical crossings; choose the readable orientation
      const rev = perm.slice().reverse();
      const pa = perm.indexOf(startLane), pb = rev.indexOf(startLane);
      if (pb < pa) return rev;
      if (pb === pa && inversionsVsInput(rev) < inversionsVsInput(perm)) return rev;
      return perm;
    };

    let candidates = [inputPerm];
    let searchInfo = { method: 'keep', candidatesEvaluated: 1 };
    if (opt.laneOrder !== 'keep' && nLanes > 2) {
      let ranked = [];
      if (nLanes <= opt.exhaustiveLaneLimit) {
        // exhaustive enumeration (Heap's algorithm) of the linear-arrangement cost
        const p = inputPerm.slice(), c = new Int32Array(nLanes);
        const consider = () => {
          if (p[0] > p[nLanes - 1]) return;      // skip mirror images
          ranked.push({ perm: p.slice(), cost: spanCost(p) });
          if (ranked.length > opt.laneCandidates * 8) {
            ranked.sort((x, y) => x.cost - y.cost);
            ranked.length = opt.laneCandidates * 2;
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
        // heuristic: several starts + insertion local search on the span cost
        const starts = [inputPerm.slice(), barycentricLaneOrder(W, nLanes, startLane)];
        for (const s of starts) ranked.push({ perm: insertionSearch(s, spanCost), cost: 0 });
        ranked.forEach(r => { r.cost = spanCost(r.perm); });
        searchInfo.method = 'heuristic';
      }
      ranked.sort((x, y) => x.cost - y.cost);
      const seen = new Set();
      candidates = [];
      for (const r of [{ perm: inputPerm }].concat(ranked)) {
        const o = orient(r.perm);
        const k = o.join(',');
        if (seen.has(k)) continue;
        seen.add(k);
        candidates.push(o);
        if (candidates.length > opt.laneCandidates) break;
      }
    }
    let best = null;
    for (const perm of candidates) {
      const r = evaluate(perm);
      if (!best || r.score < best.score) best = r;
    }
    if (opt.laneOrder !== 'keep' && nLanes > 2) {
      // hill climbing with the real objective (full crossing reduction)
      for (let round = 0; round < 3; round++) {
        let improved = false;
        for (let i = 0; i + 1 < nLanes; i++) {
          const p = best.perm.slice();
          const t = p[i]; p[i] = p[i + 1]; p[i + 1] = t;
          const r = evaluate(orient(p));
          if (r.score < best.score - 1e-9) { best = r; improved = true; }
        }
        if (!improved) break;
      }
      searchInfo.candidatesEvaluated = evalCache.size;
    }
    const perm = best.perm;
    const laneRank = rankOf(perm);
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
      textWidth(lanes[li].name) * 1.1 + 40)));
    const laneLeft = new Float64Array(nLanes);
    {
      let cx = 0;
      for (const li of perm) { laneLeft[li] = cx; cx += laneWidth[li]; }
    }
    // initial placement: each group centred in its lane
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
        // weak pull towards the current position keeps isolated nodes stable
        s += 0.02 * x[e]; sw += 0.02;
        target[i] = s / sw; weight[i] = sw;
        if (i) off[i] = off[i - 1] + (el[arr[i - 1]].w + el[e].w) / 2 + gapBetween(arr[i - 1], e);
      }
      // weighted isotonic regression (pool adjacent violators) on y = x - offset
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
      // lane bounds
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
      for (const l of seq) for (let li = 0; li < nLanes; li++) if (groups[l][li].length) placeGroup(groups[l][li], li, mode);
    }
    for (let i = 0; i < nE; i++) x[i] = Math.round(x[i] * 2) / 2;

    // ------------------------------------------------ 8. edge routing --
    const portsStart = new Array(edges.length), portsEnd = new Array(edges.length);
    const blockedRow = (e, fromX, toX) => {
      // is there another element of the same layer between fromX and toX?
      const lay = order[el[e].layer];
      const lo = Math.min(fromX, toX), hi = Math.max(fromX, toX);
      for (const o of lay) {
        if (o === e) continue;
        const half = el[o].w / 2 + 4;
        if (x[o] + half > lo && x[o] - half < hi) return true;
      }
      return false;
    };
    const assignPorts = () => { for (let v = 0; v < nN; v++) {
      const shape = shapeOf(nodes[v].type);
      const w = nodes[v].w;
      // items on bottom side: oriented starts; top side: oriented ends
      const bottom = [], top = [];
      edges.forEach((e, k) => {
        if (e.self) return;
        if (e.a === v) bottom.push({ k, nx: x[chains[k][1]] });
        if (e.b === v) top.push({ k, nx: x[chains[k][chains[k].length - 2]] });
      });
      const assign = (items, side, store) => {
        items.sort((p, q) => p.nx - q.nx || p.k - q.k);
        const n = items.length;
        if (shape === 'circle') { items.forEach(it => { store[it.k] = { side, ratio: 0.5 }; }); return; }
        if (shape === 'diamond') {
          items.forEach(it => { store[it.k] = { side, ratio: 0.5 }; });
          if (side === 'bottom' && n > 1) {
            let centre = 0, bestD = Infinity;
            items.forEach((it, i) => { const d = Math.abs(it.nx - x[v]); if (d < bestD) { bestD = d; centre = i; } });
            items.forEach((it, i) => {
              if (i === centre) return;
              const sideTip = it.nx < x[v] ? 'left' : 'right';
              const tipX = x[v] + (sideTip === 'left' ? -w / 2 : w / 2);
              if (Math.abs(it.nx - x[v]) > w / 2 + 6 && !blockedRow(v, tipX, it.nx)) store[it.k] = { side: sideTip, ratio: 0.5 };
            });
          }
          return;
        }
        const maxSpread = shape === 'bar' ? 0.9 : 0.7;
        const spacing = n > 1 ? Math.min(shape === 'bar' ? 40 : opt.portSpacing, w * maxSpread / (n - 1)) : 0;
        items.forEach((it, i) => {
          store[it.k] = { side, ratio: 0.5 + Math.round((i - (n - 1) / 2) * spacing) / w };
        });
      };
      assign(bottom, 'bottom', portsStart);
      assign(top, 'top', portsEnd);
    } };
    const portX = (v, port) => {
      const n = nodes[v];
      return portPoint({ x: x[v] - n.w / 2, y: 0, width: n.w, height: n.h, type: n.type }, port).x;
    };

    // Straightening: shift an element (inside the room its lane group leaves)
    // so that as many of its incident segments as possible become vertical.
    // This removes the small "jogs" left by the averaging step.
    const straighten = () => {
      const incident = range(nE).map(() => []);
      chains.forEach((ch, k) => {
        if (!ch) return;
        const e = edges[k];
        const offAt = i => {
          if (i === 0) return isHorizontalSide(portsStart[k].side) ? null : portX(e.a, portsStart[k]) - x[e.a];
          if (i === ch.length - 1) return portX(e.b, portsEnd[k]) - x[e.b];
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
              const lo = i ? x[arr[i - 1]] + (el[arr[i - 1]].w + el[e].w) / 2 + gapBetween(arr[i - 1], e)
                           : laneLeft[li] + opt.lanePadding + el[e].w / 2;
              const hi = i < arr.length - 1 ? x[arr[i + 1]] - (el[arr[i + 1]].w + el[e].w) / 2 - gapBetween(e, arr[i + 1])
                           : laneLeft[li] + laneWidth[li] - opt.lanePadding - el[e].w / 2;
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
                if (sc > bestS + 1e-9 || (Math.abs(sc - bestS) < 1e-9 && bestS > 0 && Math.abs(d) < Math.abs(bestD))) { bestS = sc; bestD = d; }
              }
              if (bestD !== 0) { x[e] += bestD; moved = true; }
            }
          }
        }
        if (!moved) break;
      }
    };
    // Chain straightening: try to put all dummy nodes of a long edge on one
    // common x so the long edge becomes a single vertical line.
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
        const endX = portX(e.b, portsEnd[k]);
        const cands = new Set(dummies.map(d => x[d]));
        if (startX !== null) cands.add(startX);
        cands.add(endX);
        const bounds = dummies.map(boundsOf);
        const bendsFor = xs => {
          let b = 0;
          const seq = [startX === null ? xs[0] : startX].concat(xs, [endX]);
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
    assignPorts();
    straightenChains();
    straighten();
    assignPorts();
    straightenChains();
    // columns of every chain + horizontal segments per channel
    const channelSegs = range(Math.max(nLayers - 1, 0)).map(() => []);
    const cols = new Array(edges.length);
    edges.forEach((e, k) => {
      if (e.self) return;
      const ch = chains[k];
      const c = ch.map(id => x[id]);
      c[0] = isHorizontalSide(portsStart[k].side) ? c[1] : portX(e.a, portsStart[k]);
      c[c.length - 1] = portX(e.b, portsEnd[k]);
      cols[k] = c;
      for (let i = 0; i + 1 < ch.length; i++) {
        if (Math.abs(c[i] - c[i + 1]) > 0.5) {
          channelSegs[el[ch[i]].layer].push({ k, i, from: c[i], to: c[i + 1], lo: Math.min(c[i], c[i + 1]), hi: Math.max(c[i], c[i + 1]) });
        }
      }
    });
    // track assignment: order overlapping segments so that verticals do not cross them
    const trackCount = channelSegs.map(segs => assignTracks(segs));

    // y coordinates
    const rowH = range(nLayers).map(() => 0);
    for (let v = 0; v < nN; v++) rowH[layer[v]] = Math.max(rowH[layer[v]], nodes[v].h);
    const channelH = range(Math.max(nLayers - 1, 0)).map(l => Math.max(opt.layerGap, (trackCount[l] + 1) * opt.trackSpacing));
    const rowTop = new Float64Array(nLayers), channelTop = new Float64Array(Math.max(nLayers - 1, 0));
    let cy = opt.laneHeaderHeight + opt.topMargin;
    for (let l = 0; l < nLayers; l++) {
      rowTop[l] = cy; cy += rowH[l];
      if (l < nLayers - 1) { channelTop[l] = cy; cy += channelH[l]; }
    }
    const totalHeight = Math.ceil(Math.max(cy + opt.bottomMargin, opt.laneHeaderHeight + 200));
    const nodeBox = v => ({
      x: x[v] - nodes[v].w / 2, y: rowTop[layer[v]] + (rowH[layer[v]] - nodes[v].h) / 2,
      width: nodes[v].w, height: nodes[v].h, type: nodes[v].type,
    });
    const boxes = range(nN).map(nodeBox);
    const trackY = (l, t) => channelTop[l] + (t + 1) * channelH[l] / (trackCount[l] + 1);

    const outEdges = edges.map((e, k) => {
      const base = Object.assign({}, e.src);
      if (e.self) {
        const b = boxes[e.u];
        const rx = b.x + b.width + 18;
        return Object.assign(base, {
          sourcePort: { side: 'right', ratio: 0.3 }, targetPort: { side: 'right', ratio: 0.7 },
          waypoints: [{ x: rx, y: b.y + 0.3 * b.height }, { x: rx, y: b.y + 0.7 * b.height }], manual: false,
        });
      }
      const ch = chains[k], c = cols[k];
      const S = portPoint(boxes[e.a], portsStart[k]);
      const T = portPoint(boxes[e.b], portsEnd[k]);
      const pts = [S];
      if (isHorizontalSide(portsStart[k].side)) pts.push({ x: c[1], y: S.y });
      for (let i = 0; i + 1 < ch.length; i++) {
        if (Math.abs(c[i] - c[i + 1]) <= 0.5) continue;
        const l = el[ch[i]].layer;
        const seg = channelSegs[l].find(s => s.k === k && s.i === i);
        const y = Math.round(trackY(l, seg.track) * 2) / 2;
        pts.push({ x: c[i], y }, { x: c[i + 1], y });
      }
      pts.push(T);
      let full = simplifyPoints(pts);
      let sp = portsStart[k], tp = portsEnd[k];
      if (e.reversed) { full = full.reverse(); const t = sp; sp = tp; tp = t; }
      return Object.assign(base, {
        sourcePort: sp, targetPort: tp,
        waypoints: full.slice(1, -1), manual: false,
      });
    });

    const outLanes = perm.map((li, ord) => Object.assign({}, lanes[li], {
      order: ord, x: laneLeft[li], width: laneWidth[li], height: totalHeight,
    }));
    const outNodes = nodes.map((n, v) => Object.assign({}, n.src, {
      type: n.type, lane: lanes[n.lane].id,
      x: Math.round(boxes[v].x * 2) / 2, y: Math.round(boxes[v].y * 2) / 2,
      width: n.w, height: n.h,
    }));
    const result = {
      lanes: outLanes,
      nodes: outNodes,
      edges: outEdges,
      layout: {
        algorithm: 'swimlane-sugiyama',
        layers: nLayers,
        reversedEdges: reversed.size,
        dummyNodes: nE - nN,
        laneOrderInput: lanes.map(l => l.id),
        laneOrder: perm.map(li => lanes[li].id),
        laneSearch: searchInfo.method,
        candidatesEvaluated: searchInfo.candidatesEvaluated,
        layeredCrossings: best.crossings,
        laneSpan: best.span,
        timeMs: Math.round((now() - t0) * 10) / 10,
      },
    };
    return result;
  }

  function rankOf(perm) { const r = new Int32Array(perm.length); perm.forEach((li, i) => { r[li] = i; }); return r; }

  function barycentricLaneOrder(W, n, startLane) {
    // greedy: start with startLane, repeatedly append the lane most connected to the placed ones
    const placed = [startLane], used = new Set(placed);
    while (placed.length < n) {
      let bestL = -1, bestS = -1;
      for (let l = 0; l < n; l++) {
        if (used.has(l)) continue;
        let s = 0;
        placed.forEach((p, i) => { s += W[l][p] * (1 + i / n); });
        if (s > bestS) { bestS = s; bestL = l; }
      }
      placed.push(bestL); used.add(bestL);
    }
    return placed;
  }
  function insertionSearch(perm, cost) {
    let cur = perm.slice(), curC = cost(cur), improved = true, guard = 0;
    while (improved && guard++ < 50) {
      improved = false;
      for (let i = 0; i < cur.length; i++) {
        for (let j = 0; j < cur.length; j++) {
          if (i === j) continue;
          const p = cur.slice();
          const [m] = p.splice(i, 1);
          p.splice(j, 0, m);
          const c = cost(p);
          if (c < curC) { cur = p; curC = c; improved = true; }
        }
      }
    }
    return cur;
  }

  /**
   * Assigns a track index to every horizontal segment in one channel.
   * Overlapping segments get different tracks; their vertical order is chosen
   * so that the vertical legs of one segment do not cut through the other.
   * Returns the number of tracks used.
   */
  function assignTracks(segs) {
    const n = segs.length;
    if (!n) return 0;
    const margin = 6;
    const overlap = (a, b) => a.lo < b.hi + margin && b.lo < a.hi + margin;
    const inside = (v, s) => v > s.lo - 0.5 && v < s.hi + 0.5;
    // cost of putting A above B: B's upper leg (at B.from) crosses A, A's lower leg (at A.to) crosses B
    const costAbove = (a, b) => (inside(b.from, a) ? 1 : 0) + (inside(a.to, b) ? 1 : 0);
    const above = range(n).map(() => []);  // above[j] = segments that must be above j
    const indeg = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (!overlap(segs[i], segs[j])) continue;
        const ci = costAbove(segs[i], segs[j]), cj = costAbove(segs[j], segs[i]);
        let first = i, second = j;
        if (cj < ci || (cj === ci && segs[j].lo < segs[i].lo)) { first = j; second = i; }
        above[second].push(first); indeg[second]++;
      }
    }
    // Kahn's topological order (break cycles by smallest indegree)
    const below = range(n).map(() => []);
    for (let j = 0; j < n; j++) for (const i of above[j]) below[i].push(j);
    const done = new Uint8Array(n), orderList = [];
    const deg = Int32Array.from(indeg);
    while (orderList.length < n) {
      let pick = -1;
      for (let i = 0; i < n; i++) if (!done[i] && (pick < 0 || deg[i] < deg[pick] || (deg[i] === deg[pick] && segs[i].lo < segs[pick].lo))) pick = i;
      done[pick] = 1; orderList.push(pick);
      for (const j of below[pick]) deg[j]--;
    }
    const placedTrack = new Int32Array(n).fill(-1);
    let maxT = 0;
    for (const i of orderList) {
      let t = 0;
      // must be below every placed overlapping segment that should be above it
      for (const a of above[i]) if (placedTrack[a] >= 0) t = Math.max(t, placedTrack[a] + 1);
      // and must not share a track with any placed overlapping segment
      const busy = new Set();
      for (let j = 0; j < n; j++) if (placedTrack[j] >= 0 && overlap(segs[i], segs[j])) busy.add(placedTrack[j]);
      while (busy.has(t)) t++;
      placedTrack[i] = t; segs[i].track = t; maxT = Math.max(maxT, t + 1);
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

  /**
   * Routes one edge around rectangular obstacles with A* on a sparse
   * orthogonal visibility grid (cost = length + bend penalty).
   * @returns {sourcePort, targetPort, waypoints}
   */
  function routeEdge(s, t, obstacles, opts) {
    opts = opts || {};
    const margin = opts.margin || 14;
    const bendPenalty = opts.bendPenalty == null ? 24 : opts.bendPenalty;
    if (s === t || (opts.selfLoop)) {
      const rx = s.x + s.width + 18;
      return {
        sourcePort: { side: 'right', ratio: 0.3 }, targetPort: { side: 'right', ratio: 0.7 },
        waypoints: [{ x: rx, y: s.y + 0.3 * s.height }, { x: rx, y: s.y + 0.7 * s.height }],
      };
    }
    const [sp, tp] = opts.ports || choosePorts(s, t, opts.sourcePort, opts.targetPort);
    const S = portPoint(s, sp), T = portPoint(t, tp);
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
    cellBlocked[sj * NX + si] = 0; cellBlocked[tj * NX + ti] = 0;
    // directions: 0 right, 1 down, 2 left, 3 up
    const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
    const dirOf = side => ({ right: 0, bottom: 1, left: 2, top: 3 })[side];
    const startDir = dirOf(sp.side);
    const endDir = (dirOf(tp.side) + 2) % 4;   // direction of travel when entering T
    const N = NX * NY * 4;
    const g = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const closed = new Uint8Array(N);
    const heap = new MinHeap();
    const h = (i, j) => Math.abs(xs[i] - xs[ti]) + Math.abs(ys[j] - ys[tj]);
    const sIdx = (sj * NX + si) * 4 + startDir;
    g[sIdx] = 0; heap.push(h(si, sj), sIdx);
    let goal = -1;
    while (heap.size()) {
      const cur = heap.pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      const d = cur & 3, cell = cur >> 2, i = cell % NX, j = (cell - i) / NX;
      if (i === ti && j === tj) {
        const extra = d === endDir ? 0 : bendPenalty * (d === (endDir + 2) % 4 ? 2 : 1);
        if (extra === 0) { goal = cur; break; }
        // arrive with a bend: push a virtual final state
        const fIdx = cell * 4 + endDir;
        if (g[cur] + extra < g[fIdx]) { g[fIdx] = g[cur] + extra; prev[fIdx] = cur; heap.push(g[fIdx], fIdx); }
        continue;
      }
      for (let nd = 0; nd < 4; nd++) {
        if (nd === (d + 2) % 4) continue;  // no U-turn
        const ni = i + DX[nd], nj = j + DY[nd];
        if (ni < 0 || nj < 0 || ni >= NX || nj >= NY) continue;
        if (cellBlocked[nj * NX + ni]) continue;
        if (blocked((xs[i] + xs[ni]) / 2, (ys[j] + ys[nj]) / 2)) continue;
        const step = Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j]) + (nd === d ? 0 : bendPenalty);
        const nIdx = (nj * NX + ni) * 4 + nd;
        if (g[cur] + step < g[nIdx]) {
          g[nIdx] = g[cur] + step; prev[nIdx] = cur;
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
      // fallback: simple Z/U route
      pts = [S, S1];
      if (isHorizontalSide(sp.side)) pts.push({ x: S1.x, y: T1.y });
      else pts.push({ x: T1.x, y: S1.y });
      pts.push(T1, T);
    }
    const full = simplifyPoints(orthogonalize(pts, sp.side, tp.side));
    return { sourcePort: sp, targetPort: tp, waypoints: full.slice(1, -1) };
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
        [keys[p], keys[i]] = [keys[i], keys[p]]; [vals[p], vals[i]] = [vals[i], vals[p]];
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
          [keys[m], keys[i]] = [keys[i], keys[m]]; [vals[m], vals[i]] = [vals[i], vals[m]];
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
    // proper intersection of two segments (touching endpoints do not count)
    const d = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
    return ((d1 > 0.01 && d2 < -0.01) || (d1 < -0.01 && d2 > 0.01)) &&
           ((d3 > 0.01 && d4 < -0.01) || (d3 < -0.01 && d4 > 0.01));
  }
  function segmentHitsBox(a, b, box) {
    const x0 = box.x + 1, x1 = box.x + box.width - 1, y0 = box.y + 1, y1 = box.y + box.height - 1;
    if (Math.max(a.x, b.x) <= x0 || Math.min(a.x, b.x) >= x1 || Math.max(a.y, b.y) <= y0 || Math.min(a.y, b.y) >= y1) return false;
    if (Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5) return true; // axis-aligned and overlapping
    // general case: Liang–Barsky clip
    let t0 = 0, t1 = 1;
    const dx = b.x - a.x, dy = b.y - a.y;
    const clip = (p, q) => { if (p === 0) return q > 0; const r = q / p; if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; } return true; };
    return clip(-dx, a.x - x0) && clip(dx, x1 - a.x) && clip(-dy, a.y - y0) && clip(dy, y1 - a.y) && t0 < t1;
  }

  /** Geometric quality metrics of a laid-out document (works for any user-edited state). */
  function computeMetrics(doc) {
    const nodeMap = new Map(doc.nodes.map(n => [n.id, n]));
    const lanes = doc.lanes.slice().sort((a, b) => a.order - b.order);
    const laneRank = new Map(lanes.map((l, i) => [l.id, i]));
    let lx = 0;
    const laneBox = new Map();
    lanes.forEach(l => { laneBox.set(l.id, { x0: lx, x1: lx + l.width }); lx += l.width; });
    const polys = [];
    for (const e of doc.edges) {
      const s = nodeMap.get(e.from), t = nodeMap.get(e.to);
      if (!s || !t) continue;
      polys.push({ e, pts: edgePolyline(e, s, t) });
    }
    let crossings = 0, length = 0, bends = 0, upward = 0, laneSpan = 0, edgeNode = 0;
    for (const p of polys) {
      for (let i = 0; i + 1 < p.pts.length; i++) length += Math.abs(p.pts[i + 1].x - p.pts[i].x) + Math.abs(p.pts[i + 1].y - p.pts[i].y);
      bends += Math.max(0, p.pts.length - 2);
      const s = nodeMap.get(p.e.from), t = nodeMap.get(p.e.to);
      if (p.e.from !== p.e.to && t.y + t.height / 2 < s.y + s.height / 2 - 1) upward++;
      laneSpan += Math.abs((laneRank.get(s.lane) || 0) - (laneRank.get(t.lane) || 0));
      for (const n of doc.nodes) {
        if (n.id === p.e.from || n.id === p.e.to) continue;
        for (let i = 0; i + 1 < p.pts.length; i++) if (segmentHitsBox(p.pts[i], p.pts[i + 1], n)) { edgeNode++; break; }
      }
    }
    for (let a = 0; a < polys.length; a++) {
      for (let b = a + 1; b < polys.length; b++) {
        const A = polys[a].pts, B = polys[b].pts;
        for (let i = 0; i + 1 < A.length; i++) for (let j = 0; j + 1 < B.length; j++) if (segmentsCross(A[i], A[i + 1], B[j], B[j + 1])) crossings++;
      }
    }
    let overlaps = 0, outsideLane = 0;
    for (let i = 0; i < doc.nodes.length; i++) {
      const a = doc.nodes[i];
      const lb = laneBox.get(a.lane);
      const cx = a.x + a.width / 2;
      if (!lb || cx < lb.x0 || cx > lb.x1) outsideLane++;
      for (let j = i + 1; j < doc.nodes.length; j++) {
        const b = doc.nodes[j];
        if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) overlaps++;
      }
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of doc.nodes) { minX = Math.min(minX, n.x); minY = Math.min(minY, n.y); maxX = Math.max(maxX, n.x + n.width); maxY = Math.max(maxY, n.y + n.height); }
    return {
      nodes: doc.nodes.length, edges: doc.edges.length, lanes: doc.lanes.length,
      crossings, edgeNodeIntersections: edgeNode, nodeOverlaps: overlaps, nodesOutsideLane: outsideLane,
      totalEdgeLength: Math.round(length), bends, upwardEdges: upward, laneSpan,
      area: doc.nodes.length ? Math.round((maxX - minX) * (maxY - minY)) : 0,
    };
  }

  return {
    DEFAULTS, layout, routeEdge, choosePorts, computeMetrics,
    portPoint, edgePolyline, orthogonalize, simplifyPoints,
    nodeSize, normType, shapeOf, wrapLabel, textWidth, LINE_HEIGHT, FONT_SIZE,
    _assignTracks: assignTracks,
  };
}));
