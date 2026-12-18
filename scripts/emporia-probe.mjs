// Prints the shape of your Emporia data (no tokens or passwords). Usage: node scripts/emporia-probe.mjs
import path from 'node:path';
import { config } from '../lib/config.js';
import { Emporia } from '../lib/emporia.js';
const em = new Emporia({ ...config.emporia, tokenFile: path.join(config.root, 'data', 'emporia-tokens.json') });
const inv = await em.inventory();
console.log('devices:', inv.devices.map(d => `${d.name} [${d.type || '?'} ${d.model} ${d.id.slice(0, 2)}…]`));
for (const [id, ch] of Object.entries(inv.channelsByDevice)) console.log(`channels ${id.slice(0, 2)}…:`, ch.map(c => `${c.id}=${c.name}`).join(', '));
const s = await em.snapshot();
for (const m of s.monitors) console.log(`meter ${m.name} (${m.model}): now ${m.nowW} W (${m.volts} V) at ${m.at} | 24h trace ${m.trace?.length} pts | hours today ${m.hourly?.length} | days ${m.daily?.length}`);
for (const e of s.ev) console.log('ev:', { ...e, trace: `${e.trace?.length} pts` });
