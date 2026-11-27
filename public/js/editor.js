/*
 * Interactive Activity Diagram editor (SVG, no dependencies).
 * All document changes go through ActivityModel; this file is UI only.
 */
(function () {
  'use strict';
  const AL = window.ActivityLayout, M = window.ActivityModel, SAMPLES = window.ActivitySamples, ST = window.ActivityStorage;
  const HEADER = AL.DEFAULTS.laneHeaderHeight;
  const $ = sel => document.querySelector(sel);
  const svg = $('#canvas');

  const state = {
    doc: null, name: 'untitled',
    sel: null,               // {kind: 'node'|'edge'|'lane', id}
    mode: 'select',          // 'select' | 'addNode' | 'connect'
    connectFrom: null,
    view: { x: 30, y: 20, k: 1 },
    undo: [], redo: [], dirty: false,
    drag: null, hover: null, lastDown: null,
  };

  // ------------------------------------------------------------ utils --
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const r1 = v => Math.round(v * 10) / 10;
  const snapshot = () => JSON.stringify(state.doc);
  let toastTimer = 0;
  function toast(msg, ms) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms || 3200);
  }
  function selected(kind, id) { return state.sel && state.sel.kind === kind && state.sel.id === id; }
  function select(kind, id) {
    const next = kind ? { kind, id } : null;
    const changed = JSON.stringify(next) !== JSON.stringify(state.sel);
    state.sel = next;
    if (changed) renderProps();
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
    validateSelection(); afterChange(); renderProps();
  }
  function redo() {
    if (!state.redo.length) return;
    state.undo.push(snapshot());
    state.doc = JSON.parse(state.redo.pop());
    state.dirty = true;
    validateSelection(); afterChange(); renderProps();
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
    updateStatus();
    refreshPropsValues();
  }

  // ------------------------------------------------------------ render --
  let renderQueued = false;
  function requestRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  const MARKERS = `<defs>
    <marker id="arr" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,1 L10,5 L0,9 z" fill="#3a4250"/></marker>
    <marker id="arr-man" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,1 L10,5 L0,9 z" fill="#5a3fb0"/></marker>
    <marker id="arr-sel" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,1 L10,5 L0,9 z" fill="#ff8a00"/></marker>
  </defs>`;

  function laneMarkup(doc, clean) {
    const lanes = doc.lanes;
    const H = lanes.length ? lanes[0].height : 400;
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
      const maxChars = Math.max(4, Math.floor((l.width - 60) / 8));
      const name = l.name.length > maxChars ? l.name.slice(0, maxChars - 1) + '…' : l.name;
      s += `<text class="lane-title" x="${l.x + l.width / 2}" y="${HEADER / 2 + 5}" text-anchor="middle">${esc(name)}</text>`;
      if (!clean) {
        if (i > 0) s += `<g class="lane-btn" data-kind="lane-left" data-id="${esc(l.id)}"><title>左移泳道</title><rect x="${l.x + 3}" y="10" width="20" height="24"/><text x="${l.x + 13}" y="26" text-anchor="middle">◀</text></g>`;
        if (i < lanes.length - 1) s += `<g class="lane-btn" data-kind="lane-right" data-id="${esc(l.id)}"><title>右移泳道</title><rect x="${l.x + l.width - 23}" y="10" width="20" height="24"/><text x="${l.x + l.width - 13}" y="26" text-anchor="middle">▶</text></g>`;
      }
    });
    // resize handles last, so the next lane's body does not cover them
    if (!clean) lanes.forEach(l => {
      s += `<rect class="lane-resize" data-kind="lane-resize" data-id="${esc(l.id)}" x="${l.x + l.width - 4}" y="0" width="8" height="${H}"><title>拖曳調整泳道寬度</title></rect>`;
    });
    if (!clean && d && d.type === 'lane' && d.moved) {
      const l = M.laneById(doc, d.id);
      s += `<rect class="lane-ghost" x="${d.p.x - d.grabDx}" y="0" width="${l.width}" height="${H}"/>`;
      const ix = laneInsertX(d);
      s += `<line class="lane-insert" x1="${ix}" y1="0" x2="${ix}" y2="${H}"/>`;
    }
    return s;
  }

  function edgeLabelPos(pts) {
    const a = pts[0], b = pts[1] || a;
    if (Math.abs(a.x - b.x) < 0.5) return { x: a.x + 5, y: b.y > a.y ? a.y + 15 : a.y - 6, anchor: 'start' };
    return { x: a.x + (b.x > a.x ? 6 : -6), y: a.y + 14, anchor: b.x > a.x ? 'start' : 'end' };
  }

  function edgeMarkup(doc, clean) {
    let s = '';
    for (const e of doc.edges) {
      const pts = M.edgePoints(doc, e);
      if (pts.length < 2) continue;
      const sel = !clean && selected('edge', e.id);
      const d = 'M' + pts.map(p => `${r1(p.x)} ${r1(p.y)}`).join(' L');
      const marker = sel ? 'arr-sel' : e.manual ? 'arr-man' : 'arr';
      s += `<g class="edge ${sel ? 'selected' : ''}" data-kind="edge" data-id="${esc(e.id)}">`;
      if (!clean) s += `<path class="edge-hit" d="${d}"/>`;
      s += `<path class="edge-line ${e.manual ? 'manual' : ''}" d="${d}" marker-end="url(#${marker})"/>`;
      if (e.label) {
        const lp = edgeLabelPos(pts);
        s += `<text class="edge-label" x="${r1(lp.x)}" y="${r1(lp.y)}" text-anchor="${lp.anchor}">${esc(e.label)}</text>`;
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
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i], b = pts[i + 1];
          const len = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
          if (len < 8) continue;
          const h = Math.abs(a.y - b.y) < 0.5;
          const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          s += `<rect class="seg-handle ${h ? 'h' : 'v'}" data-kind="seg" data-id="${esc(e.id)}" data-index="${i}" x="${mx - 5}" y="${my - 5}" width="10" height="10"><title>${h ? '上下' : '左右'}拖曳移動此段</title></rect>`;
        }
      }
    }
    const d = state.drag;
    if (d && d.type === 'connect' && d.p) {
      const n = M.nodeById(doc, d.from);
      if (n) s += `<line class="rubber" x1="${n.x + n.width / 2}" y1="${n.y + n.height}" x2="${d.p.x}" y2="${d.p.y}"/>`;
    }
    return s;
  }

  function nodeMarkup(doc, clean) {
    let s = '';
    const d = state.drag;
    const connectOver = d && d.type === 'connect' ? d.over : null;
    for (const n of doc.nodes) {
      const sel = !clean && (selected('node', n.id) || state.connectFrom === n.id);
      const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
      const shape = AL.shapeOf(n.type);
      const cls = `node ${sel ? 'selected' : ''} ${!clean && connectOver === n.id ? 'connect-target' : ''}`;
      s += `<g class="${cls}" data-kind="node" data-id="${esc(n.id)}"><title>${esc(n.label || n.type)}</title>`;
      if (shape === 'circle') {
        const r = n.width / 2;
        if (n.type === 'final') s += `<circle class="shape-ring" cx="${cx}" cy="${cy}" r="${r - 1}"/><circle class="shape-dark" cx="${cx}" cy="${cy}" r="${r - 7}"/>`;
        else s += `<circle class="shape-dark" cx="${cx}" cy="${cy}" r="${r}"/>`;
        if (n.label) s += `<text class="side-label" x="${n.x + n.width + 4}" y="${n.y + 8}">${esc(n.label)}</text>`;
      } else if (shape === 'diamond') {
        s += `<polygon class="shape-diamond" points="${cx},${n.y} ${n.x + n.width},${cy} ${cx},${n.y + n.height} ${n.x},${cy}"/>`;
        if (n.label) {
          if (AL.textWidth(n.label) <= n.width * 0.55) s += `<text x="${cx}" y="${cy + 4.5}" text-anchor="middle" font-size="12">${esc(n.label)}</text>`;
          else s += `<text class="side-label" x="${n.x + n.width * 0.72 + 2}" y="${n.y + 8}">${esc(n.label)}</text>`;
        }
      } else if (shape === 'bar') {
        s += `<rect class="shape-dark" x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="2"/>`;
        s += `<rect x="${n.x}" y="${n.y - 6}" width="${n.width}" height="${n.height + 12}" fill="transparent"/>`;
        if (n.label) s += `<text class="side-label" x="${n.x + n.width + 4}" y="${n.y + 9}">${esc(n.label)}</text>`;
      } else {
        s += `<rect class="shape-rect" x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="10"/>`;
        const lines = AL.wrapLabel(n.label, n.width - 20);
        lines.forEach((ln, i) => {
          s += `<text x="${cx}" y="${r1(cy + (i - (lines.length - 1) / 2) * AL.LINE_HEIGHT + 4.5)}" text-anchor="middle">${esc(ln)}</text>`;
        });
      }
      s += '</g>';
      const showConnector = !clean && !d && state.mode !== 'addNode' && (state.hover === n.id || selected('node', n.id));
      if (showConnector) s += `<circle class="connector" data-kind="connector" data-id="${esc(n.id)}" cx="${cx}" cy="${n.y + n.height + 7}" r="6"><title>拖曳到另一個節點以新增連線</title></circle>`;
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
    const rect = svg.getBoundingClientRect();
    const W = doc.lanes.reduce((s, l) => s + l.width, 0) || 400;
    const H = doc.lanes.length ? doc.lanes[0].height : 400;
    const k = Math.max(0.2, Math.min(1.25, (rect.width - 40) / W, (rect.height - 40) / H));
    state.view = { k, x: Math.max(20, (rect.width - W * k) / 2), y: 20 };
    render();
  }

  // ----------------------------------------------------------- export --
  const EXPORT_STYLE = `
    text{font-family:system-ui,"Noto Sans TC",sans-serif;font-size:13px}
    .lane-body{stroke:#a9b3c1}.lane-body.even{fill:#fff}.lane-body.odd{fill:#f6f8fb}
    .lane-header{fill:#e3e9f2;stroke:#a9b3c1}.lane-title{font-weight:600;font-size:14px}
    .edge-line{fill:none;stroke:#3a4250;stroke-width:1.4}.edge-line.manual{stroke:#5a3fb0}
    .edge-label{font-size:11px;fill:#4b5563;paint-order:stroke;stroke:#fff;stroke-width:3px}
    .shape-rect{fill:#e9f1ff;stroke:#3a6fc4;stroke-width:1.5}.shape-diamond{fill:#fff8e1;stroke:#a07800;stroke-width:1.5}
    .shape-dark{fill:#222}.shape-ring{fill:#fff;stroke:#222;stroke-width:2}.side-label{font-size:11px;fill:#374151}`;
  function exportSVG() {
    const doc = state.doc;
    const W = doc.lanes.reduce((s, l) => s + l.width, 0);
    const H = doc.lanes.length ? doc.lanes[0].height : 400;
    const body = `<g>${laneMarkup(doc, true)}</g><g>${edgeMarkup(doc, true)}</g><g>${nodeMarkup(doc, true)}</g>`;
    const text = `<svg xmlns="http://www.w3.org/2000/svg" width="${W + 2}" height="${H + 2}" viewBox="-1 -1 ${W + 2} ${H + 2}"><style>${EXPORT_STYLE}</style>${MARKERS}${body}</svg>`;
    download(ST.safeName(state.name) + '.svg', text, 'image/svg+xml');
  }
  function download(filename, text, type) {
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ------------------------------------------------------ interaction --
  function toDiagram(e) {
    const r = svg.getBoundingClientRect();
    return { x: (e.clientX - r.left - state.view.x) / state.view.k, y: (e.clientY - r.top - state.view.y) / state.view.k };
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
    const text = mode === 'addNode' ? '點擊泳道放置新節點（Esc 取消）' : mode === 'connect' ? '點擊起點節點，再點擊終點節點（Esc 取消）' : '';
    hint.hidden = !text; hint.textContent = text;
    render();
  }

  function addNodeAt(p) {
    const lane = M.laneAtX(state.doc, p.x);
    if (!lane) return;
    const node = mutate(() => M.addNode(state.doc, { label: '新活動', type: 'action', lane: lane.id, cx: p.x, cy: Math.max(HEADER + 40, p.y) }));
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
      if (f) { f.focus(); if (f.select) f.select(); }
    }, 30);
  }

  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.button !== 1) return;
    svg.focus({ preventScroll: true });
    const t = infoAt(e);
    const p = toDiagram(e);
    const doc = state.doc;
    // double click detection (the DOM is re-rendered between clicks)
    const nowT = performance.now();
    const ld = state.lastDown;
    const isDouble = ld && nowT - ld.t < 380 && ld.kind === t.kind && ld.id === t.id && Math.hypot(ld.cx - e.clientX, ld.cy - e.clientY) < 6;
    state.lastDown = isDouble ? null : { t: nowT, kind: t.kind, id: t.id, cx: e.clientX, cy: e.clientY };

    if (e.button === 1 || (state.mode === 'select' && e.altKey)) {
      state.drag = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: state.view.x, vy: state.view.y };
      svg.setPointerCapture(e.pointerId);
      render();
      return;
    }
    if (isDouble && state.mode === 'select') {
      if (t.kind === 'node') { select('node', t.id); focusField('label'); return; }
      if (t.kind === 'edge') { select('edge', t.id); focusField('label'); return; }
      if (t.kind === 'lane-header') { select('lane', t.id); focusField('name'); return; }
      if (t.kind === 'lane-body') { addNodeAt(p); return; }
    }
    if (state.mode === 'addNode') {
      if (t.kind === 'lane-body' || t.kind === 'lane-header') { addNodeAt(p); setMode('select'); }
      return;
    }
    if (state.mode === 'connect') {
      if (t.kind === 'node') {
        if (!state.connectFrom) { state.connectFrom = t.id; $('#mode-hint').textContent = '再點擊終點節點（Esc 取消）'; render(); }
        else { const from = state.connectFrom; setMode('select'); connect(from, t.id); }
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
      case 'lane-left': case 'lane-right':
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
        if (!e.shiftKey) {
          // alignment snapping: centre lines up with a connected node -> straight edge
          let cx = nx + n.width / 2, best = 8;
          for (const ed of doc.edges) {
            const otherId = ed.from === d.id ? ed.to : ed.to === d.id ? ed.from : null;
            if (!otherId || otherId === d.id) continue;
            const o = M.nodeById(doc, otherId);
            const ocx = o.x + o.width / 2;
            if (Math.abs(ocx - cx) < best) { best = Math.abs(ocx - cx); nx = ocx - n.width / 2; }
          }
          void cx;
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
        if (edge && d.info) { M.endSegmentDrag(edge, d.info); commit(d.before); }
        break;
      }
      case 'lane':
        if (d.moved) {
          const ids = doc.lanes.filter(l => l.id !== d.id).map(l => l.id);
          ids.splice(laneInsertIndex(d), 0, d.id);
          if (ids.join('\u0001') !== doc.lanes.map(l => l.id).join('\u0001')) mutate(() => M.reorderLanes(doc, ids));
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
  svg.addEventListener('pointerleave', () => { if (!state.drag && state.hover) { state.hover = null; requestRender(); } });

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

  window.addEventListener('keydown', e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (typing) return;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (e.key === 'Escape') { setMode('select'); return; }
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
      if (count && !confirm(`此泳道有 ${count} 個節點，刪除泳道會一併刪除這些節點與相關連線。確定？`)) return;
      mutate(() => M.deleteLane(doc, s.id));
    }
    select(null);
    render();
  }

  // ------------------------------------------------------ properties --
  const TYPES = [['action', '活動 Action'], ['initial', '起始 Initial'], ['final', '結束 Final'], ['decision', '決策 Decision'], ['merge', '合併 Merge'], ['fork', '分叉 Fork'], ['join', '匯合 Join']];
  let fieldBefore = null;

  function renderProps() {
    const box = $('#props');
    const s = state.sel, doc = state.doc;
    if (!doc) return;
    let h = '';
    if (!s) {
      h = `<h2>選取項目</h2><p class="muted small">點選節點、連線或泳道標題以編輯屬性。</p>`;
    } else if (s.kind === 'node') {
      const n = M.nodeById(doc, s.id);
      const ins = doc.edges.filter(e => e.to === n.id).length, outs = doc.edges.filter(e => e.from === n.id).length;
      h = `<h2>節點 ${esc(n.id)}</h2>
        <div class="row"><label>文字</label><textarea data-field="label" rows="2">${esc(n.label)}</textarea></div>
        <div class="row"><label>類型</label><select data-field="type">${TYPES.map(([v, t]) => `<option value="${v}" ${n.type === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
        <div class="row"><label>泳道</label><select data-field="lane">${doc.lanes.map(l => `<option value="${esc(l.id)}" ${n.lane === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
        <div class="row"><label>X / Y</label><div style="display:flex;gap:4px"><input type="number" data-field="x" value="${r1(n.x)}"><input type="number" data-field="y" value="${r1(n.y)}"></div></div>
        <div class="row"><label>寬 / 高</label><div style="display:flex;gap:4px"><input type="number" data-field="width" min="10" value="${r1(n.width)}"><input type="number" data-field="height" min="6" value="${r1(n.height)}"></div></div>
        <div class="muted small">進入 ${ins} 條、離開 ${outs} 條連線</div>
        <div class="btn-row"><button data-cmd="connect-from">從此節點連線</button><button data-cmd="autosize">自動大小</button><button class="danger" data-cmd="delete">刪除節點</button></div>`;
    } else if (s.kind === 'edge') {
      const e = doc.edges.find(x => x.id === s.id);
      const a = M.nodeById(doc, e.from), b = M.nodeById(doc, e.to);
      h = `<h2>連線 ${esc(e.id)}</h2>
        <div class="row"><label>起點</label><span>${esc(a ? a.label || a.type : e.from)}</span></div>
        <div class="row"><label>終點</label><span>${esc(b ? b.label || b.type : e.to)}</span></div>
        <div class="row"><label>標籤</label><input type="text" data-field="label" value="${esc(e.label || '')}" placeholder="例如 [yes]"></div>
        <div class="row"><label>路徑</label><span>${e.manual ? '手動調整' : '自動'}，${(e.waypoints || []).length} 個控制點</span></div>
        <p class="muted small">拖曳連線上的方形把手可移動該段路徑。</p>
        <div class="btn-row"><button data-cmd="reset-edge">重設為自動路徑</button><button data-cmd="reverse-edge">反轉方向</button><button class="danger" data-cmd="delete">刪除連線</button></div>`;
    } else if (s.kind === 'lane') {
      const l = M.laneById(doc, s.id);
      const count = doc.nodes.filter(n => n.lane === l.id).length;
      h = `<h2>泳道</h2>
        <div class="row"><label>名稱</label><input type="text" data-field="name" value="${esc(l.name)}"></div>
        <div class="row"><label>寬度</label><input type="number" data-field="width" min="${M.minLaneWidth(doc, l.id)}" value="${r1(l.width)}"></div>
        <div class="row"><label>順序</label><span>第 ${l.order + 1} / ${doc.lanes.length} 條，${count} 個節點</span></div>
        <div class="btn-row"><button data-cmd="lane-left">◀ 左移</button><button data-cmd="lane-right">右移 ▶</button><button class="danger" data-cmd="delete">刪除泳道</button></div>`;
    }
    box.innerHTML = h;
  }

  /** Refresh numeric fields (positions change while dragging) without rebuilding the panel. */
  function refreshPropsValues() {
    const s = state.sel;
    if (!s || !state.doc) return;
    const obj = s.kind === 'node' ? M.nodeById(state.doc, s.id) : s.kind === 'lane' ? M.laneById(state.doc, s.id) : null;
    if (!obj) { validateSelection(); renderProps(); return; }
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
    // live preview for text
    if (s.kind === 'node' && f === 'label') { M.updateNode(state.doc, s.id, { label: e.target.value }); afterChange(); }
    if (s.kind === 'edge' && f === 'label') { const ed = state.doc.edges.find(x => x.id === s.id); ed.label = e.target.value || undefined; requestRender(); }
    if (s.kind === 'lane' && f === 'name') { M.laneById(state.doc, s.id).name = e.target.value; requestRender(); }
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
      else if (f === 'width' || f === 'height') { n[f] = Math.max(6, +val || n[f]); M.updateEdgesForNode(doc, s.id); }
      else M.updateNode(doc, s.id, { [f]: val });
    } else if (s.kind === 'edge') {
      const ed = doc.edges.find(x => x.id === s.id);
      if (f === 'label') { if (val) ed.label = val; else delete ed.label; }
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
      case 'connect-from': setMode('connect'); state.connectFrom = s.id; $('#mode-hint').textContent = '點擊終點節點（Esc 取消）'; render(); break;
      case 'autosize': mutate(() => { const n = M.nodeById(doc, s.id); delete n.width; delete n.height; M.updateNode(doc, s.id, { type: n.type }); }); renderProps(); break;
      case 'reset-edge': mutate(() => M.resetEdge(doc, doc.edges.find(x => x.id === s.id))); renderProps(); break;
      case 'reverse-edge': mutate(() => { const ed = doc.edges.find(x => x.id === s.id); const t = ed.from; ed.from = ed.to; ed.to = t; M.resetEdge(doc, ed); }); renderProps(); break;
      case 'lane-left': case 'lane-right': mutate(() => M.moveLane(doc, s.id, cmd === 'lane-left' ? -1 : 1)); renderProps(); break;
    }
  });

  // ---------------------------------------------------------- metrics --
  let metricsTimer = 0;
  function scheduleMetrics() { clearTimeout(metricsTimer); metricsTimer = setTimeout(renderMetrics, 120); }
  function renderMetrics() {
    const doc = state.doc;
    if (!doc) return;
    const m = AL.computeMetrics(doc);
    const a = doc.meta.autoMetrics;
    const rows = [
      ['箭頭交叉', 'crossings', 'lower'], ['箭頭穿過節點', 'edgeNodeIntersections', 'zero'], ['節點重疊', 'nodeOverlaps', 'zero'],
      ['節點超出泳道', 'nodesOutsideLane', 'zero'], ['向上箭頭（迴圈）', 'upwardEdges'], ['彎折數', 'bends', 'lower'],
      ['總線長', 'totalEdgeLength', 'lower'], ['跨泳道距離', 'laneSpan', 'lower'],
    ];
    let h = `<tr><td></td><td class="cur muted small" style="font-weight:400">目前</td>${a ? '<td class="auto muted small">自動排版</td>' : ''}</tr>`;
    for (const [label, key, rule] of rows) {
      const cls = rule === 'zero' && m[key] > 0 ? 'bad' : (rule === 'lower' && a && m[key] < a[key]) ? 'good' : (rule === 'lower' && a && m[key] > a[key] && key === 'crossings') ? 'bad' : '';
      h += `<tr class="${cls}"><td>${label}</td><td class="cur">${m[key].toLocaleString()}</td>${a ? `<td class="auto muted">${(a[key] ?? '-').toLocaleString()}</td>` : ''}</tr>`;
    }
    h += `<tr><td>節點 / 連線 / 泳道</td><td class="cur">${m.nodes} / ${m.edges} / ${m.lanes}</td>${a ? '<td></td>' : ''}</tr>`;
    $('#metrics').innerHTML = h;
    const L = doc.meta.lastAutoLayout;
    const laneName = id => { const l = M.laneById(doc, id); return l ? l.name : id; };
    $('#layout-info').innerHTML = L ? `上次自動排版：${L.layers} 層、${L.dummyNodes} 個虛擬節點、反轉 ${L.reversedEdges} 條迴圈邊；
      泳道順序搜尋 (${L.laneSearch}) 評估 ${L.candidatesEvaluated} 種排列，耗時 ${L.timeMs} ms。<br>
      輸入順序：${L.laneOrderInput.map(laneName).map(esc).join(' → ')}<br>最佳順序：${L.laneOrder.map(laneName).map(esc).join(' → ')}` : '';
  }

  function updateStatus() {
    const doc = state.doc;
    const st = { auto: '自動排版結果', modified: '已手動調整', restored: '由儲存檔還原' }[doc.meta.layoutState] || '';
    $('#doc-status').textContent = `${st}${state.dirty ? ' · 有未儲存的變更' : ' · 已儲存'}`;
    if (document.activeElement !== $('#doc-name')) $('#doc-name').value = state.name;
    document.title = `${state.dirty ? '• ' : ''}${state.name} – Activity Diagram Editor`;
  }

  // --------------------------------------------------- file operations --
  function loadInput(data, name, quiet) {
    let res;
    try { res = M.prepare(data, layoutOptions()); } catch (err) { toast('無法載入：' + err.message, 5000); return false; }
    state.doc = res.doc;
    state.name = name || (res.doc.meta && res.doc.meta.name) || 'untitled';
    state.undo = []; state.redo = []; state.sel = null; state.mode = 'select';
    state.dirty = res.mode !== 'restored';
    if (res.mode === 'auto') res.doc.meta.autoMetrics = AL.computeMetrics(res.doc);
    renderProps(); afterChange(); fit();
    if (!quiet) {
      const msg = {
        restored: '已還原儲存的排版（未重新自動排版）',
        partial: '已還原排版，並為沒有座標的節點找到位置',
        auto: `資料沒有座標 → 已執行智慧初始排版（${res.doc.meta.lastAutoLayout ? res.doc.meta.lastAutoLayout.timeMs + ' ms' : ''}）`,
      }[res.mode];
      toast(msg + (res.warnings.length ? `；${res.warnings.length} 則警告（見主控台）` : ''), 4200);
    }
    if (res.warnings.length) console.warn('Import warnings:\n' + res.warnings.join('\n'));
    return true;
  }
  function layoutOptions() { return { laneOrder: $('#opt-lanes').checked ? 'optimize' : 'keep' }; }
  function confirmDiscard() { return !state.dirty || confirm('目前有未儲存的變更，確定要放棄嗎？'); }

  async function save() {
    const name = ST.safeName($('#doc-name').value || state.name);
    state.name = name;
    state.doc.meta.name = name;
    try {
      const res = await ST.save(name, M.serialize(state.doc));
      state.dirty = false;
      updateStatus();
      toast(`已儲存「${res.name}」到 ${res.where.join(' 與 ')}`);
    } catch (err) { toast(err.message, 5000); }
  }

  async function openDialog() {
    const dlg = $('#open-dialog');
    const ul = $('#saved-list');
    ul.innerHTML = '<li class="muted">讀取中…</li>';
    dlg.showModal();
    const items = await ST.list();
    ul.innerHTML = items.length ? items.map(it => `<li><div><b>${esc(it.name)}</b><div class="src">${it.sources.map(s => s === 'server' ? '伺服器' : '瀏覽器').join(' + ')} · ${esc(it.savedAt ? new Date(it.savedAt).toLocaleString() : '')}</div></div>
      <span><button type="button" data-open="${esc(it.name)}">開啟</button> <button type="button" data-del="${esc(it.name)}">刪除</button></span></li>`).join('')
      : '<li class="muted">尚未儲存任何圖。</li>';
  }
  $('#saved-list').addEventListener('click', async e => {
    const o = e.target.dataset.open, d = e.target.dataset.del;
    if (o) {
      if (!confirmDiscard()) return;
      try { loadInput(await ST.load(o), o); $('#open-dialog').close(); } catch (err) { toast(err.message); }
    } else if (d && confirm(`刪除「${d}」？`)) {
      await ST.remove(d); openDialog();
    }
  });

  $('#file-input').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || !confirmDiscard()) return;
    try {
      const data = JSON.parse(await f.text());
      loadInput(data, ST.safeName(f.name.replace(/\.json$/i, '')));
    } catch (err) { toast('JSON 格式錯誤：' + err.message, 5000); }
  });

  function runAutoLayout() {
    if (state.doc.meta.layoutState === 'modified' && !confirm('重新自動排版會覆蓋目前的手動調整（可用「復原」還原）。確定？')) return;
    let info;
    mutate(() => {
      info = M.autoLayout(state.doc, layoutOptions());
      state.doc.meta.autoMetrics = AL.computeMetrics(state.doc);
    }, { keepState: true });
    fit();
    toast(`自動排版完成：${state.doc.meta.autoMetrics.crossings} 個交叉、${info.layers} 層，評估 ${info.candidatesEvaluated} 種泳道順序（${info.timeMs} ms）`, 4500);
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
      case 'mode-add-node': setMode(state.mode === 'addNode' ? 'select' : 'addNode'); break;
      case 'mode-connect': setMode(state.mode === 'connect' ? 'select' : 'connect'); break;
      case 'add-lane': {
        const l = mutate(() => M.addLane(state.doc, '新泳道 ' + (state.doc.lanes.length + 1)));
        select('lane', l.id); render(); focusField('name');
        break;
      }
      case 'delete': deleteSelection(); break;
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'save': save(); break;
      case 'open': openDialog(); break;
      case 'import': $('#file-input').click(); break;
      case 'export-json': download(ST.safeName(state.name) + '.json', JSON.stringify(M.serialize(state.doc), null, 2), 'application/json'); break;
      case 'export-svg': exportSVG(); break;
      case 'fit': fit(); break;
    }
  });
  const sampleSel = $('#sample-select');
  sampleSel.innerHTML = '<option value="">—</option>' + SAMPLES.list.map(s => `<option value="${s.name}">${esc(s.title)}</option>`).join('');
  sampleSel.addEventListener('change', () => {
    if (!sampleSel.value) return;
    if (!confirmDiscard()) { sampleSel.value = ''; return; }
    loadInput(SAMPLES.get(sampleSel.value), sampleSel.value);
  });
  $('#doc-name').addEventListener('change', e => { state.name = ST.safeName(e.target.value); state.dirty = true; updateStatus(); });
  window.addEventListener('beforeunload', e => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('resize', () => requestRender());

  // ------------------------------------------------------------ startup --
  (async function start() {
    const params = new URLSearchParams(location.search);
    const name = params.get('doc') || ST.lastName();
    if (params.get('sample')) {
      sampleSel.value = params.get('sample');
      loadInput(SAMPLES.get(params.get('sample')), params.get('sample'));
      return;
    }
    if (name) {
      try { if (loadInput(await ST.load(name), name)) return; } catch (e) { /* fall through */ }
    }
    sampleSel.value = 'order-fulfilment';
    loadInput(SAMPLES.get('order-fulfilment'), 'order-fulfilment');
  }());

  // exposed for automated tests / debugging
  window.__editor = { state, render, loadInput, save, M, AL };
}());
