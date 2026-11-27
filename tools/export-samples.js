#!/usr/bin/env node
/* Writes the built-in samples to samples/*.json (logical input format, no coordinates). */
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('../public/js/samples.js');
const dir = path.join(__dirname, '..', 'samples');
fs.mkdirSync(dir, { recursive: true });
const all = S.list.map(s => S.get(s.name)).concat([S.randomDiagram({ nodes: 30, edges: 40, lanes: 4, seed: 1 })]);
for (const d of all) {
  fs.writeFileSync(path.join(dir, d.name + '.json'), JSON.stringify(d, null, 2) + '\n');
  console.log('samples/' + d.name + '.json');
}
