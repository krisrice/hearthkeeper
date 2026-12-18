import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './lib/config.js';
import { UniFiClient } from './lib/unifi.js';
import { fetchWeather } from './lib/weather.js';
import { fetchNews } from './lib/news.js';
import { mockNetwork, mockProtect, mockWeather, mockNews, mockSnapshotSvg, mockInternet, mockPower, mockClimate } from './lib/mock.js';
import { History } from './lib/history.js';
import { Emporia } from './lib/emporia.js';
import { Dreo } from './lib/dreo.js';

// Small TTL cache; on upstream failure serve the last good value with an error flag.
function makeCache(label) {
  const cache = new Map();
  return async function cached(key, ttlMs, fn) {
    const hit = cache.get(key);
    if (hit?.value && Date.now() - hit.at < ttlMs) return hit.value;
    if (hit?.pending) return hit.pending;
    const pending = (async () => {
      try {
        const value = { ...(await fn()), fetchedAt: new Date().toISOString() };
        cache.set(key, { at: Date.now(), value });
        return value;
      } catch (e) {
        const msg = e.message || e.code || e.errors?.[0]?.code || String(e);
        console.error(`[${label}:${key}]`, msg);
        const stale = cache.get(key)?.value;
        cache.set(key, { at: Date.now() - ttlMs + 15000, value: stale }); // retry in ~15s
        if (stale) return { ...stale, stale: true, error: msg };
        return { source: 'error', error: msg };
      }
    })();
    cache.set(key, { ...(hit || {}), pending });
    return pending;
  };
}

// Internet quality, hourly samples rolled up per day.
function byDay(hourly) {
  const days = new Map();
  for (const p of hourly) {
    const k = new Date(p.t).toLocaleDateString('en-CA');
    const d = days.get(k) || { date: k, n: 0, lat: 0, maxLat: 0, loss: 0, up: 0, outageMin: 0 };
    d.n++; d.lat += p.lat ?? 0; d.maxLat = Math.max(d.maxLat, p.maxLat ?? 0); d.loss += p.loss ?? 0;
    d.up += p.uptime ?? 100; d.outageMin += (100 - (p.uptime ?? 100)) / 100 * 60;
    days.set(k, d);
  }
  return [...days.values()].map(d => ({ date: d.date, lat: Math.round(d.lat / d.n), maxLat: d.maxLat,
    loss: +(d.loss / d.n).toFixed(2), uptimePct: +(d.up / d.n).toFixed(3), outageMin: Math.round(d.outageMin) }));
}

// ---------------------------------------------------------------------------- a realm = one property
class Realm {
  constructor(def, index) {
    Object.assign(this, { id: def.id, name: def.name, emblem: def.emblem, def, index });
    const live = config.unifi.configured;
    this.unifi = live ? new UniFiClient({ ...config.unifi, console: def.console }) : null;
    this.protectClient = live && def.protectConsole ? new UniFiClient({ ...config.unifi, console: def.protectConsole }) : this.unifi;
    this.cloud = !!this.unifi?.cloud;
    this.cached = makeCache(def.id);
    this.slow = new Map();
    this.snaps = new Map();
    const dataDir = path.join(config.root, 'data');
    const file = path.join(dataDir, live ? `history-${def.id}.json` : `history-demo-${def.id}.json`);
    const legacy = path.join(dataDir, 'history.json');           // pre-realms single history file
    // Adopt the old file if it's the only copy or was written more recently (e.g. an old server kept running).
    if (live && index === 0 && fs.existsSync(legacy) &&
        (!fs.existsSync(file) || fs.statSync(legacy).mtimeMs > fs.statSync(file).mtimeMs)) fs.renameSync(legacy, file);
    this.history = new History(file);
    this.emporia = def.emporia && config.emporia.configured
      ? new Emporia({ ...config.emporia, tokenFile: path.join(dataDir, 'emporia-tokens.json') }) : null;
    this.hasPower = !!def.emporia && (config.emporia.configured || !live);
    this.dreo = def.dreo && config.dreo.configured ? new Dreo({ ...config.dreo, tokenFile: path.join(dataDir, 'dreo-token.json') }) : null;
    this.hasClimate = !!def.dreo && (config.dreo.configured || !live);
  }

  climate() {
    if (!this.hasClimate) return Promise.resolve(null);
    return this.cached('climate', 60_000, () => this.dreo ? this.dreo.snapshot() : mockClimate());
  }

  power() {
    if (!this.hasPower) return Promise.resolve(null);
    return this.cached('power', 60_000, () => this.emporia ? this.emporia.snapshot() : mockPower());
  }

  async slowCached(key, ttl, fn) {
    const hit = this.slow.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.v;
    try { const v = await fn(); this.slow.set(key, { at: Date.now(), v }); return v; }
    catch (e) { if (hit) return hit.v; throw e; }
  }

