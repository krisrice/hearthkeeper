import https from 'node:https';
import http from 'node:http';

// Talks to a UniFi OS console. Two auth modes:
//  - session: POST /api/auth/login, cookie + CSRF; unlocks the classic (rich) endpoints
//  - apiKey:  X-API-KEY header; official integration API (less detail)
export class UniFiClient {
  constructor({ host, site, username, password, apiKey, console: consoleName }) {
    this.base = new URL(host);
    // Cloud mode: a Site Manager key from unifi.ui.com, relayed to the console via api.ui.com's connector.
    this.cloud = /(^|\.)ui\.com$/i.test(this.base.hostname) || !!consoleName;
    if (this.cloud) this.base = new URL('https://api.ui.com');
    this.consoleName = consoleName;
    this.prefix = null;          // '/v1/connector/consoles/<id>' once resolved
    this.siteCache = null;
    this.statsCache = new Map(); // deviceId -> {at, value}
    this.detailCache = new Map(); // deviceId -> {at, value}: uplink + radio channels, rarely change
    this.site = site;
    this.username = username;
    this.password = password;
    this.apiKey = apiKey;
    this.mode = username && password && !this.cloud ? 'session' : 'apiKey';
    this.cookie = '';
    this.csrf = '';
    this.loggingIn = null;
    this.agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });
  }

  raw(pathname, { method = 'GET', body, headers = {}, timeout = 15000, noPrefix = false } = {}) {
    const url = new URL((this.cloud && !noPrefix ? this.prefix : '') + pathname, this.base);
    const lib = url.protocol === 'http:' ? http : https;
    const h = { Accept: 'application/json', ...headers };
    if (this.mode === 'apiKey') h['X-API-KEY'] = this.apiKey;
    if (this.cookie) h.Cookie = this.cookie;
    if (this.csrf) h['X-CSRF-Token'] = this.csrf;
    let payload;
    if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body));
      h['Content-Type'] = 'application/json';
      h['Content-Length'] = payload.length;
    }
    return new Promise((resolve, reject) => {
      const req = lib.request(url, { method, headers: h, agent: url.protocol === 'https:' ? this.agent : undefined, timeout }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('timeout', () => req.destroy(new Error(`UniFi request timed out: ${pathname}`)));
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async login() {
    if (this.mode !== 'session') return;
    if (this.loggingIn) return this.loggingIn;
    this.loggingIn = (async () => {
      this.cookie = ''; this.csrf = '';
      const res = await this.raw('/api/auth/login', {
        method: 'POST',
        body: { username: this.username, password: this.password, rememberMe: true },
      });
      if (res.status !== 200) throw new Error(`UniFi login failed (HTTP ${res.status})`);
      const set = [].concat(res.headers['set-cookie'] || []);
      this.cookie = set.map(c => c.split(';')[0]).join('; ');
      this.csrf = res.headers['x-csrf-token'] || res.headers['x-updated-csrf-token'] || '';
    })().finally(() => { this.loggingIn = null; });
    return this.loggingIn;
  }

  async resolveConsole() {
    const res = await this.raw('/v1/hosts?pageSize=100', { noPrefix: true });
    if (res.status === 401) throw new Error('api.ui.com rejected the API key (401)');
    if (res.status !== 200) throw new Error(`api.ui.com /v1/hosts -> HTTP ${res.status}`);
    const hosts = JSON.parse(res.body.toString('utf8')).data || [];
    const nameOf = h => h.reportedState?.name || h.reportedState?.hostname || '';
    const want = (this.consoleName || '').toLowerCase();
    const consoles = hosts.filter(h => h.type === 'console');
    const host = want
      ? consoles.find(h => h.id.toLowerCase() === want || nameOf(h).toLowerCase() === want) ||
        consoles.find(h => nameOf(h).toLowerCase().includes(want))
      : consoles.length === 1 ? consoles[0] : null;
    if (!host) {
      throw new Error(`Set UNIFI_CONSOLE to one of: ${consoles.map(nameOf).join(', ') || '(no consoles found)'}`);
    }
    this.hostId = host.id;
    this.location = host.reportedState?.location || null; // {lat, long, text}
    this.prefix = `/v1/connector/consoles/${host.id}`;
    console.log(`[unifi] cloud connector -> ${nameOf(host)}`);
  }

  async consoleLocation() {
    if (!this.cloud) return null;
    if (!this.prefix) await this.request('/proxy/network/integration/v1/info');
    return this.location;
  }

  async request(pathname, opts = {}) {
    if (this.cloud && !this.prefix) {
      this.resolving ||= this.resolveConsole().finally(() => { this.resolving = null; });
      await this.resolving;
    }
    if (this.mode === 'session' && !this.cookie) await this.login();
    let res = await this.raw(pathname, opts);
    if ((res.status === 401 || res.status === 403) && this.mode === 'session') {
      await this.login();
      res = await this.raw(pathname, opts);
    }
    const upd = res.headers['x-updated-csrf-token'];
    if (upd) this.csrf = upd;
    return res;
  }

  async json(pathname) {
    const res = await this.request(pathname);
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`UniFi ${pathname} redirected (HTTP ${res.status}) — UNIFI_HOST looks like a web UI, not an API`);
    }
    if (res.status === 429) throw new Error('UniFi rate limit hit (HTTP 429) — backing off');
    if (res.status !== 200) {
      let detail = '';
      try { detail = JSON.parse(res.body.toString('utf8')).message || ''; } catch { /* not json */ }
      const err = new Error(`UniFi ${pathname} -> HTTP ${res.status}${detail ? `: ${detail.slice(0, 120)}` : ''}`);
      err.status = res.status;
      throw err;
    }
    const j = JSON.parse(res.body.toString('utf8'));
    return j && Array.isArray(j.data) && j.meta ? j.data : j; // classic API wraps in {meta,data}
  }

  // ---------------------------------------------------------------- Cloud aggregates (Site Manager API)
  async cloudJson(pathname) {
    if (!this.prefix) await this.request('/proxy/network/integration/v1/info'); // resolves hostId
    const res = await this.raw(pathname, { noPrefix: true, timeout: 30000 });
    if (res.status === 429) throw new Error('api.ui.com rate limit (HTTP 429)');
    if (res.status !== 200) throw new Error(`api.ui.com ${pathname} -> HTTP ${res.status}`);
    return JSON.parse(res.body.toString('utf8')).data || [];
  }

  // ISP quality samples. type '5m' = last ~24h, '1h' = last ~30 days.
  async ispMetrics(type) {
    const all = await this.cloudJson(`/v1/isp-metrics/${type}${type === '1h' ? '?duration=30d' : ''}`);
    const mine = all.find(s => s.hostId === this.hostId);
    return (mine?.periods || []).map(p => {
      const w = p.data?.wan || {};
      return {
        t: Date.parse(p.metricTime), lat: w.avgLatency ?? null, maxLat: w.maxLatency ?? null,
        loss: w.packetLoss ?? null, uptime: w.uptime ?? null, downtime: w.downtime ?? null,
        downBps: w.download_kbps != null ? w.download_kbps * 1000 : null, upBps: w.upload_kbps != null ? w.upload_kbps * 1000 : null,
        isp: w.ispName || '',
      };
    });
  }

  async siteStats() {
    const sites = await this.cloudJson('/v1/sites');
    const s = sites.find(x => x.hostId === this.hostId);
    const st = s?.statistics || {};
    return {
      counts: st.counts || {}, txRetry: st.percentages?.txRetry ?? null, wanUptime: st.percentages?.wanUptime ?? null,
      isp: st.ispInfo?.name || '',
    };
  }

  // ---------------------------------------------------------------- Network
  async network() {
    return this.mode === 'session' ? this.networkClassic() : this.networkIntegration();
  }

  async networkClassic() {
    const s = encodeURIComponent(this.site);
    const [health, clients, devices] = await Promise.all([
      this.json(`/proxy/network/api/s/${s}/stat/health`),
      this.json(`/proxy/network/api/s/${s}/stat/sta`),
      this.json(`/proxy/network/api/s/${s}/stat/device`),
    ]);
    const sub = Object.fromEntries(health.map(h => [h.subsystem, h]));
    const wan = sub.wan || {}, www = sub.www || {}, wlan = sub.wlan || {}, lan = sub.lan || {};
    const gwStats = wan['gw_system-stats'] || {};

    const macToId = Object.fromEntries(devices.map(d => [String(d.mac).toLowerCase(), d._id || d.mac]));
    const devs = devices.map(d => ({
      id: d._id || d.mac,
      uplinkId: macToId[String(d.uplink?.uplink_mac || d.last_uplink?.uplink_mac || '').toLowerCase()] || null,
      name: d.name || d.model || d.mac,
      type: deviceType(d.type),
      model: d.model_name || d.model || '',
      online: d.state === 1,
      clients: d.num_sta ?? d['user-num_sta'] ?? 0,
      upgradable: !!d.upgradable,
      version: d.version || '',
      cpu: num(d['system-stats']?.cpu),
      mem: num(d['system-stats']?.mem),
      tempC: num(d.general_temperature ?? d.temperatures?.find?.(t => /cpu|board|local/i.test(t.name))?.value),
      radios: (d.radio_table_stats || []).map(r => ({
        ghz: { ng: 2.4, na: 5, '6e': 6, wifi6e: 6 }[r.radio] ?? null,
        retries: r.tx_packets > 0 ? Math.round(1000 * (r.tx_retries || 0) / (r.tx_packets + (r.tx_retries || 0))) / 10 : null,
        clients: r.num_sta ?? null, channel: r.channel ?? null, util: num(r.cu_total),
      })),
      uptimeSec: d.uptime ?? null,
      ip: d.ip || '',
    }));
    const gw = devs.find(d => d.type === 'gateway') || null;

    return {
      source: 'unifi',
      wan: {
        status: wan.status || 'unknown',
        internet: www.status ? www.status === 'ok' : wan.status === 'ok',
        isp: wan.isp_name || wan.isp_organization || '',
        ip: wan.wan_ip || '',
        latencyMs: num(www.latency),
        drops: num(www.drops),
        downBps: num(wan['rx_bytes-r']) != null ? wan['rx_bytes-r'] * 8 : null,
        upBps: num(wan['tx_bytes-r']) != null ? wan['tx_bytes-r'] * 8 : null,
        speedtest: www.xput_down ? { down: www.xput_down, up: www.xput_up, ping: www.speedtest_ping, at: www.speedtest_lastrun } : null,
        uptimeSec: num(www.uptime) ?? num(gwStats.uptime),
      },
      gateway: gw && {
        ...gw,
        cpu: gw.cpu ?? num(gwStats.cpu),
        mem: gw.mem ?? num(gwStats.mem),
        uptimeSec: gw.uptimeSec ?? num(gwStats.uptime),
      },
      subsystems: health.map(h => ({ name: h.subsystem, status: h.status })),
      devices: devs,
      clients: clients.map(c => ({
        id: c.mac,
        name: c.name || c.hostname || c.oui || c.mac,
        ip: c.ip || c.last_ip || '',
        mac: c.mac,
        vendor: c.oui || '',
        wired: !!c.is_wired,
        signal: num(c.signal),
        satisfaction: num(c.satisfaction),
        essid: c.essid || '',
        uplinkId: macToId[String(c.ap_mac || c.sw_mac || '').toLowerCase()] || null,
        rxBps: (num(c['rx_bytes-r']) || num(c['wired-rx_bytes-r']) || 0) * 8,
        txBps: (num(c['tx_bytes-r']) || num(c['wired-tx_bytes-r']) || 0) * 8,
        uptimeSec: num(c.uptime),
        guest: !!c.is_guest,
      })),
      counts: {
        wlanUsers: wlan.num_user ?? null,
        lanUsers: lan.num_user ?? null,
      },
    };
  }

  async networkIntegration() {
    if (!this.siteCache) {
      const sites = await this.json('/proxy/network/integration/v1/sites');
      const list = sites.data || sites;
      this.siteCache = list.find(s => s.internalReference === this.site || s.name === this.site) || list[0];
      if (!this.siteCache) throw new Error('No UniFi sites found');
    }
    const site = this.siteCache;
    const base = `/proxy/network/integration/v1/sites/${site.id}`;
    const [devR, cliR] = await Promise.all([
      this.json(`${base}/devices?limit=200`),
      this.json(`${base}/clients?limit=200`),
    ]);
    const devices = devR.data || devR;
    const clients = cliR.data || cliR;
    // Per-device stats are one request each; cache them (gateway 20s, others 60s) to stay polite.
    const stats = await Promise.all(devices.map(async d => {
      const hit = this.statsCache.get(d.id);
      const ttl = /Dream|UDM|UCG|UXG|Gateway/i.test(d.model || '') ? 20_000 : 60_000;
      if (hit && Date.now() - hit.at < ttl) return hit.value;
      const value = await this.json(`${base}/devices/${d.id}/statistics/latest`).catch(() => hit?.value || {});
      this.statsCache.set(d.id, { at: Date.now(), value });
      return value;
    }));
    // Device details (uplink + channels): refreshed every 10 min, two at a time, to respect rate limits.
    const stale = devices.filter(d => { const h = this.detailCache.get(d.id); return !h || Date.now() - h.at > 600_000; });
    for (let i = 0; i < stale.length; i += 2) {
      await Promise.all(stale.slice(i, i + 2).map(async d => {
        try { this.detailCache.set(d.id, { at: Date.now(), value: await this.json(`${base}/devices/${d.id}`) }); }
        catch { /* keep the previous copy; retried next cycle */ }
      }));
    }
    const perDevice = {};
    for (const c of clients) if (c.uplinkDeviceId) perDevice[c.uplinkDeviceId] = (perDevice[c.uplinkDeviceId] || 0) + 1;

    const devs = devices.map((d, i) => {
      const st = stats[i] || {};
      const feats = d.features || [];
      const type = /UDM|UDR|UCG|UXG|USG|UX|Dream|Gateway/i.test(d.model || '') ? 'gateway'
        : feats.includes('accessPoint') ? 'ap' : feats.includes('switching') ? 'switch' : 'other';
      return {
        id: d.id, name: d.name || d.model, type, model: d.model || '',
        online: d.state === 'ONLINE', clients: perDevice[d.id] ?? 0, upgradable: !!d.firmwareUpdatable, version: d.firmwareVersion || '',
        cpu: num(st.cpuUtilizationPct), mem: num(st.memoryUtilizationPct), tempC: null,
        uptimeSec: num(st.uptimeSec), ip: d.ipAddress || '',
        uplinkRx: num(st.uplink?.rxRateBps), uplinkTx: num(st.uplink?.txRateBps),
        uplinkId: this.detailCache.get(d.id)?.value?.uplink?.deviceId || null,
        radios: (st.interfaces?.radios || []).map(r => {
          const cfg = (this.detailCache.get(d.id)?.value?.interfaces?.radios || []).find(x => x.frequencyGHz === r.frequencyGHz) || {};
          return { ghz: r.frequencyGHz ?? null, retries: num(r.txRetriesPct), clients: null, channel: cfg.channel ?? null, width: cfg.channelWidthMHz ?? null, util: null };
        }),
      };
    });
    const gw = devs.find(d => d.type === 'gateway') || null;
    const now = Date.now();
    return {
      source: 'unifi',
      wan: {
        status: gw?.online ? 'ok' : 'unknown',
        internet: gw ? gw.online : null,
        isp: '', ip: '', latencyMs: null, drops: null,
        downBps: gw?.uplinkRx ?? null, upBps: gw?.uplinkTx ?? null,
        speedtest: null, uptimeSec: gw?.uptimeSec ?? null,
      },
      gateway: gw,
      subsystems: [],
      devices: devs,
      clients: clients.map(c => ({
        id: c.id, name: c.name || c.macAddress, ip: c.ipAddress || '', mac: c.macAddress || '',
        vendor: '', wired: c.type === 'WIRED', signal: null, satisfaction: null, essid: '', uplinkId: c.uplinkDeviceId || null,
        rxBps: 0, txBps: 0,
        uptimeSec: c.connectedAt ? Math.round((now - Date.parse(c.connectedAt)) / 1000) : null,
        guest: false,
      })),
      counts: {},
    };
  }

  // ---------------------------------------------------------------- Protect
  async protect() {
    return this.mode === 'session' ? this.protectClassic() : this.protectIntegration();
  }

  async protectClassic() {
    const boot = await this.json('/proxy/protect/api/bootstrap');
    const since = Date.now() - 24 * 3600 * 1000;
    const events = await this.json(
      `/proxy/protect/api/events?start=${since}&end=${Date.now()}&limit=60&orderDirection=DESC` +
      '&types=motion&types=smartDetectZone&types=smartDetectLine&types=ring'
    ).catch(() => []);
    const cams = (boot.cameras || []).map(c => ({
      id: c.id,
      name: c.name || c.marketName || c.type,
      model: c.marketName || c.type || '',
      online: c.state === 'CONNECTED',
      recording: !!c.isRecording,
      recordingMode: c.recordingSettings?.mode || '',
      isDark: !!c.isDark,
      motionNow: !!c.isMotionDetected,
      lastMotion: c.lastMotion || null,
      lastRing: c.lastRing || null,
      doorbell: !!c.featureFlags?.isDoorbell || !!c.featureFlags?.hasChime,
    }));
    const byId = Object.fromEntries(cams.map(c => [c.id, c.name]));
    const nvr = boot.nvr || {};
    const st = nvr.storageInfo || nvr.systemInfo?.storage || {};
    const size = st.totalSize ?? st.size, used = st.totalSpaceUsed ?? st.used;
    return {
      source: 'unifi',
      nvr: {
        name: nvr.name || 'NVR',
        storageUsed: used ?? null,
        storageTotal: size ?? null,
        uptimeSec: nvr.uptime ? Math.round(nvr.uptime / 1000) : null,
        version: nvr.version || '',
      },
      cameras: cams,
      events: (Array.isArray(events) ? events : []).map(ev => ({
        id: ev.id,
        type: ev.type,
        cameraId: ev.camera,
        cameraName: byId[ev.camera] || 'Unknown camera',
        start: ev.start,
        smartTypes: ev.smartDetectTypes || [],
        score: ev.score ?? null,
      })),
    };
  }

  async protectIntegration() {
    const [cams, nvrs] = await Promise.all([
      this.json('/proxy/protect/integration/v1/cameras'),
      this.json('/proxy/protect/integration/v1/nvrs').catch(() => null),
    ]);
    const nvr = Array.isArray(nvrs) ? nvrs[0] : nvrs;
    return {
      source: 'unifi',
      nvr: { name: nvr?.name || 'NVR', storageUsed: null, storageTotal: null, uptimeSec: null, version: '' },
      cameras: (cams || []).map(c => ({
        id: c.id, name: c.name, model: c.modelKey || '', online: c.state === 'CONNECTED',
        recording: c.state === 'CONNECTED', recordingMode: '', isDark: false, motionNow: false,
        lastMotion: null, lastRing: null, doorbell: !!c.featureFlags?.hasChime,
      })),
      events: [],
      eventsUnavailable: true, // the integration API has no event history (websocket only)
    };
  }

  async snapshot(cameraId) {
    const id = encodeURIComponent(cameraId);
    const p = this.mode === 'session'
      ? `/proxy/protect/api/cameras/${id}/snapshot?w=640&h=360&ts=${Date.now()}`
      : `/proxy/protect/integration/v1/cameras/${id}/snapshot`;
    const res = await this.request(p, { headers: { Accept: 'image/jpeg' }, timeout: 15000 });
    if (res.status !== 200) throw new Error(`snapshot HTTP ${res.status}`);
    return { type: res.headers['content-type'] || 'image/jpeg', body: res.body };
  }
}

function deviceType(t) {
  return { ugw: 'gateway', udm: 'gateway', uxg: 'gateway', usw: 'switch', uap: 'ap' }[t] || t || 'other';
}
function num(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
