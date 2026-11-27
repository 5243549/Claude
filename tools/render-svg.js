#!/usr/bin/env node
/* Renders a laid-out document to a static SVG string (used by tests/screenshots). */
'use strict';
const AL = require('../public/js/layout-engine.js');

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function renderSVG(doc) {
  const lanes = doc.lanes.slice().sort((a, b) => a.order - b.order);
  let x = 0;
  const H = Math.max(...lanes.map(l => l.height || 0), ...doc.nodes.map(n => n.y + n.height + 40));
  let out = '';
  lanes.forEach((l, i) => {
    out += `<rect x="${x}" y="0" width="${l.width}" height="${H}" fill="${i % 2 ? '#f6f8fb' : '#fff'}" stroke="#9aa5b1"/>`;
    out += `<rect x="${x}" y="0" width="${l.width}" height="44" fill="#e3e9f2" stroke="#9aa5b1"/>`;
    out += `<text x="${x + l.width / 2}" y="27" text-anchor="middle" font-weight="600" font-size="14">${esc(l.name)}</text>`;
    x += l.width;
  });
  const map = new Map(doc.nodes.map(n => [n.id, n]));
  for (const e of doc.edges) {
    const pts = AL.edgePolyline(e, map.get(e.from), map.get(e.to));
    out += `<polyline fill="none" stroke="#334" stroke-width="1.4" marker-end="url(#arr)" points="${pts.map(p => p.x + ',' + p.y).join(' ')}"/>`;
    if (e.label) out += `<text x="${pts[0].x + 5}" y="${pts[0].y + 14}" font-size="11" fill="#555">${esc(e.label)}</text>`;
  }
  for (const n of doc.nodes) {
    const shape = AL.shapeOf(n.type);
    const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
    if (shape === 'circle') {
      if (n.type === 'final') out += `<circle cx="${cx}" cy="${cy}" r="${n.width / 2}" fill="#fff" stroke="#222" stroke-width="2"/><circle cx="${cx}" cy="${cy}" r="${n.width / 2 - 6}" fill="#222"/>`;
      else out += `<circle cx="${cx}" cy="${cy}" r="${n.width / 2}" fill="#222"/>`;
    } else if (shape === 'diamond') {
      out += `<polygon points="${cx},${n.y} ${n.x + n.width},${cy} ${cx},${n.y + n.height} ${n.x},${cy}" fill="#fff8e1" stroke="#a07800" stroke-width="1.5"/>`;
      if (n.label) out += `<text x="${n.x + n.width + 4}" y="${n.y + 8}" font-size="11">${esc(n.label)}</text>`;
    } else if (shape === 'bar') {
      out += `<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="2" fill="#222"/>`;
    } else {
      out += `<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="10" fill="#e8f1ff" stroke="#3a6fc4" stroke-width="1.5"/>`;
      const lines = AL.wrapLabel(n.label, n.width - 24);
      lines.forEach((ln, i) => { out += `<text x="${cx}" y="${cy + (i - (lines.length - 1) / 2) * 17 + 4.5}" text-anchor="middle" font-size="13">${esc(ln)}</text>`; });
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${x + 20}" height="${H + 20}" viewBox="-10 -10 ${x + 20} ${H + 20}" font-family="sans-serif">
<defs><marker id="arr" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#334"/></marker></defs>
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
