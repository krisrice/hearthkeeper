import fs from 'node:fs';
import path from 'node:path';

// Small persistent memory for the house: every device ever seen (to spot strangers),
// tagged party members (who's home), their arrivals/departures, and local WAN samples.
const GRACE_MS = 10 * 60_000;      // phones nap on Wi-Fi; wait before declaring someone gone
const STRANGER_DAYS = 7;
const EVENT_DAYS = 14;
export const keyOf = c => String(c.mac || c.id || '').toLowerCase();

export class History {
  constructor(file) {
    this.file = file;
    this.d = { seeded: false, known: {}, party: {}, presence: {}, events: [], wan: [], where: {}, layout: {} };
    try { Object.assign(this.d, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* first run */ }
    this.timer = null;
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.d));
      fs.renameSync(tmp, this.file);
    }, 3000);
  }

  observeNetwork(net) {
    if (!net?.clients) return;
    const now = Date.now(), d = this.d;
    const present = new Map(net.clients.map(c => [keyOf(c), c]));
    const firstRun = !d.seeded;
    for (const [k, c] of present) {
      const known = d.known[k];
      if (!known) {
        d.known[k] = { name: c.name, ip: c.ip, firstSeen: now, lastSeen: now, stranger: !firstRun, acked: firstRun };
        if (!firstRun) d.events.push({ type: 'stranger', key: k, name: c.name, ip: c.ip, t: now });
      } else {
        known.lastSeen = now; known.name = c.name; known.ip = c.ip;
      }
    }
    d.seeded = true;

    // Roaming: a Wi-Fi client hopping access points usually means someone carried it across the house.
    const devName = Object.fromEntries((net.devices || []).map(x => [x.id, x.name]));
    d.where ||= {};
    for (const [k, c] of present) {
      if (!c.uplinkId) continue;
      const prev = d.where[k];
      if (prev && prev !== c.uplinkId && !c.wired) {
        d.events.push({ type: 'roam', key: k, name: d.party[k]?.label || c.name, from: devName[prev] || 'somewhere', to: devName[c.uplinkId] || 'somewhere', t: now });
      }
      d.where[k] = c.uplinkId;
    }

    for (const [k, member] of Object.entries(d.party)) {
      const p = d.presence[k] ||= { home: present.has(k), since: now, lastSeen: present.has(k) ? now : null };
      if (present.has(k)) {
        if (!p.home) { p.home = true; p.since = now; d.events.push({ type: 'arrive', key: k, name: member.label, t: now }); }
        p.lastSeen = now;
      } else if (p.home && now - (p.lastSeen || 0) > GRACE_MS) {
        p.home = false; p.since = p.lastSeen || now;
        d.events.push({ type: 'leave', key: k, name: member.label, t: p.since });
      }
    }

    // Local WAN samples for consoles without cloud ISP metrics (5-min buckets, 24h).
    if (net.wan && (net.wan.latencyMs != null || net.wan.internet != null)) {
      const last = d.wan[d.wan.length - 1];
      if (!last || now - last.t >= 5 * 60_000) {
        d.wan.push({ t: now, lat: net.wan.latencyMs, maxLat: net.wan.latencyMs, loss: net.wan.drops ? 1 : 0, uptime: net.wan.internet === false ? 0 : 100 });
        d.wan = d.wan.filter(s => now - s.t < 864e5);
      }
    }
    d.events = d.events.filter(e => now - e.t < EVENT_DAYS * 864e5).slice(-300);
    this.save();
  }

  recruit(key, label) {
    this.d.party[key] = { label: String(label).slice(0, 40) };
    const k = this.d.known[key];
    this.d.presence[key] = { home: !!k && Date.now() - k.lastSeen < GRACE_MS, since: Date.now(), lastSeen: k?.lastSeen ?? null };
    if (k) k.acked = true;
    this.save();
  }
  setLayout(positions) {
    for (const [id, p] of Object.entries(positions || {})) {
      const x = Number(p?.x), y = Number(p?.y);
      if (Number.isFinite(x) && Number.isFinite(y)) this.d.layout[id] = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    }
    this.save();
  }
  resetLayout() { this.d.layout = {}; this.save(); }
  dismiss(key) { delete this.d.party[key]; delete this.d.presence[key]; this.save(); }
  ack(key) { if (this.d.known[key]) { this.d.known[key].acked = true; this.save(); } }

  snapshot() {
    const now = Date.now(), d = this.d;
    return {
      party: Object.entries(d.party).map(([key, m]) => ({ key, label: m.label, ...(d.presence[key] || { home: false }) })),
      strangers: Object.entries(d.known)
        .filter(([, k]) => k.stranger && !k.acked && now - k.firstSeen < STRANGER_DAYS * 864e5)
        .map(([key, k]) => ({ key, name: k.name, ip: k.ip, firstSeen: k.firstSeen, lastSeen: k.lastSeen }))
        .sort((a, b) => b.firstSeen - a.firstSeen),
      events: d.events.slice(-60).reverse(),
      knownCount: Object.keys(d.known).length,
      layout: d.layout || {},
    };
  }
}