  network() {
    return this.cached('network', this.cloud ? 20_000 : 10_000, async () => {
      const net = this.unifi ? await this.unifi.network() : mockNetwork();
      this.history.observeNetwork(net);
      return net;
    });
  }
  protect() { return this.cached('protect', this.cloud ? 20_000 : 10_000, () => this.protectClient ? this.protectClient.protect() : mockProtect()); }

  async weatherSpot() {
    const d = this.def;
    if (d.lat && d.lon) return { lat: d.lat, lon: d.lon, place: d.place || this.name };
    const loc = await this.slowCached('loc', 24 * 3600_000, async () => (await this.unifi?.consoleLocation()) || {});
    if (loc?.lat != null) return { lat: String(loc.lat), lon: String(loc.long), place: d.place || (loc.text || '').split(',')[0] || this.name };
    return null;
  }
  weather() {
    return this.cached('weather', 10 * 60_000, async () => {
      if (config.demo) return mockWeather(config.units, this.def.place || this.name);
      const spot = await this.weatherSpot();
      if (!spot) {
        if (!this.unifi) return mockWeather(config.units, this.def.place || this.name);
        throw new Error(`No coordinates for ${this.name}: add lat/lon in realms.json`);
      }
      return fetchWeather(spot, config.units);
    });
  }
  internet() {
    return this.cached('internet', 5 * 60_000, async () => {
      if (!this.unifi) return mockInternet();
      if (!this.cloud) return { source: 'local', isp: '', recent: this.history.d.wan, days: [], plan: null, site: null };
      const [recent, hourly, site] = await Promise.all([
        this.unifi.ispMetrics('5m'),
        this.slowCached('isp1h', 60 * 60_000, () => this.unifi.ispMetrics('1h')),
        this.slowCached('site', 5 * 60_000, () => this.unifi.siteStats()).catch(() => null),
      ]);
      const last = recent[recent.length - 1] || {};
      return { source: 'unifi-cloud', isp: last.isp || site?.isp || '', recent: recent.map(({ isp, downBps, upBps, ...p }) => p),
        days: byDay(hourly), plan: last.downBps ? { downBps: last.downBps, upBps: last.upBps } : null, site };
    });
  }

  async snapshot(id) {
    const ttl = this.cloud ? 25_000 : 8_000;
    const hit = this.snaps.get(id);
    if (hit?.img && Date.now() - hit.at < ttl) return hit.img;
    if (hit?.pending) return hit.pending;
    const pending = this.protectClient.snapshot(id)
      .then(img => { this.snaps.set(id, { at: Date.now(), img }); return img; })
      .catch(err => { if (hit?.img) { this.snaps.set(id, hit); return hit.img; } this.snaps.delete(id); throw err; });
    this.snaps.set(id, { ...hit, pending });
    return pending;
  }

  // Compact vitals for the realm tabs / portals.
  async summary() {
    const [n, p, w, i, pw] = await Promise.all([this.network(), this.protect(), this.weather(), this.internet(), this.power()]);
    const last = i?.recent?.[i.recent.length - 1];
    return {
      id: this.id, name: this.name, emblem: this.emblem,
      place: w?.place || this.def.place || '',
      clients: n?.clients?.length ?? null,
      devicesOnline: n?.devices?.filter(d => d.online).length ?? null, devices: n?.devices?.length ?? null,
      camsOnline: p?.cameras?.filter(c => c.online).length ?? null, cams: p?.cameras?.length ?? null,
      temp: w?.current?.temp ?? null, code: w?.current?.code ?? null, tempUnit: w?.units?.temp || '',
      latency: last?.lat ?? n?.wan?.latencyMs ?? null, internet: n?.wan?.internet ?? null,
      down: [n, p, w].filter(x => x?.source === 'error').length,
      powerW: pw?.monitors?.[0]?.nowW ?? null, evCharging: !!pw?.ev?.some(e => e.charging || (e.w > 500)),
    };
  }
}

const realms = config.realms.map((d, i) => new Realm(d, i));
const realmOf = url => realms.find(r => r.id === url.searchParams.get('realm')) || realms[0];
const news = makeCache('news');
const getNews = () => news('news', 15 * 60_000, () => config.news.configured ? fetchNews(config.newsFeeds) : mockNews());

