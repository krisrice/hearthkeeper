// Prints what your Dreo account returns (no tokens/passwords). Usage: node scripts/dreo-probe.mjs
import path from 'node:path';
import { config } from '../lib/config.js';
import { Dreo } from '../lib/dreo.js';
const d = new Dreo({ ...config.dreo, tokenFile: path.join(config.root, 'data', 'dreo-token.json') });
const list = await d.list();
console.log('devices:', list.map(x => `${x.name} [${x.model} ${x.product}] mac=${x.mac || '?'}`));
const s = await d.snapshot();
for (const x of s.devices) console.log({ ...x, sn: `${String(x.sn).slice(0, 4)}…` });
