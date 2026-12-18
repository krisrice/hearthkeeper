import fs from 'node:fs';
import path from 'node:path';

// Emporia Energy cloud (the API used by Emporia's own MCP server: github.com/emporiaenergy/emporia-mcp).
// Sign-in: AWS Cognito USER_PASSWORD_AUTH with the Emporia app's client id; the API wants the IdToken
// as a bare `Authorization` header. Undocumented/beta: parse defensively.
const COGNITO_URL = 'https://cognito-idp.us-east-2.amazonaws.com/';
const CLIENT_ID = '4qte47jbstod8apnfic0bunmrq';
const API = 'https://c-api.emporiaenergy.com';
const UA = 'hearthkeeper/0.1';

const iso = d => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
const arr = v => Array.isArray(v) ? v : [];
// Responses nest differently per device family (seen live):
//   Vue power   success[].circuit_power[].power[]   {interval, average_power_kw, volts, amps}
//   Vue energy  success[].circuit_usages[].usage[]  {interval, energy_kwhs}
//   EVSE        success[].usages[]                  {interval, average_power_kw | energy_kwhs}
const streams = st => arr(st.circuit_power ?? st.circuit_usages ?? [st]);
const points = s => arr(s.power ?? s.usage ?? s.usages);
const watts = u => u.average_power_kw != null ? u.average_power_kw * 1000 : (u.power_watts ?? u.watts ?? null);

export class Emporia {
  constructor({ email, password, tokenFile }) {
    this.email = email;
    this.password = password;
    this.tokenFile = tokenFile;
    this.tok = null;           // {id, access, refresh, exp}
    this.pending = null;
    this.meta = null;          // devices + channels, refreshed hourly
    this.metaAt = 0;
    try { this.tok = JSON.parse(fs.readFileSync(tokenFile, 'utf8')); } catch { /* none yet */ }
  }