// Party members are matched across realms by their label ("Sam" at the Hearth = "Sam" at the Lake House).
function crossParty() {
  const by = new Map();
  for (const r of realms) {
    for (const m of r.history.snapshot().party) {
      const k = m.label.toLowerCase();
      const e = by.get(k) || { label: m.label, where: [] };
      e.where.push({ realm: r.id, realmName: r.name, emblem: r.emblem, key: m.key, home: !!m.home, since: m.since, lastSeen: m.lastSeen });
      by.set(k, e);
    }
  }
  return [...by.values()].map(e => {
    const at = e.where.find(w => w.home);
    return { label: e.label, at: at?.realm || null, atName: at?.realmName || null, emblem: at?.emblem || null,
      since: at?.since ?? null, lastSeen: Math.max(0, ...e.where.map(w => w.lastSeen || 0)) || null, where: e.where };
  });
}
function partyEvents() {
  return realms.flatMap(r => r.history.snapshot().events
    .filter(e => e.type === 'arrive' || e.type === 'leave')
    .map(e => ({ ...e, realm: r.id, realmName: r.name, emblem: r.emblem })));
}

// ---------------------------------------------------------------------------- http
function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 50_000) { reject(new Error('body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const publicDir = path.join(config.root, 'public');
function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/config') {
      const r0 = realms[0];
      return send(res, 200, {
        houseName: r0.name, units: config.units,
        realms: realms.map(r => ({ id: r.id, name: r.name, emblem: r.emblem })),
        snapshotMs: r0.cloud ? 30_000 : 10_000,
        live: { unifi: !!r0.unifi, unifiMode: r0.unifi ? (r0.cloud ? 'cloud' : r0.unifi.mode) : null, news: config.news.configured },
      });
    }
    if (p === '/api/realms') return send(res, 200, await Promise.all(realms.map(r => r.summary())));

    const realm = realmOf(url);
    if (p === '/api/all') {
      const [network, protect, weather, internet, newsData, sisters, power, climate] = await Promise.all([
        realm.network(), realm.protect(), realm.weather(), realm.internet(), getNews(),
        Promise.all(realms.map(r => r.summary())), realm.power(), realm.climate(),
      ]);
      return send(res, 200, {
        realm: { id: realm.id, name: realm.name, emblem: realm.emblem },
        network, protect, weather, internet, power, climate, news: newsData,
        history: realm.history.snapshot(), party: crossParty(), partyEvents: partyEvents(), realms: sisters,
        now: new Date().toISOString(),
      });
    }
    const out = () => send(res, 200, realm.history.snapshot());
    // Who's home: tag a device as a party member / remove it; acknowledge a stranger.
    const party = p.match(/^\/api\/party\/([\w:.-]+)$/);
    if (party && req.method === 'POST') {
      const { label } = await readBody(req);
      if (!label) return send(res, 400, { error: 'label required' });
      realm.history.recruit(party[1].toLowerCase(), label);
      return out();
    }
    if (party && req.method === 'DELETE') { realm.history.dismiss(party[1].toLowerCase()); return out(); }
    const ack = p.match(/^\/api\/strangers\/([\w:.-]+)\/ack$/);
    if (ack && req.method === 'POST') { realm.history.ack(ack[1].toLowerCase()); return out(); }
    if (p === '/api/map/layout' && req.method === 'PUT') { realm.history.setLayout(await readBody(req)); return out(); }
    if (p === '/api/map/layout' && req.method === 'DELETE') { realm.history.resetLayout(); return out(); }

    const m = p.match(/^\/api\/(network|protect|weather|internet|power|climate)$/);
    if (m) return send(res, 200, await realm[m[1]]());
    if (p === '/api/news') return send(res, 200, await getNews());

    const snap = p.match(/^\/api\/snapshot\/([\w-]+)$/);
    if (snap) {
      if (!realm.unifi) {
        const cam = (await realm.protect()).cameras?.find(c => c.id === snap[1]);
        return send(res, 200, mockSnapshotSvg(cam?.name || snap[1]), 'image/svg+xml');
      }
      const img = await realm.snapshot(snap[1]);
      return send(res, 200, img.body, img.type);
    }

    // Static files
    const file = path.normalize(path.join(publicDir, p === '/' ? 'index.html' : p));
    if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return send(res, 404, { error: 'not found' });
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    console.error(p, err.message);
    send(res, 502, { error: err.message });
  }
});

// Keep watching every realm even when no browser is open, so arrivals and strangers aren't missed.
const watch = () => realms.forEach(r => r.network().catch(() => {}));
setInterval(watch, 60_000);
watch();

server.listen(config.port, () => {
  console.log(`\n  ⚔  Party sheet at http://localhost:${config.port}\n`);
  for (const r of realms) {
    const mode = r.unifi ? (r.cloud ? `cloud: ${r.def.console}${r.def.protectConsole ? ` + ${r.def.protectConsole}` : ''}` : r.unifi.mode) : 'demo data';
    console.log(`     ${r.emblem} ${r.name.padEnd(16)} ${mode}${r.hasPower ? ` · ⚡ ${r.emporia ? 'Emporia' : 'demo power'}` : ''}${r.hasClimate ? ` · 💧 ${r.dreo ? 'Dreo' : 'demo climate'}` : ''}`);
  }
  console.log(`     📜 News             ${config.news.configured ? 'live' : 'demo data'}\n`);
});
