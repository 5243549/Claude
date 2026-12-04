// Render engine results to PNG for visual comparison: node render.js corpus.json outDir diagram engine=file...
'use strict';
const fs = require('fs');
const { chromium } = require('playwright') // npm i -D playwright (only for this optional visual tool);
const [corpusFile, outDir, diagram, ...engs] = process.argv.slice(2);
const corpus = JSON.parse(fs.readFileSync(corpusFile, 'utf8'));
const g = corpus.find(c => c.name === diagram);
const labels = new Map(g.nodes.map(n => [n.id, n.label]));
const laneLabels = new Map(g.lanes.map(l => [l.id, l.label]));
function svg(r, title) {
  let maxX = 0, maxY = 0, minX = 0, minY = 0;
  for (const n of r.nodes) { maxX = Math.max(maxX, n.x + n.width); maxY = Math.max(maxY, n.y + n.height); }
  for (const l of r.lanes) { maxX = Math.max(maxX, l.x + l.width); maxY = Math.max(maxY, (l.y || 0) + l.height); }
  for (const e of r.routes) for (const p of e.pts) { maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); }
  const pal = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#008080', '#9a6324', '#800000', '#808000', '#000075'];
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX - 10} ${minY - 30} ${maxX - minX + 20} ${maxY - minY + 40}" width="${maxX - minX + 20}" height="${maxY - minY + 40}" font-family="sans-serif">`;
  s += `<defs><marker id="ar" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#333"/></marker></defs>`;
  s += `<rect x="${minX - 10}" y="${minY - 30}" width="100%" height="100%" fill="#fff"/><text x="${minX}" y="${minY - 12}" font-size="16" font-weight="bold">${title}</text>`;
  r.lanes.forEach((l, i) => {
    s += `<rect x="${l.x}" y="${l.y || 0}" width="${l.width}" height="${l.height}" fill="${i % 2 ? '#f4f6fa' : '#fbfcfe'}" stroke="#99a"/>`;
    s += `<text x="${l.x + l.width / 2}" y="${(l.y || 0) + 20}" text-anchor="middle" font-size="13" font-weight="bold">${laneLabels.get(l.id) || l.id}</text>`;
  });
  r.routes.forEach((e, i) => {
    s += `<polyline points="${e.pts.map(p => p.x + ',' + p.y).join(' ')}" fill="none" stroke="${pal[i % pal.length]}" stroke-width="1.6" marker-end="url(#ar)" opacity="0.85"/>`;
  });
  for (const n of r.nodes) {
    s += `<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="6" fill="#fff" stroke="#334" />`;
    s += `<text x="${n.x + n.width / 2}" y="${n.y + n.height / 2 + 4}" text-anchor="middle" font-size="11">${String(labels.get(n.id) || n.id).replace(/&/g, '&amp;').replace(/</g, '&lt;').slice(0, 26)}</text>`;
  }
  return s + '</svg>';
}
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const e of engs) {
    const [name, f] = e.split('=');
    const r = JSON.parse(fs.readFileSync(f, 'utf8'))[diagram];
    if (!r || r.error) continue;
    const content = svg(r, `${name}: ${diagram}`);
    fs.writeFileSync(`${outDir}/${diagram}-${name}.svg`, content);
    await page.setContent(`<html><body style="margin:0">${content}</body></html>`);
    const el = await page.$('svg');
    await el.screenshot({ path: `${outDir}/${diagram}-${name}.png` });
  }
  await browser.close();
})();
