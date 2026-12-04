#!/usr/bin/env node
/* Regenerates the naive-vs-smart illustration SVGs used in README.md. */
'use strict';
const fs = require('fs');
const path = require('path');
const AL = require('../public/js/layout-engine.js');
const M = require('../public/js/model.js');
const S = require('../public/js/samples.js');
const { renderSVG } = require('./render-svg.js');
const dir = path.join(__dirname, '..', 'docs', 'images');
fs.mkdirSync(dir, { recursive: true });
for (const name of ['order-fulfilment', 'loan-application', 'b-payment-recovery']) {
  for (const [variant, opts] of [['naive', { laneOrder: 'keep', crossingReduction: false, routeRefinePasses: 0 }], ['smart', {}]]) {
    const { doc } = M.normalize(S.get(name));
    M.autoLayout(doc, opts);
    const m = AL.computeMetrics(doc);
    fs.writeFileSync(path.join(dir, `${name}-${variant}.svg`), renderSVG(M.serialize(doc)));
    console.log(`${name}-${variant}.svg  crossings=${m.crossings} laneSpan=${m.laneSpan} collinear=${m.collinearOverlaps}`);
  }
}
