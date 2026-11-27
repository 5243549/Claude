#!/usr/bin/env node
/*
 * Minimal zero-dependency server:
 *   - serves ./public
 *   - REST API that stores diagrams as JSON files in ./data
 *       GET    /api/ping
 *       GET    /api/diagrams              -> [{name, savedAt, size}]
 *       GET    /api/diagrams/:name        -> saved document
 *       PUT    /api/diagrams/:name        -> save document (JSON body)
 *       DELETE /api/diagrams/:name
 *
 * Usage: node server.js [--port 8080] [--data ./data]
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const argVal = (flag, def) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : def; };
const PORT = Number(argVal('--port', process.env.PORT || 8080));
const HOST = argVal('--host', process.env.HOST || '127.0.0.1');
const PUBLIC = path.join(__dirname, 'public');
const DATA = path.resolve(argVal('--data', process.env.DATA_DIR || path.join(__dirname, 'data')));
const MAX_BODY = 5 * 1024 * 1024;
const NAME_RE = /^[\p{L}\p{N}_-]{1,64}$/u;

fs.mkdirSync(DATA, { recursive: true });

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function send(res, status, body, type) {
  res.writeHead(status, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function api(req, res, parts) {
  if (parts[0] === 'ping') return send(res, 200, { ok: true });
  if (parts[0] !== 'diagrams') return send(res, 404, { error: 'not found' });
  if (parts.length === 1) {
    if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
    const list = fs.readdirSync(DATA).filter(f => f.endsWith('.json')).map(f => {
      const file = path.join(DATA, f);
      let savedAt = '';
      try { savedAt = (JSON.parse(fs.readFileSync(file, 'utf8')).meta || {}).savedAt || ''; } catch (e) { /* ignore */ }
      return { name: f.slice(0, -5), savedAt: savedAt || fs.statSync(file).mtime.toISOString(), size: fs.statSync(file).size };
    });
    return send(res, 200, list);
  }
  const name = decodeURIComponent(parts[1]);
  if (!NAME_RE.test(name)) return send(res, 400, { error: 'invalid name' });
  const file = path.join(DATA, name + '.json');
  switch (req.method) {
    case 'GET':
      if (!fs.existsSync(file)) return send(res, 404, { error: 'not found' });
      return send(res, 200, fs.readFileSync(file));
    case 'PUT': {
      const text = await readBody(req);
      let doc;
      try { doc = JSON.parse(text); } catch (e) { return send(res, 400, { error: 'invalid JSON' }); }
      if (!doc || !Array.isArray(doc.nodes) || !Array.isArray(doc.edges) || !Array.isArray(doc.lanes)) {
        return send(res, 400, { error: 'document must contain lanes, nodes and edges arrays' });
      }
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(doc, null, 2));
      fs.renameSync(tmp, file);   // atomic replace
      return send(res, 200, { ok: true, name });
    }
    case 'DELETE':
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return send(res, 200, { ok: true });
    default:
      return send(res, 405, { error: 'method not allowed' });
  }
}

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found', 'text/plain');
    send(res, 200, data, TYPES[path.extname(file)] || 'application/octet-stream');
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] === 'api') return await api(req, res, parts.slice(1));
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
    serveStatic(req, res, url.pathname);
  } catch (err) {
    send(res, err.status || 500, { error: err.message });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Activity Diagram Editor running at http://${HOST}:${PORT}/`);
    console.log(`Diagrams are saved in ${DATA}`);
  });
}
module.exports = server;
