import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Dreo cloud (unofficial; mirrors the community hass-dreo integration's pydreo client).
// Sign-in: email + MD5(password) with the Dreo app's client constants -> bearer token.
// Device state: GET /api/user-device/device/state?deviceSn=… -> data.mixed { key: { state } }.
const APP = { client_id: '7de37c362ee54dcf9c4561812309347a', client_secret: '32dfa0764f25451d99f94e1693498791', himei: 'faede31549d649f58864093158787ec9' };
const HOST = region => `https://app-api-${region}.dreo-tech.com`;
const HEADERS = { ua: 'dreo/2.8.2', lang: 'en', 'content-type': 'application/json; charset=UTF-8', 'user-agent': 'okhttp/4.9.1' };
const REGION = { NA: 'us', EU: 'eu' };

export class Dreo {
  constructor({ email, password, tokenFile }) {
    Object.assign(this, { email, password, tokenFile });
    this.tok = null;          // {token, region}
    this.devices = null; this.devicesAt = 0;
    this.pending = null;
    try { this.tok = JSON.parse(fs.readFileSync(tokenFile, 'utf8')); } catch { /* none yet */ }
  }

  async login() {
    if (this.pending) return this.pending;
    this.pending = (async () => {
      if (!this.email || !this.password) throw new Error('Set DREO_EMAIL and DREO_PASSWORD in .env');
      let region = 'us';
      for (let attempt = 0; attempt < 2; attempt++) {
        const res = await fetch(`${HOST(region)}/api/oauth/login?timestamp=${Date.now()}`, {
          method: 'POST', headers: HEADERS, signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            acceptLanguage: 'en', ...APP, email: this.email, encrypt: 'ciphertext', grant_type: 'email-password',
            password: crypto.createHash('md5').update(this.password).digest('hex'), scope: 'all',
          }),
        });
        const j = await res.json().catch(() => ({}));
        if (j.code !== 0 || !j.data?.access_token) throw new Error(`Dreo sign-in failed: ${j.msg || `HTTP ${res.status}`}`);
        const want = REGION[j.data.region] || region;
        if (want !== region) { region = want; continue; }     // account lives in another region: retry there
        this.tok = { token: j.data.access_token, region };
        fs.mkdirSync(path.dirname(this.tokenFile), { recursive: true });
        fs.writeFileSync(this.tokenFile, JSON.stringify(this.tok), { mode: 0o600 });
        return this.tok;
      }
      throw new Error('Dreo sign-in: region redirect loop');
    })().finally(() => { this.pending = null; });
    return this.pending;
  }

  async get(p, params = {}, retry = true) {
    if (!this.tok) await this.login();
    const url = new URL(HOST(this.tok.region) + p);
    for (const [k, v] of Object.entries({ ...params, timestamp: Date.now() })) url.searchParams.set(k, v);
    const res = await fetch(url, { headers: { ...HEADERS, authorization: `Bearer ${this.tok.token}` }, signal: AbortSignal.timeout(15000) });
    const j = await res.json().catch(() => ({}));
    if ((res.status === 401 || j.code === 401) && retry) { this.tok = null; return this.get(p, params, false); }
    if (j.code !== 0) throw new Error(`Dreo ${p}: ${j.msg || `HTTP ${res.status}`}`);
    return j.data;
  }

  async list() {
    if (this.devices && Date.now() - this.devicesAt < 3600_000) return this.devices;
    const d = await this.get('/api/v2/user-device/device/list', { acceptLanguage: 'en', method: 'devices', pageNo: 1, pageSize: 100 });
    this.devices = (d?.list || []).map(x => ({
      sn: x.deviceSn || x.sn, name: x.deviceName || x.productName || x.model || 'Dreo device',
      model: x.model || x.productId || '', product: x.productName || '', mac: (x.mac || '').toLowerCase() || null,
    })).filter(x => x.sn);
    this.devicesAt = Date.now();
    return this.devices;
  }

  // Normalised climate snapshot for every humidifier/dehumidifier on the account.
  async snapshot() {
    const devices = await this.list();
    const out = [];
    for (const dev of devices) {
      let mixed = {};
      try { mixed = (await this.get('/api/user-device/device/state', { deviceSn: dev.sn }))?.mixed || {}; }
      catch (e) { out.push({ ...dev, error: e.message }); continue; }
      const v = k => mixed[k]?.state ?? mixed[k]?.reported ?? null;
      const isHumid = /humid|HM/i.test(`${dev.model} ${dev.product} ${dev.name}`) || v('rh') != null;
      if (!isHumid) continue;
      const mode = v('mode');
      out.push({
        sn: dev.sn, name: dev.name, model: dev.model, product: dev.product, mac: dev.mac,
        kind: /dehumid/i.test(`${dev.product} ${dev.name}`) ? 'dehumidifier' : 'humidifier',
        connected: v('connected') ?? true, on: v('poweron'),
        rh: v('rh'), target: v(mode === 2 ? 'rhsleeplevel' : 'rhautolevel') ?? v('rhlevel'),
        mode: typeof mode === 'number' ? ({ 0: 'manual', 1: 'auto', 2: 'sleep' }[mode] ?? `mode ${mode}`) : mode,
        fog: v('foglevel'), mist: v('miston'), hotFog: v('hotfogon'),
        water: v('wrong'), waterPct: v('waterlevel'), temp: v('temperature'),
        workHours: v('worktime'), filterHours: v('filtertime'),
        keys: Object.keys(mixed),
      });
    }
    return { source: 'dreo', devices: out };
  }
}
