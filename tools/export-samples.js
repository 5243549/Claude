#!/usr/bin/env node
/* Writes the built-in samples to samples/*.json (logical input, no coordinates).
 * Existing files are kept (several use other teams' field names on purpose);
 * pass --force to overwrite. */
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('../public/js/samples.js');
const dir = path.join(__dirname, '..', 'samples');
const force = process.argv.includes('--force');
fs.mkdirSync(dir, { recursive: true });
const all = S.list.map(s => S.get(s.name)).concat([S.randomDiagram({ nodes: 30, edges: 40, lanes: 4, seed: 1 })]);
for (const d of all) {
  const file = path.join(dir, d.name + '.json');
  if (fs.existsSync(file) && !force) continue;
  fs.writeFileSync(file, JSON.stringify(d, null, 2) + '\n');
  console.log('wrote samples/' + d.name + '.json');
}
