/**
 * Compare the official Night 0 fixture against the local copy.
 *
 *   node scripts/compareFixtures.js
 */

import { readFileSync } from 'node:fs';

const official = JSON.parse(readFileSync('hackathon guide/Night_Watch_Night_0.json', 'utf8'));
const local = JSON.parse(readFileSync('tests/fixtures/night0.json', 'utf8'));

let problems = 0;
const note = (msg) => { problems += 1; console.log(`DIFF  ${msg}`); };

for (const key of ['night', 'path', 'waves', 'saved_reference', 'saved_if_answered', 'night_taka']) {
  const a = JSON.stringify(official[key]);
  const b = JSON.stringify(local[key]);
  if (a !== b) note(`${key}: official=${a} local=${b}`);
}

if (official.deliveries.length !== local.deliveries.length) {
  note(`delivery count: official=${official.deliveries.length} local=${local.deliveries.length}`);
}

for (let i = 0; i < official.deliveries.length; i += 1) {
  const o = official.deliveries[i];
  const l = local.deliveries[i] ?? {};
  const label = `delivery[${i}] seq=${o.event?.seq}`;

  if (JSON.stringify(o.event) !== JSON.stringify(l.event)) {
    note(`${label} event differs`);
    console.log(`  official: ${JSON.stringify(o.event)}`);
    console.log(`  local   : ${JSON.stringify(l.event)}`);
  }
  if (o.status !== l.status) note(`${label} status: official=${o.status} local=${l.status}`);
  if (JSON.stringify(o.body) !== JSON.stringify(l.body)) {
    note(`${label} body differs`);
    console.log(`  official: ${JSON.stringify(o.body)}`);
    console.log(`  local   : ${JSON.stringify(l.body)}`);
  }
  if ((o.wave ?? null) !== (l.wave ?? null)) {
    note(`${label} wave: official=${o.wave} local=${l.wave}`);
  }
}

console.log('');
console.log(problems === 0
  ? 'the local fixture matches the official one exactly'
  : `${problems} difference(s) between the official and the local fixture`);
process.exit(problems === 0 ? 0 : 1);
