#!/usr/bin/env node
/*
 * CLI batch layout tool for cross-team JSON integration:
 *   node tools/layout-cli.js samples/order-fulfilment.json -o out.json --svg out.svg
 */
'use strict';
const fs = require('fs');
const AL = require('../public/js/layout-engine.js');
const M = require('../public/js/model.js');
const { renderSVG } = require('./render-svg.js');

const args = process.argv.slice(2);
const flag = f => args.includes(f);
const val = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const input = args.find((a, i) => !a.startsWith('-') && !['-o', '--svg'].includes(args[i - 1]));

if (!input) {
  console.error('usage: layout-cli.js <input.json> [-o out.json] [--svg out.svg] [--keep-lane-order] [--rect] [--force]');
  process.exit(1);
}

const data = JSON.parse(fs.readFileSync(input, 'utf8'));
const opts = {
  laneOrder: flag('--keep-lane-order') ? 'keep' : 'optimize',
  shapeMode: flag('--rect') ? 'rect' : 'uml',
};
let res;
if (flag('--force')) {
  const { doc, warnings } = M.normalize(data);
  M.autoLayout(doc, opts);
  res = { doc, warnings, mode: 'auto' };
} else {
  res = M.prepare(data, opts);
}
res.warnings.forEach(w => console.error('warning:', w));
const out = M.serialize(res.doc);
const m = AL.computeMetrics(res.doc, opts.shapeMode);
console.error(`mode=${res.mode} nodes=${m.nodes} edges=${m.edges} lanes=${m.lanes} crossings=${m.crossings} collinear=${m.collinearOverlaps} bends=${m.bends} laneSpan=${m.laneSpan}`);
if (res.doc.meta.lastAutoLayout) console.error('lane order:', res.doc.meta.lastAutoLayout.laneOrder.join(' -> '));
const text = JSON.stringify(out, null, 2);
if (val('-o')) fs.writeFileSync(val('-o'), text);
else if (!val('--svg')) process.stdout.write(text + '\n');
if (val('--svg')) fs.writeFileSync(val('--svg'), renderSVG(out));
