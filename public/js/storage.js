/*
 * Persistence backends.
 *  - Server (node server.js): diagrams are saved as JSON files in ./data
 *  - Browser localStorage: always used as well, so the app also works when
 *    index.html is opened directly from disk (file://)
 */
(function (root) {
  'use strict';
  const PREFIX = 'adle:doc:';
  const LAST = 'adle:last';
  let serverOk = null;

  function safeName(name) {
    return String(name || 'untitled').trim().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'untitled';
  }
  function ls() { try { return root.localStorage; } catch (e) { return null; } }

  async function hasServer() {
    if (serverOk !== null) return serverOk;
    if (!/^https?:/.test(location.protocol)) return (serverOk = false);
    try {
      const r = await fetch('api/ping', { cache: 'no-store' });
      serverOk = r.ok;
    } catch (e) { serverOk = false; }
    return serverOk;
  }

  async function save(name, data) {
    name = safeName(name);
    const text = JSON.stringify(data, null, 2);
    const where = [];
    const store = ls();
    if (store) {
      try { store.setItem(PREFIX + name, text); store.setItem(LAST, name); where.push('瀏覽器'); } catch (e) { /* quota */ }
    }
    if (await hasServer()) {
      const r = await fetch('api/diagrams/' + encodeURIComponent(name), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: text,
      });
      if (!r.ok) throw new Error('伺服器儲存失敗：' + r.status);
      where.push('伺服器 data/' + name + '.json');
    }
    if (!where.length) throw new Error('無法儲存（瀏覽器儲存空間不可用）');
    return { name, where };
  }

  async function list() {
    const items = new Map();
    const store = ls();
    if (store) {
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && k.startsWith(PREFIX)) {
          const name = k.slice(PREFIX.length);
          let savedAt = '';
          try { savedAt = (JSON.parse(store.getItem(k)).meta || {}).savedAt || ''; } catch (e) { /* ignore */ }
          items.set(name, { name, sources: ['browser'], savedAt });
        }
      }
    }
    if (await hasServer()) {
      try {
        const r = await fetch('api/diagrams', { cache: 'no-store' });
        if (r.ok) {
          for (const it of await r.json()) {
            const cur = items.get(it.name);
            if (cur) { cur.sources.push('server'); if (it.savedAt > cur.savedAt) cur.savedAt = it.savedAt; }
            else items.set(it.name, { name: it.name, sources: ['server'], savedAt: it.savedAt || '' });
          }
        }
      } catch (e) { /* offline */ }
    }
    return Array.from(items.values()).sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
  }

  /** Loads the newest copy (server file or browser copy). */
  async function load(name) {
    name = safeName(name);
    let local = null, remote = null;
    const store = ls();
    if (store) { const t = store.getItem(PREFIX + name); if (t) local = JSON.parse(t); }
    if (await hasServer()) {
      try {
        const r = await fetch('api/diagrams/' + encodeURIComponent(name), { cache: 'no-store' });
        if (r.ok) remote = await r.json();
      } catch (e) { /* offline */ }
    }
    const t = d => (d && d.meta && d.meta.savedAt) || '';
    const data = (remote && (!local || t(remote) >= t(local))) ? remote : local;
    if (!data) throw new Error('找不到 ' + name);
    if (store) try { store.setItem(LAST, name); } catch (e) { /* ignore */ }
    return data;
  }

  async function remove(name) {
    name = safeName(name);
    const store = ls();
    if (store) store.removeItem(PREFIX + name);
    if (await hasServer()) await fetch('api/diagrams/' + encodeURIComponent(name), { method: 'DELETE' });
  }

  function lastName() { const s = ls(); try { return s && s.getItem(LAST); } catch (e) { return null; } }

  root.ActivityStorage = { save, load, list, remove, lastName, hasServer, safeName };
}(typeof self !== 'undefined' ? self : this));
