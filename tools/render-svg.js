#!/usr/bin/env node
'use strict';
const AL = require('../public/js/layout-engine.js');

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function renderSVG(doc) {
  const sm = (doc.meta && doc.meta.shapeMode) || 'uml';
  const lanes = doc.lanes.slice().sort((a, b) => a.order - b.order);
  let x = 0;
  const H = Math.max(...lanes.map(l => l.height || 0), ...doc.nodes.map(n => n.y + n.height + 44), 260);
  let out = '';
  lanes.forEach((l, i) => {
    out += `<rect x="${x}" y="0" width="${l.width}" height="${H}" fill="${i % 2 ? '#f8fafc' : '#fff'}" stroke="#94a3b8"/>`;
    out += `<rect x="${x}" y="0" width="${l.width}" height="44" fill="#e2e8f0" stroke="#94a3b8"/>`;
    out += `<text x="${x + l.width / 2}" y="27" text-anchor="middle" font-weight="700" font-size="13.5">${esc(l.name)}</text>`;
    x += l.width;
  });
  const map = new Map(doc.nodes.map(n => [n.id, n]));
  for (const e of doc.edges) {
    const pts = AL.edgePolyline(e, map.get(e.from), map.get(e.to), sm);
    const stroke = e.isBackEdge ? '#b45309' : '#334155';
    const dash = e.isBackEdge ? ' stroke-dasharray="6 4"' : '';
    const marker = e.isBackEdge ? 'arr-back' : 'arr';
    out += `<polyline fill="none" stroke="${stroke}" stroke-width="1.6"${dash} marker-end="url(#${marker})" points="${pts.map(p => p.x + ',' + p.y).join(' ')}"/>`;
    if (e.label) {
      out += `<text x="${pts[0].x + 8}" y="${pts[0].y + (pts[1] && pts[1].y < pts[0].y ? -10 : 14)}" font-size="11" fill="#334155">${esc(e.label)}</text>`;
    }
  }
  for (const n of doc.nodes) {
    const shape = AL.shapeOf(n.type, sm);
    const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
    if (shape === 'circle') {
      if (n.type === 'final') {
        out += `<circle cx="${cx}" cy="${cy}" r="${n.width / 2 - 1}" fill="#fff" stroke="#1e293b" stroke-width="2"/><circle cx="${cx}" cy="${cy}" r="${n.width / 2 - 7}" fill="#1e293b"/>`;
      } else {
        out += `<circle cx="${cx}" cy="${cy}" r="${n.width / 2}" fill="#1e293b"/>`;
      }
    } else if (shape === 'diamond') {
      out += `<polygon points="${cx},${n.y} ${n.x + n.width},${cy} ${cx},${n.y + n.height} ${n.x},${cy}" fill="#fef9c3" stroke="#ca8a04" stroke-width="1.6"/>`;
      if (n.label) out += `<text x="${n.x + n.width + 4}" y="${n.y + 8}" font-size="11.5">${esc(n.label)}</text>`;
    } else if (shape === 'bar') {
      out += `<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="2" fill="#1e293b"/>`;
    } else {
      out += `<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>`;
      const lines = AL.wrapLabel(n.label, n.width - 20);
      lines.forEach((ln, i) => {
        out += `<text x="${cx}" y="${cy + (i - (lines.length - 1) / 2) * 17 + 4.5}" text-anchor="middle" font-size="12.5">${esc(ln)}</text>`;
      });
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${x + 20}" height="${H + 20}" viewBox="-10 -10 ${x + 20} ${H + 20}" font-family="sans-serif">
<defs>
  <marker id="arr" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,1.2 L9.5,5 L0,8.8 z" fill="#334155"/></marker>
  <marker id="arr-back" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,1.2 L9.5,5 L0,8.8 z" fill="#b45309"/></marker>
</defs>
<rect x="-10" y="-10" width="${x + 20}" height="${H + 20}" fill="#fff"/>${out}</svg>`;
}

module.exports = { renderSVG };

if (require.main === module) {
  const fs = require('fs');
  const [, , input, output] = process.argv;
  if (!input) { console.error('usage: render-svg.js <laid-out.json> [out.svg]'); process.exit(1); }
  const svg = renderSVG(JSON.parse(fs.readFileSync(input, 'utf8')));
  if (output) fs.writeFileSync(output, svg); else process.stdout.write(svg);
}