  async cognito(body) {
    const res = await fetch(COGNITO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
      body: JSON.stringify({ ...body, ClientId: CLIENT_ID }),
      signal: AbortSignal.timeout(15000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.AuthenticationResult) {
      const kind = String(j.__type || '').split('#').pop();
      throw new Error(`Emporia sign-in failed: ${kind || res.status}${j.message ? ` (${j.message})` : ''}`);
    }
    return j.AuthenticationResult;
  }

  saveTokens() {
    fs.mkdirSync(path.dirname(this.tokenFile), { recursive: true });
    fs.writeFileSync(this.tokenFile, JSON.stringify(this.tok), { mode: 0o600 });
  }

  async idToken() {
    if (this.tok && this.tok.exp - Date.now() > 5 * 60_000) return this.tok.id;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      let r;
      if (this.tok?.refresh) {
        try { r = await this.cognito({ AuthFlow: 'REFRESH_TOKEN_AUTH', AuthParameters: { REFRESH_TOKEN: this.tok.refresh } }); }
        catch { r = null; } // refresh token expired/revoked: fall back to a password sign-in
      }
      if (!r) {
        if (!this.email || !this.password) throw new Error('Set EMPORIA_EMAIL and EMPORIA_PASSWORD in .env');
        r = await this.cognito({ AuthFlow: 'USER_PASSWORD_AUTH', AuthParameters: { USERNAME: this.email, PASSWORD: this.password } });
      }
      this.tok = { id: r.IdToken, access: r.AccessToken, refresh: r.RefreshToken || this.tok?.refresh, exp: Date.now() + (r.ExpiresIn || 3600) * 1000 };
      this.saveTokens();
      return this.tok.id;
    })().finally(() => { this.pending = null; });
    return this.pending;
  }

  async get(p, params = {}, retry = true) {
    const url = new URL(API + p);
    for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v);
    const res = await fetch(url, { headers: { Authorization: await this.idToken(), Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
    if (res.status === 401 && retry) { this.tok = { ...this.tok, exp: 0 }; return this.get(p, params, false); }
    if (!res.ok) throw new Error(`Emporia ${p} -> HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
    return res.json();
  }

  // ------------------------------------------------------------------ inventory (hourly)
  async inventory() {
    if (this.meta && Date.now() - this.metaAt < 3600_000) return this.meta;
    const [devR, chR] = await Promise.all([
      this.get('/v1/customers/devices'),
      this.get('/v1/customers/devices/channels').catch(() => null),
    ]);
    const devices = arr(devR?.devices ?? devR).map(d => ({
      id: d.device_id ?? d.deviceId ?? d.manufacturerDeviceId, gid: d.device_gid ?? d.deviceGid,
      type: d.device_type ?? d.deviceType ?? '', name: d.display_name ?? d.name ?? d.model ?? 'Device', model: d.model ?? '',
    })).filter(d => d.id);
    // Channels: Mains_A/B/C legs, Branch_n circuits, Merged groups. The combined "Mains" is not queryable.
    const channelsByDevice = {};
    const rawCh = arr(chR?.devices ?? chR?.channels ?? chR);
    for (const entry of rawCh) {
      const devId = entry.device_id ?? entry.deviceId;
      const list = arr(entry.channels ?? (entry.channel_id ? [entry] : []));
      for (const c of list) {
        const id = c.channel_id ?? c.channelId;
        if (!id) continue;
        (channelsByDevice[c.device_id ?? devId] ||= []).push({
          id, name: c.display_name ?? c.name ?? id, parent: c.parent_channel_id ?? null,
          children: arr(c.child_channel_ids), usable: c.usableAsCircuitId ?? id !== 'Mains',
        });
      }
    }
    this.meta = { devices, channelsByDevice };
    this.metaAt = Date.now();
    return this.meta;
  }

  // ------------------------------------------------------------------ the snapshot the dashboard uses
  // Whole-home only: a Utility Connect (smart-meter reader, id starts with "Z") or a Vue's mains legs.
  async meterSeries(dev, legs, start, end, kind, resolution) {
    const util = /^Z/i.test(dev.id) || /UTILITY/i.test(dev.type);
    const family = util ? 'utility-connects' : 'energy-monitors/circuits';
    const params = { device_ids: dev.id, start: iso(start), end: iso(end), [`${kind}_resolution`]: resolution };
    if (!util) params.circuit_ids = legs.join(',');
    const r = await this.get(`/v1/devices/${family}/usages/${kind}`, params);
    // Sum every stream (mains legs / meter channels) per interval.
    const by = new Map();
    for (const st of arr(r?.success)) for (const leg of streams(st)) for (const u of points(leg)) {
      const v = kind === 'power' ? watts(u) : u.energy_kwhs;
      const k = u.interval?.start; if (!k || v == null) continue;
      const e = by.get(k) || { t: Date.parse(k), v: 0, partial: false, volts: [] };
      e.v += v; e.partial ||= !!u.partial; if (u.volts) e.volts.push(u.volts); by.set(k, e);
    }
    if (!by.size && arr(r?.error).length) throw new Error(`Emporia: ${r.error[0].message || 'usage error'}`);
    return [...by.values()].sort((a, b) => a.t - b.t);
  }

  async snapshot() {
    const { devices, channelsByDevice } = await this.inventory();
    const meters = devices.filter(d => /MONITOR|UTILITY/i.test(d.type) || /^[0XAFZ]/.test(d.id));
    const evses = devices.filter(d => /EV/i.test(d.type) || /^D/.test(d.id));
    const now = Date.now();
    const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    const out = { source: 'emporia', monitors: [], ev: [] };

    const m = meters[0];
    if (m) {
      const legs = (channelsByDevice[m.id] || []).map(c => c.id).filter(id => /^Mains_/i.test(id));
      if (!legs.length) legs.push('Mains_A', 'Mains_B');
      const [minute, trace, hourly, daily] = await Promise.all([
        this.meterSeries(m, legs, now - 20 * 60_000, now, 'power', 'MINUTES'),
        this.meterSeries(m, legs, now - 864e5, now, 'power', 'FIFTEEN_MINUTES').catch(() => []),
        this.meterSeries(m, legs, midnight, now, 'energy', 'HOURS').catch(() => []),
        this.meterSeries(m, legs, midnight.getTime() - 30 * 864e5, now, 'energy', 'DAYS').catch(() => []),
      ]);
      const last = [...minute].reverse().find(x => !x.partial) || minute[minute.length - 1];
      out.monitors.push({
        id: m.id, name: m.name, model: m.model,
        nowW: last ? Math.round(last.v) : null, at: last ? new Date(last.t + 60_000).toISOString() : null,
        volts: last?.volts?.length ? Math.round(last.volts.reduce((a, b) => a + b, 0) / last.volts.length * 10) / 10 : null,
        trace: trace.map(x => ({ t: x.t, w: Math.round(x.v), partial: x.partial })),
        hourly: hourly.map(x => ({ t: x.t, kwh: x.v, partial: x.partial })),
        daily: daily.map(x => ({ t: x.t, kwh: x.v, partial: x.partial })),
      });
    }

    if (evses.length) {
      const ids = evses.map(e => e.id).join(',');
      const [det, pow, energy] = await Promise.all([
        this.get('/v1/devices/evses', { device_ids: ids }).catch(() => null),
        this.get('/v1/devices/evses/usages/power', { device_ids: ids, start: iso(now - 864e5), end: iso(now), power_resolution: 'FIFTEEN_MINUTES' }).catch(() => null),
        this.get('/v1/devices/evses/usages/energy', { device_ids: ids, start: iso(midnight), end: iso(now), energy_resolution: 'DAYS' }).catch(() => null),
      ]);
      const series = {}, todayKwh = {};
      for (const st of arr(pow?.success)) for (const leg of streams(st)) for (const u of points(leg)) {
        const w = watts(u); const k = u.interval?.start;
        if (w == null || !k) continue;
        (series[st.device_id] ||= []).push({ t: Date.parse(k), w: Math.round(w), amps: u.amps ?? null, partial: !!u.partial });
      }
      for (const st of arr(energy?.success)) for (const leg of streams(st)) for (const u of points(leg)) todayKwh[st.device_id] = (todayKwh[st.device_id] || 0) + (u.energy_kwhs || 0);
      const details = arr(det?.success);
      out.ev = evses.map(e => {
        const d = details.find(x => String(x.deviceGid ?? x.device_gid) === String(e.gid) || x.device_id === e.id) || {};
        const tr = (series[e.id] || []).sort((a, b) => a.t - b.t);
        const lastW = tr.length ? tr[tr.length - 1].w : null;
        return {
          id: e.id, name: e.name,
          on: d.charger_on ?? d.chargerOn ?? null,
          amps: d.charge_rate_amps ?? d.chargingRate ?? null, maxAmps: d.max_charge_rate_amps ?? d.maxChargingRate ?? null,
          connected: d.vehicle_connected ?? null, charging: d.vehicle_charging ?? null,
          status: d.status ?? d.charger_status ?? null, w: lastW, trace: tr, todayKwh: todayKwh[e.id] ?? null,
        };
      });
    }
    return out;
  }
}
