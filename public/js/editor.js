/*
 * Unified Interactive Activity Diagram Editor (Zero-Dependency SVG).
 * Integrates features from both candidate editors:
 *  - Pointer-captured node dragging with cross-lane transfer & magnetic snap guide
 *  - Swimlane header drag-reorder (ghost + insertion line), `◀`/`▶` buttons,
 *    sidebar ordered list, and right-border width drag-resizing
 *  - Dual edge path controls: square segment handles (slide horizontal/vertical
 *    segments while keeping ports orthogonal) + circular bend handles (double-click
 *    to remove redundant waypoint)
 *  - Drag-from-node connector handle with rubber-band preview + `+ 連線` mode
 *  - File import/export (JSON & SVG) + Paste-JSON dialog + Dual localStorage/REST persistence
 *  - Live side-by-side diagnostics (`目前` vs `自動排版`, including `collinearOverlaps`)
 */
(function () {
  'use strict';
  const AL = window.ActivityLayout, M = window.ActivityModel, SAMPLES = window.ActivitySamples, ST = window.ActivityStorage;
  const HEADER = AL.DEFAULTS.laneHeaderHeight;
  const $ = sel => document.querySelector(sel);
  const svg = $('#canvas');

  const state = {
    doc: null,
    name: 'order-fulfilment',
    sel: null,          // { kind: 'node' | 'edge' | 'lane', id: string }
    mode: 'select',     // 'select' | 'addNode' | 'connect'
    connectFrom: null,
    view: { x: 28, y: 20, k: 1 },
    undo: [],
    redo: [],
    dirty: false,
    drag: null,
    hover: null,
    snapGuideX: null,
    lastDown: null,
  };

  // ------------------------------------------------------------ utils --
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const r1 = v => Math.round(v * 10) / 10;
  const snapshot = () => JSON.stringify(state.doc);

  let toastTimer = 0;
  function toast(msg, ms) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms || 3200);
  }

  function selected(kind, id) {
    return state.sel && state.sel.kind === kind && state.sel.id === id;
  }

  function select(kind, id) {
    const next = kind ? { kind, id } : null;
    const changed = JSON.stringify(next) !== JSON.stringify(state.sel);
    state.sel = next;
    if (changed) renderProps();
  }

  function shapeMode() {
    return (state.doc && state.doc.meta && state.doc.meta.shapeMode) || ($('#opt-uml').checked ? 'uml' : 'rect');
  }

  // -------------------------------------------------------- undo / commit --
  function commit(before, opts) {
    if (before === snapshot()) return;
    state.undo.push(before);
    if (state.undo.length > 150) state.undo.shift();
    state.redo = [];
    state.dirty = true;
    if (!(opts && opts.keepState)) state.doc.meta.layoutState = 'modified';
    afterChange();
  }

  function mutate(fn, opts) {
    const before = snapshot();
    const res = fn();
    commit(before, opts);
    return res;
  }

  function undo() {
    if (!state.undo.length) return;
    state.redo.push(snapshot());
    state.doc = JSON.parse(state.undo.pop());
    state.dirty = true;
    $('#opt-uml').checked = shapeMode() !== 'rect';
    validateSelection();
    afterChange();
    renderProps();
  }

  function redo() {
    if (!state.redo.length) return;
    state.undo.push(snapshot());
    state.doc = JSON.parse(state.redo.pop());
    state.dirty = true;
    $('#opt-uml').checked = shapeMode() !== 'rect';
    validateSelection();
    afterChange();
    renderProps();
  }

  function validateSelection() {
    const s = state.sel;
    if (!s) return;
    const list = s.kind === 'node' ? state.doc.nodes : s.kind === 'edge' ? state.doc.edges : state.doc.lanes;
    if (!list.some(o => o.id === s.id)) state.sel = null;
  }

  function afterChange() {
    M.syncLanes(state.doc);
    requestRender();
    scheduleMetrics();
    renderLaneOrderList();
    updateStatus();
    refreshPropsValues();
  }

  // ------------------------------------------------------------ render --
  let renderQueued = false;
  function requestRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      render();
    });
  }

  const MARKERS = `<defs>
    <marker id="arr" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,1.2 L9.5,5 L0,8.8 z" fill="#334155"/></marker>
    <marker id="arr-back" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,1.2 L9.5,5 L0,8.8 z" fill="#b45309"/></marker>
    <marker id="arr-man" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,1.2 L9.5,5 L0,8.8 z" fill="#5a3fb0"/></marker>
    <marker id="arr-sel" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="9" markerHeight="9" orient="auto"><path d="M0,1.2 L9.5,5 L0,8.8 z" fill="#f97316"/></marker>
  </defs>`;

  function laneMarkup(doc, clean) {
    const lanes = doc.lanes;
    const H = lanes.length ? lanes[0].height : 420;
    const d = state.drag;
    let dropLane = null;
    if (!clean && d && d.type === 'node' && d.moved) {
      const n = M.nodeById(doc, d.id);
      if (n) dropLane = n.lane;
    }
    let s = '';
    lanes.forEach((l, i) => {
      const sel = !clean && selected('lane', l.id);
      s += `<rect class="lane-body ${i % 2 ? 'odd' : 'even'} ${dropLane === l.id ? 'drop' : ''}" data-kind="lane-body" data-id="${esc(l.id)}" x="${l.x}" y="0" width="${l.width}" height="${H}"/>`;
      s += `<rect class="lane-header ${sel ? 'selected' : ''}" data-kind="lane-header" data-id="${esc(l.id)}" x="${l.x}" y="0" width="${l.width}" height="${HEADER}"/>`;
      const maxChars = Math.max(4, Math.floor((l.width - 58) / 7.8));
      const name = l.name.length > maxChars ? l.name.slice(0, maxChars - 1) + '…' : l.name;
      s += `<text class="lane-title" x="${l.x + l.width / 2}" y="${HEADER / 2 + 5}" text-anchor="middle">${esc(name)}</text>`;
      if (!clean) {
        if (i > 0) {
          s += `<g class="lane-btn" data-kind="lane-left" data-id="${esc(l.id)}"><title>左移泳道</title><rect x="${l.x + 6}" y="11" width="20" height="22"/><text x="${l.x + 16}" y="25" text-anchor="middle">◀</text></g>`;
        }
        if (i < lanes.length - 1) {
          s += `<g class="lane-btn" data-kind="lane-right" data-id="${esc(l.id)}"><title>右移泳道</title><rect x="${l.x + l.width - 26}" y="11" width="20" height="22"/><text x="${l.x + l.width - 16}" y="25" text-anchor="middle">▶</text></g>`;
        }
      }
    });
    if (!clean) {
      lanes.forEach(l => {
        s += `<rect class="lane-resize" data-kind="lane-resize" data-id="${esc(l.id)}" x="${l.x + l.width - 4}" y="0" width="8" height="${H}"><title>拖曳調整泳道寬度</title></rect>`;
      });
    }
    if (!clean && d && d.type === 'lane' && d.moved) {
      const l = M.laneById(doc, d.id);
      s += `<rect class="lane-ghost" x="${d.p.x - d.grabDx}" y="0" width="${l.width}" height="${H}"/>`;
      const ix = laneInsertX(d);
      s += `<line class="lane-insert" x1="${ix}" y1="0" x2="${ix}" y2="${H}"/>`;
    }
    if (!clean && state.snapGuideX !== null) {
      s += `<line class="snap-guide" x1="${state.snapGuideX}" y1="${HEADER}" x2="${state.snapGuideX}" y2="${H}"/>`;
    }
    return s;
  }

  /** Compute non-overlapping label center for an edge, keeping clear of source node interior. */
  function edgeLabelCenter(pts, labelText) {
    const w = Math.max(30, AL.textWidth(labelText) * 0.88 + 10);
    const a = pts[0], b = pts[1] || a;
    if (Math.abs(a.x - b.x) < 0.5) {
      // Leaving vertically (up or down): place beside the stub, clear of port
      const dirY = b.y >= a.y ? 1 : -1;
      const dist = Math.min(18, Math.max(11, Math.abs(b.y - a.y) * 0.45));
      return { x: a.x + w / 2 + 6, y: a.y + dirY * dist, w };
    }
    // Leaving horizontally (left or right): place slightly above the horizontal stub outside node
    const dirX = b.x >= a.x ? 1 : -1;
    const dist = Math.min(w / 2 + 8, Math.max(18, Math.abs(b.x - a.x) * 0.45));
    return { x: a.x + dirX * dist, y: a.y - 11, w };
  }

  function edgeMarkup(doc, clean) {
    let s = '';
    for (const e of doc.edges) {
      const pts = M.edgePoints(doc, e);
      if (pts.length < 2) continue;
      const sel = !clean && selected('edge', e.id);
      const d = 'M' + pts.map(p => `${r1(p.x)} ${r1(p.y)}`).join(' L');
      const isBack = Boolean(e.isBackEdge);
      const marker = sel ? 'arr-sel' : e.manual ? 'arr-man' : isBack ? 'arr-back' : 'arr';
      const lineCls = `edge-line${isBack ? ' back-edge' : ''}${e.manual ? ' manual' : ''}`;
      s += `<g class="edge ${sel ? 'selected' : ''}" data-kind="edge" data-id="${esc(e.id)}">`;
      if (!clean) s += `<path class="edge-hit" d="${d}"/>`;
      s += `<path class="${lineCls}" d="${d}" marker-end="url(#${marker})"/>`;
      if (e.label) {
        const lp = edgeLabelCenter(pts, e.label);
        s += `<rect class="edge-label-bg" x="${r1(lp.x - lp.w / 2)}" y="${r1(lp.y - 8.5)}" width="${r1(lp.w)}" height="17"/>`;
        s += `<text class="edge-label" x="${r1(lp.x)}" y="${r1(lp.y)}" text-anchor="middle">${esc(e.label)}</text>`;
      }
      s += '</g>';
    }
    return s;
  }

  function handleMarkup(doc) {
    let s = '';
    if (state.sel && state.sel.kind === 'edge') {
      const e = doc.edges.find(x => x.id === state.sel.id);
      if (e) {
        const pts = M.edgePoints(doc, e);
        // 1. Segment midpoint slide handles (square)
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i], b = pts[i + 1];
          const len = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
          if (len < 10) continue;
          const h = Math.abs(a.y - b.y) < 0.5;
          const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          s += `<rect class="seg-handle ${h ? 'h' : 'v'}" data-kind="seg" data-id="${esc(e.id)}" data-index="${i}" x="${r1(mx - 5)}" y="${r1(my - 5)}" width="10" height="10" rx="2"><title>${h ? '上下' : '左右'}拖曳平移此線段</title></rect>`;
        }
        // 2. Interior bend handles (circle — double-click to remove bend, integrated from Project A)
        for (let i = 1; i < pts.length - 1; i++) {
          const p = pts[i];
          s += `<circle class="wp-handle" data-kind="wp" data-id="${esc(e.id)}" data-index="${i}" cx="${r1(p.x)}" cy="${r1(p.y)}" r="4.5"><title>轉折控制點（雙擊可移除多餘彎折）</title></circle>`;
        }
      }
    }
    const d = state.drag;
    if (d && d.type === 'connect' && d.p) {
      const n = M.nodeById(doc, d.from);
      if (n) {
        s += `<line class="rubber" x1="${r1(n.x + n.width / 2)}" y1="${r1(n.y + n.height)}" x2="${r1(d.p.x)}" y2="${r1(d.p.y)}"/>`;
      }
    }
    return s;
  }

  function nodeMarkup(doc, clean) {
    let s = '';
    const sm = shapeMode();
    const d = state.drag;
    const connectOver = d && d.type === 'connect' ? d.over : null;
    for (const n of doc.nodes) {
      const sel = !clean && (selected('node', n.id) || state.connectFrom === n.id);
      const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
      const shape = AL.shapeOf(n.type, sm);
      const cls = `node ${sel ? 'selected' : ''} ${!clean && connectOver === n.id ? 'connect-target' : ''}`;
      s += `<g class="${cls}" data-kind="node" data-id="${esc(n.id)}"><title>${esc(n.label || n.type)}</title>`;
      if (shape === 'circle') {
        const r = n.width / 2;
        if (n.type === 'final') {
          s += `<circle class="shape-ring" cx="${cx}" cy="${cy}" r="${r - 1}"/><circle class="shape-dark" cx="${cx}" cy="${cy}" r="${r - 7}"/>`;
        } else {
          s += `<circle class="shape-dark" cx="${cx}" cy="${cy}" r="${r}"/>`;
        }
        if (n.label) s += `<text class="side-label" x="${n.x + n.width + 5}" y="${n.y + 9}">${esc(n.label)}</text>`;
      } else if (shape === 'diamond') {
        s += `<polygon class="shape-diamond" points="${cx},${n.y} ${n.x + n.width},${cy} ${cx},${n.y + n.height} ${n.x},${cy}"/>`;
        if (n.label) {
          if (AL.textWidth(n.label) <= n.width * 0.55) {
            s += `<text x="${cx}" y="${cy + 4.5}" text-anchor="middle" font-size="11.5">${esc(n.label)}</text>`;
          } else {
            s += `<text class="side-label" x="${n.x + n.width * 0.75 + 4}" y="${n.y + 6}">${esc(n.label)}</text>`;
          }
        }
      } else if (shape === 'bar') {
        s += `<rect class="shape-dark" x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="2"/>`;
        s += `<rect x="${n.x}" y="${n.y - 6}" width="${n.width}" height="${n.height + 12}" fill="transparent"/>`;
        if (n.label) s += `<text class="side-label" x="${n.x + n.width + 5}" y="${n.y + 9}">${esc(n.label)}</text>`;
      } else {
        const disp = n.label || (n.type !== 'action' ? n.type.toUpperCase() : '');
        s += `<rect class="shape-rect" x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="8"/>`;
        const lines = AL.wrapLabel(disp, n.width - 20);
        lines.forEach((ln, i) => {
          s += `<text x="${cx}" y="${r1(cy + (i - (lines.length - 1) / 2) * AL.LINE_HEIGHT + 4.5)}" text-anchor="middle">${esc(ln)}</text>`;
        });
      }
      s += '</g>';
      const showConnector = !clean && !d && state.mode !== 'addNode' && (state.hover === n.id || selected('node', n.id));
      if (showConnector) {
        s += `<circle class="connector" data-kind="connector" data-id="${esc(n.id)}" cx="${cx}" cy="${n.y + n.height + 7}" r="5.5"><title>拖曳至另一個節點以新增連線</title></circle>`;
      }
    }
    return s;
  }

  function render() {
    const doc = state.doc;
    if (!doc) return;
    const v = state.view;
    svg.innerHTML = MARKERS +
      `<g id="vp" transform="translate(${r1(v.x)} ${r1(v.y)}) scale(${v.k})">` +
      `<g class="lanes">${laneMarkup(doc)}</g><g class="edges">${edgeMarkup(doc)}</g>` +
      `<g class="nodes">${nodeMarkup(doc)}</g><g class="handles">${handleMarkup(doc)}</g></g>`;
    svg.setAttribute('class', 'mode-' + state.mode + (state.drag && state.drag.type === 'pan' ? ' panning' : ''));
    $('#zoom-label').textContent = Math.round(v.k * 100) + '%';
    document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === state.mode));
    $('[data-action=undo]').disabled = !state.undo.length;
    $('[data-action=redo]').disabled = !state.redo.length;
  }

  function applyView() {
    const vp = document.getElementById('vp');
    const v = state.view;
    if (vp) vp.setAttribute('transform', `translate(${r1(v.x)} ${r1(v.y)}) scale(${v.k})`);
    $('#zoom-label').textContent = Math.round(v.k * 100) + '%';
  }

  function fit() {
    const doc = state.doc;
    if (!doc) return;
    const rect = svg.getBoundingClientRect();
    const W = doc.lanes.reduce((s, l) => s + l.width, 0) || 400;
    const H = doc.lanes.length ? doc.lanes[0].height : 400;
    const k = Math.max(0.2, Math.min(1.25, (rect.width - 48) / W, (rect.height - 48) / H));
    state.view = { k, x: Math.max(20, (rect.width - W * k) / 2), y: 18 };
    render();
  }

  // ----------------------------------------------------------- export --
  const EXPORT_STYLE = `
    text{font-family:system-ui,"Noto Sans TC",sans-serif;font-size:12.5px;fill:#0f172a}
    .lane-body{stroke:#94a3b8;stroke-width:1.1}.lane-body.even{fill:#fff}.lane-body.odd{fill:#f8fafc}
    .lane-header{fill:#e2e8f0;stroke:#94a3b8}.lane-title{font-weight:700;font-size:13.5px}
    .edge-line{fill:none;stroke:#334155;stroke-width:1.6}.edge-line.back-edge{stroke:#b45309;stroke-dasharray:6 4}.edge-line.manual{stroke:#5a3fb0}
    .edge-label-bg{fill:rgba(255,255,255,0.92);stroke:#cbd5e1;stroke-width:0.8;rx:3}
    .edge-label{font-size:11px;fill:#334155;dominant-baseline:central}
    .shape-rect{fill:#eff6ff;stroke:#2563eb;stroke-width:1.6}.shape-diamond{fill:#fef9c3;stroke:#ca8a04;stroke-width:1.6}
    .shape-dark{fill:#1e293b}.shape-ring{fill:#fff;stroke:#1e293b;stroke-width:2}.side-label{font-size:11.5px;fill:#334155;font-weight:600}`;

  function exportSVG() {
    const doc = state.doc;
    const W = doc.lanes.reduce((s, l) => s + l.width, 0);
    const H = doc.lanes.length ? doc.lanes[0].height : 400;
    const body = `<g>${laneMarkup(doc, true)}</g><g>${edgeMarkup(doc, true)}</g><g>${nodeMarkup(doc, true)}</g>`;
    const text = `<svg xmlns="http://www.w3.org/2000/svg" width="${W + 20}" height="${H + 20}" viewBox="-10 -10 ${W + 20} ${H + 20}"><style>${EXPORT_STYLE}</style>${MARKERS}<rect x="-10" y="-10" width="${W + 20}" height="${H + 20}" fill="#fff"/>${body}</svg>`;
    download(ST.safeName(state.name) + '.svg', text, 'image/svg+xml');
  }

  function download(filename, text, type) {
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ------------------------------------------------------ interaction --
  function toDiagram(e) {
    const r = svg.getBoundingClientRect();
    return {
      x: (e.clientX - r.left - state.view.x) / state.view.k,
      y: (e.clientY - r.top - state.view.y) / state.view.k,
    };
  }

  function infoAt(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const t = el && el.closest ? el.closest('[data-kind]') : null;
    if (!t || !svg.contains(t)) return { kind: null };
    return { kind: t.dataset.kind, id: t.dataset.id, index: Number(t.dataset.index) };
  }

  function laneInsertIndex(d) {
    const others = state.doc.lanes.filter(l => l.id !== d.id);
    return others.filter(l => l.x + l.width / 2 < d.p.x).length;
  }

  function laneInsertX(d) {
    const others = state.doc.lanes.filter(l => l.id !== d.id);
    const i = laneInsertIndex(d);
    if (i === 0) return others.length ? others[0].x : 0;
    const prev = others[i - 1];
    return prev.x + prev.width;
  }

  function setMode(mode) {
    state.mode = mode;
    state.connectFrom = null;
    const hint = $('#mode-hint');
    const text = mode === 'addNode'
      ? '點擊任意泳道放置新節點（Esc 取消）'
      : mode === 'connect'
      ? '先點擊起點節點，再點擊終點節點（Esc 取消）'
      : '';
    hint.hidden = !text;
    hint.textContent = text;
    render();
  }

  function addNodeAt(p) {
    const lane = M.laneAtX(state.doc, p.x);
    if (!lane) return;
    const node = mutate(() => M.addNode(state.doc, {
      label: '新活動 ' + (state.doc.nodes.length + 1),
      type: 'action',
      lane: lane.id,
      cx: p.x,
      cy: Math.max(HEADER + 42, p.y),
    }));
    select('node', node.id);
    render();
    focusField('label');
  }

  function connect(from, to) {
    const e = mutate(() => M.addEdge(state.doc, from, to));
    select('edge', e.id);
    toast('已新增連線');
  }

  function focusField(name) {
    setTimeout(() => {
      const f = document.querySelector(`#props [data-field="${name}"]`);
      if (f) {
        f.focus();
        if (f.select) f.select();
      }
    }, 30);
  }

  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.button !== 1) return;
    svg.focus({ preventScroll: true });
    const t = infoAt(e);
    const p = toDiagram(e);
    const doc = state.doc;

    const nowT = performance.now();
    const ld = state.lastDown;
    const isDouble = ld && nowT - ld.t < 380 && ld.kind === t.kind && ld.id === t.id &&
      (Number.isNaN(t.index) || ld.index === t.index) && Math.hypot(ld.cx - e.clientX, ld.cy - e.clientY) < 7;
    state.lastDown = isDouble ? null : { t: nowT, kind: t.kind, id: t.id, index: t.index, cx: e.clientX, cy: e.clientY };

    if (e.button === 1 || (state.mode === 'select' && e.altKey)) {
      state.drag = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: state.view.x, vy: state.view.y };
      svg.setPointerCapture(e.pointerId);
      render();
      return;
    }

    if (isDouble && state.mode === 'select') {
      if (t.kind === 'wp') {
        const edge = doc.edges.find(x => x.id === t.id);
        if (edge) {
          mutate(() => M.removeWaypoint(doc, edge, t.index));
          toast('已移除多餘轉折控制點');
        }
        return;
      }
      if (t.kind === 'node') { select('node', t.id); focusField('label'); return; }
      if (t.kind === 'edge') { select('edge', t.id); focusField('label'); return; }
      if (t.kind === 'lane-header') { select('lane', t.id); focusField('name'); return; }
      if (t.kind === 'lane-body') { addNodeAt(p); return; }
    }

    if (state.mode === 'addNode') {
      if (t.kind === 'lane-body' || t.kind === 'lane-header') {
        addNodeAt(p);
        setMode('select');
      }
      return;
    }

    if (state.mode === 'connect') {
      if (t.kind === 'node') {
        if (!state.connectFrom) {
          state.connectFrom = t.id;
          $('#mode-hint').textContent = '請點擊終點節點（Esc 取消）';
          render();
        } else {
          const from = state.connectFrom;
          setMode('select');
          connect(from, t.id);
        }
      }
      return;
    }

    switch (t.kind) {
      case 'node': {
        const n = M.nodeById(doc, t.id);
        select('node', t.id);
        state.drag = { type: 'node', id: t.id, dx: p.x - n.x, dy: p.y - n.y, start: p, moved: false, before: snapshot() };
        break;
      }
      case 'connector':
        state.drag = { type: 'connect', from: t.id, p };
        break;
      case 'edge':
      case 'wp':
        select('edge', t.id);
        break;
      case 'seg':
        state.drag = { type: 'seg', id: t.id, index: t.index, start: p, before: snapshot(), info: null };
        break;
      case 'lane-header': {
        const l = M.laneById(doc, t.id);
        select('lane', t.id);
        state.drag = { type: 'lane', id: t.id, start: p, p, grabDx: p.x - l.x, moved: false };
        break;
      }
      case 'lane-left':
      case 'lane-right':
        mutate(() => M.moveLane(doc, t.id, t.kind === 'lane-left' ? -1 : 1));
        select('lane', t.id);
        break;
      case 'lane-resize': {
        const l = M.laneById(doc, t.id);
        state.drag = { type: 'resize', id: t.id, startX: p.x, startW: l.width, before: snapshot(), moved: false };
        break;
      }
      default:
        select(null);
        state.drag = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: state.view.x, vy: state.view.y };
    }
    if (state.drag) svg.setPointerCapture(e.pointerId);
    render();
  });

  svg.addEventListener('pointermove', e => {
    const d = state.drag;
    const p = toDiagram(e);
    const doc = state.doc;
    if (!d) {
      const t = infoAt(e);
      const h = (t.kind === 'node' || t.kind === 'connector') ? t.id : null;
      if (h !== state.hover) { state.hover = h; requestRender(); }
      return;
    }
    switch (d.type) {
      case 'pan':
        state.view.x = d.vx + e.clientX - d.sx;
        state.view.y = d.vy + e.clientY - d.sy;
        applyView();
        break;
      case 'node': {
        if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) < 3) return;
        d.moved = true;
        const n = M.nodeById(doc, d.id);
        let nx = p.x - d.dx;
        const ny = p.y - d.dy;
        state.snapGuideX = null;
        if (!e.shiftKey) {
          const cx = nx + n.width / 2;
          let best = 8;
          for (const ed of doc.edges) {
            const otherId = ed.from === d.id ? ed.to : ed.to === d.id ? ed.from : null;
            if (!otherId || otherId === d.id) continue;
            const o = M.nodeById(doc, otherId);
            const ocx = o.x + o.width / 2;
            if (Math.abs(ocx - cx) < best) {
              best = Math.abs(ocx - cx);
              nx = ocx - n.width / 2;
              state.snapGuideX = ocx;
            }
          }
        }
        M.moveNode(doc, d.id, nx, ny);
        M.syncLanes(doc);
        requestRender();
        break;
      }
      case 'connect': {
        d.p = p;
        const t = infoAt(e);
        d.over = t.kind === 'node' ? t.id : null;
        requestRender();
        break;
      }
      case 'seg': {
        const edge = doc.edges.find(x => x.id === d.id);
        if (!edge) return;
        if (!d.info) {
          if (Math.hypot(p.x - d.start.x, p.y - d.start.y) < 2) return;
          d.info = M.beginSegmentDrag(doc, edge, d.index);
          if (!d.info) return;
        }
        const delta = d.info.axis === 'y' ? p.y - d.start.y : p.x - d.start.x;
        M.dragSegment(edge, d.info, Math.round(d.info.origin + delta));
        M.syncLanes(doc);
        requestRender();
        break;
      }
      case 'lane':
        d.p = p;
        if (Math.abs(p.x - d.start.x) > 4) d.moved = true;
        requestRender();
        break;
      case 'resize':
        d.moved = true;
        M.resizeLane(doc, d.id, d.startW + p.x - d.startX);
        requestRender();
        break;
    }
  });

  function endDrag(e) {
    const d = state.drag;
    if (!d) return;
    state.drag = null;
    state.snapGuideX = null;
    const doc = state.doc;
    switch (d.type) {
      case 'node':
        if (d.moved) commit(d.before);
        break;
      case 'connect': {
        const t = infoAt(e);
        if (t.kind === 'node') connect(d.from, t.id);
        break;
      }
      case 'seg': {
        const edge = doc.edges.find(x => x.id === d.id);
        if (edge && d.info) {
          M.endSegmentDrag(edge, d.info);
          commit(d.before);
        }
        break;
      }
      case 'lane':
        if (d.moved) {
          const ids = doc.lanes.filter(l => l.id !== d.id).map(l => l.id);
          ids.splice(laneInsertIndex(d), 0, d.id);
          if (ids.join('\u0001') !== doc.lanes.map(l => l.id).join('\u0001')) {
            mutate(() => M.reorderLanes(doc, ids));
          }
        }
        break;
      case 'resize':
        if (d.moved) commit(d.before);
        break;
    }
    render();
    refreshPropsValues();
  }

  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('pointerleave', () => {
    if (!state.drag && state.hover) { state.hover = null; requestRender(); }
  });

  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const v = state.view;
    const k = Math.min(3, Math.max(0.15, v.k * Math.exp(-e.deltaY * 0.0015)));
    v.x = mx - (mx - v.x) * k / v.k;
    v.y = my - (my - v.y) * k / v.k;
    v.k = k;
    applyView();
  }, { passive: false });

  $('#btn-zoom-in').addEventListener('click', () => { state.view.k = Math.min(3, state.view.k * 1.15); applyView(); });
  $('#btn-zoom-out').addEventListener('click', () => { state.view.k = Math.max(0.15, state.view.k / 1.15); applyView(); });
  $('#btn-fit').addEventListener('click', fit);

  window.addEventListener('keydown', e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (typing) return;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (e.key === 'Escape' || e.key.toLowerCase() === 'v') { setMode('select'); return; }
    if (e.key.toLowerCase() === 'n') { setMode('addNode'); return; }
    if (e.key.toLowerCase() === 'e') { setMode('connect'); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); return; }
    if (state.sel && state.sel.kind === 'node' && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const n = M.nodeById(state.doc, state.sel.id);
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      mutate(() => M.moveNode(state.doc, n.id, n.x + dx, n.y + dy));
    }
  });

  function deleteSelection() {
    const s = state.sel;
    if (!s) return;
    const doc = state.doc;
    if (s.kind === 'node') mutate(() => M.deleteNode(doc, s.id));
    else if (s.kind === 'edge') mutate(() => M.deleteEdge(doc, s.id));
    else if (s.kind === 'lane') {
      const count = doc.nodes.filter(n => n.lane === s.id).length;
      if (doc.lanes.length <= 1) { toast('至少需要保留一條泳道'); return; }
      if (count && !confirm(`此泳道包含 ${count} 個節點，刪除泳道將一併移除其節點與相連箭頭。確定刪除？`)) return;
      mutate(() => M.deleteLane(doc, s.id));
    }
    select(null);
    render();
  }

  // ------------------------------------------------ lane order sidebar --
  function renderLaneOrderList() {
    const ol = $('#lane-order-list');
    if (!ol || !state.doc) return;
    const lanes = M.sortedLanes(state.doc);
    ol.innerHTML = lanes.map((l, i) => {
      const cnt = state.doc.nodes.filter(n => n.lane === l.id).length;
      return `<li>
        <span><b>${esc(l.name)}</b> <span class="muted">(${cnt})</span></span>
        <span class="lane-order-btns">
          <button type="button" data-lane-move="-1" data-lane-id="${esc(l.id)}" ${i === 0 ? 'disabled' : ''} title="前移泳道">↑</button>
          <button type="button" data-lane-move="1" data-lane-id="${esc(l.id)}" ${i === lanes.length - 1 ? 'disabled' : ''} title="後移泳道">↓</button>
        </span>
      </li>`;
    }).join('');
  }

  $('#lane-order-list').addEventListener('click', e => {
    const btn = e.target.closest('button[data-lane-move]');
    if (!btn) return;
    const id = btn.dataset.laneId;
    const delta = Number(btn.dataset.laneMove);
    mutate(() => M.moveLane(state.doc, id, delta));
  });

  // ------------------------------------------------------ properties --
  const TYPES = [
    ['action', '活動 Action（矩形）'],
    ['initial', '起始 Initial'],
    ['final', '結束 Final'],
    ['decision', '決策 Decision（菱形）'],
    ['merge', '合併 Merge（菱形）'],
    ['fork', '平行分叉 Fork'],
    ['join', '平行匯合 Join'],
  ];
  let fieldBefore = null;

  function renderProps() {
    const box = $('#props');
    const s = state.sel, doc = state.doc;
    if (!doc) return;
    let h = '';
    if (!s) {
      h = `<h2>選取項目屬性</h2><p class="muted small">點擊畫布上的節點、箭頭連線或泳道標題以檢視或修改屬性。</p>`;
    } else if (s.kind === 'node') {
      const n = M.nodeById(doc, s.id);
      if (!n) { state.sel = null; renderProps(); return; }
      const ins = doc.edges.filter(e => e.to === n.id).length;
      const outs = doc.edges.filter(e => e.from === n.id).length;
      h = `<h2>節點 · ${esc(n.id)}</h2>
        <div class="row"><label>文字</label><textarea data-field="label" rows="2">${esc(n.label)}</textarea></div>
        <div class="row"><label>類型</label><select data-field="type">${TYPES.map(([v, t]) => `<option value="${v}" ${n.type === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
        <div class="row"><label>泳道</label><select data-field="lane">${doc.lanes.map(l => `<option value="${esc(l.id)}" ${n.lane === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
        <div class="row"><label>X / Y</label><div style="display:flex;gap:4px"><input type="number" data-field="x" value="${r1(n.x)}"><input type="number" data-field="y" value="${r1(n.y)}"></div></div>
        <div class="row"><label>寬 / 高</label><div style="display:flex;gap:4px"><input type="number" data-field="width" min="16" value="${r1(n.width)}"><input type="number" data-field="height" min="8" value="${r1(n.height)}"></div></div>
        <div class="muted small">進入 ${ins} 條 · 離開 ${outs} 條連線</div>
        <div class="btn-row"><button data-cmd="connect-from">從此連線</button><button data-cmd="autosize">自動大小</button><button class="danger" data-cmd="delete">刪除節點</button></div>`;
    } else if (s.kind === 'edge') {
      const e = doc.edges.find(x => x.id === s.id);
      if (!e) { state.sel = null; renderProps(); return; }
      const a = M.nodeById(doc, e.from), b = M.nodeById(doc, e.to);
      h = `<h2>連線 · ${esc(e.id)}</h2>
        <div class="row"><label>方向</label><span class="small">${esc(a ? a.label || a.id : e.from)} → ${esc(b ? b.label || b.id : e.to)}</span></div>
        <div class="row"><label>標籤</label><input type="text" data-field="label" value="${esc(e.label || '')}" placeholder="例如 [yes]"></div>
        <div class="row"><label>控制點</label><span class="small">${e.manual ? '手動鎖定' : '自動避障'}（${(e.waypoints || []).length} 個控制點）</span></div>
        <label class="check-row"><input type="checkbox" data-field="isBackEdge" ${e.isBackEdge ? 'checked' : ''}> 迴圈／回邊虛線樣式（Loop Back-Edge）</label>
        <div class="btn-row"><button data-cmd="reset-edge">重設自動路徑</button><button data-cmd="reverse-edge">反轉方向</button><button class="danger" data-cmd="delete">刪除連線</button></div>`;
    } else if (s.kind === 'lane') {
      const l = M.laneById(doc, s.id);
      if (!l) { state.sel = null; renderProps(); return; }
      const count = doc.nodes.filter(n => n.lane === l.id).length;
      h = `<h2>泳道 · ${esc(l.id)}</h2>
        <div class="row"><label>名稱</label><input type="text" data-field="name" value="${esc(l.name)}"></div>
        <div class="row"><label>寬度</label><input type="number" data-field="width" min="${M.minLaneWidth(doc, l.id)}" value="${r1(l.width)}"></div>
        <div class="row"><label>排序</label><span class="small">第 ${l.order + 1} / ${doc.lanes.length} 條 · ${count} 個節點</span></div>
        <div class="btn-row"><button data-cmd="lane-left">◀ 左移</button><button data-cmd="lane-right">右移 ▶</button><button class="danger" data-cmd="delete">刪除泳道</button></div>`;
    }
    box.innerHTML = h;
  }

  function refreshPropsValues() {
    const s = state.sel;
    if (!s || !state.doc) return;
    const obj = s.kind === 'node' ? M.nodeById(state.doc, s.id) : s.kind === 'lane' ? M.laneById(state.doc, s.id) : null;
    if (!obj && s.kind !== 'edge') { validateSelection(); renderProps(); return; }
    if (!obj) return;
    document.querySelectorAll('#props input[type=number]').forEach(inp => {
      if (document.activeElement === inp) return;
      const v = obj[inp.dataset.field];
      if (Number.isFinite(v)) inp.value = r1(v);
    });
  }

  const propsBox = $('#props');
  propsBox.addEventListener('focusin', () => { fieldBefore = snapshot(); });
  propsBox.addEventListener('input', e => {
    const f = e.target.dataset.field;
    const s = state.sel;
    if (!f || !s) return;
    if (s.kind === 'node' && f === 'label') { M.updateNode(state.doc, s.id, { label: e.target.value }); afterChange(); }
    if (s.kind === 'edge' && f === 'label') {
      const ed = state.doc.edges.find(x => x.id === s.id);
      if (ed) { ed.label = e.target.value || undefined; requestRender(); }
    }
    if (s.kind === 'lane' && f === 'name') {
      const l = M.laneById(state.doc, s.id);
      if (l) { l.name = e.target.value; requestRender(); renderLaneOrderList(); }
    }
  });

  propsBox.addEventListener('change', e => {
    const f = e.target.dataset.field;
    const s = state.sel;
    if (!f || !s) return;
    const doc = state.doc;
    const before = fieldBefore || snapshot();
    const val = e.target.value;
    if (s.kind === 'node') {
      const n = M.nodeById(doc, s.id);
      if (f === 'x' || f === 'y') M.moveNode(doc, s.id, f === 'x' ? +val : n.x, f === 'y' ? +val : n.y);
      else if (f === 'width' || f === 'height') { n[f] = Math.max(8, +val || n[f]); M.updateEdgesForNode(doc, s.id); }
      else M.updateNode(doc, s.id, { [f]: val });
    } else if (s.kind === 'edge') {
      const ed = doc.edges.find(x => x.id === s.id);
      if (f === 'label') { if (val) ed.label = val; else delete ed.label; }
      else if (f === 'isBackEdge') { ed.isBackEdge = e.target.checked; }
    } else if (s.kind === 'lane') {
      if (f === 'name') M.laneById(doc, s.id).name = val || '(unnamed)';
      if (f === 'width') M.resizeLane(doc, s.id, +val);
    }
    commit(before);
    fieldBefore = snapshot();
    if (f === 'type' || f === 'lane') renderProps();
  });

  propsBox.addEventListener('click', e => {
    const cmd = e.target.dataset && e.target.dataset.cmd;
    const s = state.sel;
    if (!cmd || !s) return;
    const doc = state.doc;
    switch (cmd) {
      case 'delete': deleteSelection(); break;
      case 'connect-from':
        setMode('connect');
        state.connectFrom = s.id;
        $('#mode-hint').textContent = '請點擊終點節點（Esc 取消）';
        render();
        break;
      case 'autosize':
        mutate(() => {
          const n = M.nodeById(doc, s.id);
          delete n.width; delete n.height;
          M.updateNode(doc, s.id, { type: n.type });
        });
        renderProps();
        break;
      case 'reset-edge':
        mutate(() => M.resetEdge(doc, doc.edges.find(x => x.id === s.id)));
        renderProps();
        break;
      case 'reverse-edge':
        mutate(() => {
          const ed = doc.edges.find(x => x.id === s.id);
          const t = ed.from; ed.from = ed.to; ed.to = t;
          M.resetEdge(doc, ed);
        });
        renderProps();
        break;
      case 'lane-left':
      case 'lane-right':
        mutate(() => M.moveLane(doc, s.id, cmd === 'lane-left' ? -1 : 1));
        renderProps();
        break;
    }
  });

  // ---------------------------------------------------------- metrics --
  let metricsTimer = 0;
  function scheduleMetrics() {
    clearTimeout(metricsTimer);
    metricsTimer = setTimeout(renderMetrics, 90);
  }

  function renderMetrics() {
    const doc = state.doc;
    if (!doc) return;
    const m = AL.computeMetrics(doc, shapeMode());
    const a = doc.meta.autoMetrics;
    const rows = [
      ['箭頭交叉數', 'crossings', 'lower'],
      ['共線重疊數', 'collinearOverlaps', 'zero'],
      ['箭頭穿過節點', 'edgeNodeIntersections', 'zero'],
      ['節點重疊數', 'nodeOverlaps', 'zero'],
      ['節點超出泳道', 'nodesOutsideLane', 'zero'],
      ['迴圈向上箭頭', 'upwardEdges', 'info'],
      ['總彎折數', 'bends', 'lower'],
      ['總線長 (px)', 'totalEdgeLength', 'lower'],
      ['跨泳道距離', 'laneSpan', 'lower'],
    ];
    const n = doc.meta.naiveMetrics;
    const head = t => `<td class="auto muted small">${t}</td>`;
    let h = `<tr><td></td>${n ? head('未最佳化') : ''}${a ? head('自動排版') : ''}<td class="cur muted small" style="font-weight:400">目前</td></tr>`;
    for (const [label, key, rule] of rows) {
      const cls = rule === 'zero' && m[key] > 0
        ? 'bad'
        : (rule === 'lower' && a && m[key] < a[key])
        ? 'good'
        : (rule === 'lower' && a && m[key] > a[key] && key === 'crossings')
        ? 'bad'
        : '';
      const cell = v => `<td class="auto muted">${(v ?? '-').toLocaleString()}</td>`;
      h += `<tr class="${cls}"><td>${label}</td>${n ? cell(n[key]) : ''}${a ? cell(a[key]) : ''}<td class="cur">${m[key].toLocaleString()}</td></tr>`;
    }
    h += `<tr><td>節點 / 連線 / 泳道</td>${n ? '<td></td>' : ''}${a ? '<td></td>' : ''}<td class="cur">${m.nodes} / ${m.edges} / ${m.lanes}</td></tr>`;
    $('#metrics').innerHTML = h;

    const L = doc.meta.lastAutoLayout;
    const laneName = id => { const l = M.laneById(doc, id); return l ? l.name : id; };
    $('#layout-info').innerHTML = L
      ? `<b>演算法報告</b>：${L.layers} 層 · ${L.dummyNodes} 個虛擬節點 · ${L.reversedEdges} 條迴圈邊<br>` +
        `模式 <b>${esc(L.mode || 'balanced')}</b> · 搜尋 (${esc(L.laneSearch)}) 評估 ${L.candidatesEvaluated} 組泳道排列，耗時 <b>${L.timeMs} ms</b><br>` +
        (L.crossingsRemovedByRouting ? `交叉感知重繞再消除 <b>${L.crossingsRemovedByRouting}</b> 個交叉<br>` : '') +
        `輸入泳道：${L.laneOrderInput.map(laneName).map(esc).join(' → ')}<br>` +
        `最佳泳道：<b>${L.laneOrder.map(laneName).map(esc).join(' → ')}</b>`
      : '由外部存檔座標直接還原（未執行重新排版）。';
  }

  function updateStatus() {
    const doc = state.doc;
    if (!doc) return;
    const stateKey = doc.meta.layoutState || 'auto';
    const labelMap = {
      auto: ['自動排版', 'auto'],
      modified: ['已手動調整', 'modified'],
      restored: ['由存檔還原', 'restored'],
    };
    const [pillText, pillCls] = labelMap[stateKey] || ['自動排版', 'auto'];
    const pill = $('#status-pill');
    pill.textContent = pillText;
    pill.className = 'status-pill ' + pillCls;
    $('#doc-status').textContent = state.dirty ? '尚有未儲存的變更（Ctrl+S 儲存）' : '所有變更已儲存';
    if (document.activeElement !== $('#doc-name')) $('#doc-name').value = state.name;
    document.title = `${state.dirty ? '• ' : ''}${state.name} — Activity Diagram Studio`;
  }

  // --------------------------------------------------- file operations --
  function layoutOptions() {
    return {
      laneOrder: $('#opt-lanes').checked ? 'optimize' : 'keep',
      mode: $('#opt-mode') ? $('#opt-mode').value : 'balanced',
      shapeMode: $('#opt-uml').checked ? 'uml' : 'rect',
    };
  }

  function confirmDiscard() {
    return !state.dirty || confirm('目前有未儲存的變更，確定要放棄並載入新圖嗎？');
  }

  function loadInput(data, name, quiet) {
    let res;
    try {
      res = M.prepare(data, layoutOptions());
    } catch (err) {
      toast('無法載入：' + err.message, 5000);
      return false;
    }
    state.doc = res.doc;
    state.name = name || (res.doc.meta && res.doc.meta.name) || 'untitled';
    state.undo = [];
    state.redo = [];
    state.sel = null;
    state.mode = 'select';
    state.dirty = res.mode !== 'restored';
    $('#opt-uml').checked = shapeMode() !== 'rect';
    if (res.mode === 'auto') {
      res.doc.meta.autoMetrics = AL.computeMetrics(res.doc, shapeMode());
    }
    renderProps();
    afterChange();
    fit();
    if (!quiet) {
      const msg = {
        restored: '已完整還原儲存的排版（未重新自動排版）',
        partial: '已保留既有座標，並自動安置新節點',
        auto: `無座標邏輯資料 → 已執行智慧初始排版（${res.doc.meta.lastAutoLayout ? res.doc.meta.lastAutoLayout.timeMs + ' ms' : ''}）`,
      }[res.mode];
      toast(msg + (res.warnings.length ? `；含 ${res.warnings.length} 則相容性提示` : ''), 4200);
    }
    if (res.warnings.length) console.warn('Import warnings:\n' + res.warnings.join('\n'));
    return true;
  }

  async function save() {
    const name = ST.safeName($('#doc-name').value || state.name);
    state.name = name;
    state.doc.meta.name = name;
    try {
      const res = await ST.save(name, M.serialize(state.doc));
      state.dirty = false;
      updateStatus();
      toast(`已儲存「${res.name}」至 ${res.where.join(' ＋ ')}`);
    } catch (err) {
      toast(err.message, 5000);
    }
  }

  async function openDialog() {
    const dlg = $('#open-dialog');
    const ul = $('#saved-list');
    ul.innerHTML = '<li class="muted">讀取中…</li>';
    dlg.showModal();
    const items = await ST.list();
    ul.innerHTML = items.length
      ? items.map(it => `<li>
          <div><b>${esc(it.name)}</b><div class="src">${it.sources.map(s => s === 'server' ? '伺服器檔案' : '瀏覽器 localStorage').join(' ＋ ')} · ${esc(it.savedAt ? new Date(it.savedAt).toLocaleString() : '')}</div></div>
          <span><button type="button" data-open="${esc(it.name)}" class="primary">開啟</button> <button type="button" data-del="${esc(it.name)}" class="danger-text">刪除</button></span>
        </li>`).join('')
      : '<li class="muted">目前尚無儲存紀錄。調整圖形後按「儲存 (Ctrl+S)」即可保存排版。</li>';
  }

  $('#saved-list').addEventListener('click', async e => {
    const o = e.target.dataset.open, d = e.target.dataset.del;
    if (o) {
      if (!confirmDiscard()) return;
      try {
        loadInput(await ST.load(o), o);
        $('#open-dialog').close();
        $('#sample-select').value = '';
      } catch (err) { toast(err.message); }
    } else if (d && confirm(`確定刪除已儲存的「${d}」？`)) {
      await ST.remove(d);
      openDialog();
    }
  });

  $('#file-input').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || !confirmDiscard()) return;
    try {
      const data = JSON.parse(await f.text());
      loadInput(data, ST.safeName(f.name.replace(/\.json$/i, '')));
      $('#sample-select').value = '';
    } catch (err) {
      toast('JSON 解析失敗：' + err.message, 5000);
    }
  });

  // Paste JSON modal
  const pasteDlg = $('#paste-dialog');
  const pasteArea = $('#paste-textarea');
  function openPasteDialog() {
    if (!pasteArea.value.trim()) {
      pasteArea.value = JSON.stringify({
        lanes: [{ id: 'sales', name: 'Sales' }, { id: 'warehouse', name: 'Warehouse' }, { id: 'customer', name: 'Customer' }],
        nodes: [
          { id: 'n1', lane: 'customer', label: '下單' },
          { id: 'n2', lane: 'sales', label: '確認庫存', type: 'decision' },
          { id: 'n3', lane: 'warehouse', label: '揀貨出貨' },
          { id: 'n4', lane: 'customer', label: '簽收商品' },
        ],
        edges: [
          { from: 'n1', to: 'n2' },
          { from: 'n2', to: 'n3', label: '[有貨]' },
          { from: 'n3', to: 'n4' },
        ],
      }, null, 2);
    }
    pasteDlg.showModal();
  }
  $('#btn-close-paste').addEventListener('click', () => pasteDlg.close());
  $('#btn-cancel-paste').addEventListener('click', () => pasteDlg.close());
  $('#btn-fill-spec-demo').addEventListener('click', () => {
    pasteArea.value = JSON.stringify({
      nodes: [
        { id: 'N1', lane: 'L1', label: 'Activity N1', x: 50, y: 120 },
        { id: 'N2', lane: 'L2', label: 'Activity N2', x: 270, y: 240 },
      ],
      edges: [
        { id: 'E1', from: 'N1', to: 'N2', waypoints: [{ x: 107, y: 200 }, { x: 327, y: 200 }] },
      ],
      lanes: [
        { id: 'L1', name: 'Lane 1', order: 0 },
        { id: 'L2', name: 'Lane 2', order: 1 },
      ],
    }, null, 2);
  });
  $('#btn-confirm-paste').addEventListener('click', () => {
    if (!confirmDiscard()) return;
    try {
      const parsed = JSON.parse(pasteArea.value);
      pasteDlg.close();
      loadInput(parsed, parsed.name || parsed.id || 'imported-json');
      $('#sample-select').value = '';
    } catch (err) {
      toast('JSON 語法錯誤：' + err.message, 4500);
    }
  });

  function runAutoLayout() {
    if (state.doc.meta.layoutState === 'modified' && !confirm('重新執行自動排版會覆蓋目前的手動調整（仍可按 Ctrl+Z 復原）。確定繼續？')) return;
    let info;
    mutate(() => {
      info = M.autoLayout(state.doc, layoutOptions());
      state.doc.meta.autoMetrics = AL.computeMetrics(state.doc, shapeMode());
    }, { keepState: true });
    fit();
    const m = state.doc.meta.autoMetrics;
    toast(`智慧排版完成：${m.crossings} 個交叉 · ${info.layers} 層 · 評估 ${info.candidatesEvaluated} 組泳道順序（${info.timeMs} ms）`, 4500);
  }

  // ------------------------------------------------------------ toolbar --
  document.querySelector('.toolbar').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    switch (b.dataset.action) {
      case 'random': {
        if (!confirmDiscard()) return;
        const seed = Math.floor(Math.random() * 100000);
        const d = SAMPLES.randomDiagram({ nodes: 30, edges: 40, lanes: 4, loops: 2, seed });
        loadInput(d, d.name);
        $('#sample-select').value = '';
        break;
      }
      case 'auto-layout': runAutoLayout(); break;
      case 'mode-select': setMode('select'); break;
      case 'mode-add-node': setMode(state.mode === 'addNode' ? 'select' : 'addNode'); break;
      case 'mode-connect': setMode(state.mode === 'connect' ? 'select' : 'connect'); break;
      case 'add-lane': {
        const l = mutate(() => M.addLane(state.doc, '泳道 ' + (state.doc.lanes.length + 1)));
        select('lane', l.id);
        render();
        focusField('name');
        break;
      }
      case 'delete': deleteSelection(); break;
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'save': save(); break;
      case 'open': openDialog(); break;
      case 'import': $('#file-input').click(); break;
      case 'paste-json': openPasteDialog(); break;
      case 'export-json':
        download(ST.safeName(state.name) + '.json', JSON.stringify(M.serialize(state.doc), null, 2), 'application/json');
        break;
      case 'export-svg': exportSVG(); break;
    }
  });

  $('#opt-uml').addEventListener('change', () => {
    if (!state.doc) return;
    mutate(() => M.setShapeMode(state.doc, $('#opt-uml').checked ? 'uml' : 'rect'), { keepState: true });
  });

  const sampleSel = $('#sample-select');
  sampleSel.innerHTML = '<option value="">— 選擇範例 —</option>' +
    SAMPLES.list.map(s => `<option value="${esc(s.name)}">${esc(s.title)}</option>`).join('');
  sampleSel.addEventListener('change', () => {
    if (!sampleSel.value) return;
    if (!confirmDiscard()) { sampleSel.value = ''; return; }
    loadInput(SAMPLES.get(sampleSel.value), sampleSel.value);
  });

  $('#doc-name').addEventListener('change', e => {
    state.name = ST.safeName(e.target.value);
    state.dirty = true;
    updateStatus();
  });

  window.addEventListener('beforeunload', e => {
    if (state.dirty) { e.preventDefault(); e.returnValue = ''; }
  });
  window.addEventListener('resize', () => requestRender());

  // ------------------------------------------------------------ startup --
  (async function start() {
    const params = new URLSearchParams(location.search);
    const sampleParam = params.get('sample');
    if (sampleParam) {
      sampleSel.value = sampleParam;
      loadInput(SAMPLES.get(sampleParam), sampleParam);
      return;
    }
    const savedName = params.get('doc') || ST.lastName();
    if (savedName) {
      try {
        if (loadInput(await ST.load(savedName), savedName)) return;
      } catch (e) { /* fall through to default sample */ }
    }
    sampleSel.value = 'order-fulfilment';
    loadInput(SAMPLES.get('order-fulfilment'), 'order-fulfilment');
  }());

  window.__editor = { state, render, loadInput, save, M, AL, SAMPLES };
}());
