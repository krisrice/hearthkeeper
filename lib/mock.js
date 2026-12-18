// Plausible fake data so the dashboard is alive before credentials are configured.
const r = (a, b) => a + Math.random() * (b - a);
const ri = (a, b) => Math.floor(r(a, b + 1));
const pick = a => a[ri(0, a.length - 1)];
const t0 = Date.now();

const CLIENTS = [
  ['Living Room TV', 'LG Electronics', true], ['Office Desktop', 'Dell', true], ['MacBook Pro', 'Apple', false],
  ['iPhone', 'Apple', false], ['iPad Kitchen', 'Apple', false], ['PlayStation 5', 'Sony', true],
  ['Nest Thermostat', 'Google', false], ['Sonos Kitchen', 'Sonos', false], ['Sonos Den', 'Sonos', false],
  ['Work Laptop', 'Lenovo', false], ['Pixel 9', 'Google', false], ['Synology NAS', 'Synology', true],
  ['Hue Bridge', 'Signify', true], ['Ring Chime', 'Amazon', false], ['Echo Dot', 'Amazon', false],
  ['Garage Opener', 'Chamberlain', false], ['Printer', 'Brother', false], ['Kindle', 'Amazon', false],
  ['Apple TV Den', 'Apple', true], ['Robot Vacuum', 'iRobot', false],
];
const live = CLIENTS.map(([name, vendor, wired], i) => ({
  id: `aa:bb:cc:00:00:${String(i).padStart(2, '0')}`, name, vendor, wired,
  base: wired ? r(0.2e6, 40e6) : r(0.01e6, 8e6), uptime: ri(600, 9 * 86400),
  site: wired ? (i % 3 ? 'sw1' : 'sw2') : ['ap1', 'ap1', 'ap2', 'ap3'][i % 4],
  signal: wired ? null : ri(-78, -42), present: Math.random() > 0.08,
}));

export function mockNetwork() {
  for (const c of live) {
    if (Math.random() < 0.03) c.present = !c.present;
    if (!c.wired && Math.random() < 0.04) c.site = pick(['ap1', 'ap2', 'ap3'].filter(s => s !== c.site)); // roam
  }
  const clients = live.filter(c => c.present).map(c => {
    const burst = Math.random() < 0.15 ? r(3, 30) : 1;
    return {
      id: c.id, name: c.name, ip: `192.168.1.${10 + parseInt(c.id.slice(-2), 10)}`, mac: c.id, vendor: c.vendor,
      wired: c.wired, signal: c.signal == null ? null : c.signal + ri(-3, 3),
      satisfaction: c.wired ? 100 : Math.max(20, Math.min(100, 100 + (c.signal + 45) * 1.8 + ri(-5, 5))),
      essid: c.wired ? '' : pick(['Hearth', 'Hearth', 'Hearth-IoT']), uplinkId: c.site,
      rxBps: c.base * burst * r(0.3, 1.2), txBps: c.base * burst * r(0.05, 0.4),
      uptimeSec: c.uptime + Math.round((Date.now() - t0) / 1000), guest: false,
    };
  });
  const down = clients.reduce((s, c) => s + c.rxBps, 0), up = clients.reduce((s, c) => s + c.txBps, 0);
  const devices = [
    { uplinkId: null, id: 'gw', name: 'Dream Machine Pro', type: 'gateway', model: 'UDM Pro', online: true, clients: 0, upgradable: false, version: '4.1.13', cpu: ri(8, 35), mem: ri(55, 68), tempC: ri(48, 61), uptimeSec: 23 * 86400 + 4000, ip: '192.168.1.1' },
    { uplinkId: 'gw', id: 'sw1', name: 'Core Switch', type: 'switch', model: 'USW Pro 24 PoE', online: true, clients: 9, upgradable: true, version: '7.1.26', cpu: ri(5, 20), mem: ri(30, 45), tempC: ri(40, 52), uptimeSec: 23 * 86400, ip: '192.168.1.2' },
    { uplinkId: 'sw1', id: 'sw2', name: 'Office Switch', type: 'switch', model: 'USW Flex Mini', online: true, clients: 3, upgradable: false, version: '2.1.6', cpu: null, mem: null, tempC: null, uptimeSec: 11 * 86400, ip: '192.168.1.3' },
    { uplinkId: 'sw1', id: 'ap1', name: 'AP Living Room', type: 'ap', model: 'U7 Pro', online: true, clients: ri(5, 9), upgradable: false, version: '8.0.19', cpu: ri(5, 25), mem: ri(40, 60), tempC: null, uptimeSec: 23 * 86400, ip: '192.168.1.4', radios: [{ ghz: 2.4, retries: r(3, 8), channel: 1 }, { ghz: 5, retries: r(0, 3), channel: 36 }, { ghz: 6, retries: r(0, 1), channel: 37 }] },
    { uplinkId: 'sw1', id: 'ap2', name: 'AP Upstairs', type: 'ap', model: 'U6 Lite', online: true, clients: ri(2, 6), upgradable: true, version: '6.6.77', cpu: ri(5, 25), mem: ri(40, 60), tempC: null, uptimeSec: 9 * 86400, ip: '192.168.1.5', radios: [{ ghz: 2.4, retries: r(14, 26), channel: 6 }, { ghz: 5, retries: r(4, 9), channel: 36 }] },
    { uplinkId: 'ap1', id: 'ap3', name: 'AP Garage', type: 'ap', model: 'U6 Mesh', online: Math.random() > 0.15, clients: ri(0, 2), upgradable: false, version: '6.6.77', cpu: null, mem: null, tempC: null, uptimeSec: 2 * 86400, ip: '192.168.1.6', radios: [{ ghz: 2.4, retries: r(5, 12), channel: 11 }, { ghz: 5, retries: r(1, 4), channel: 149 }] },
  ];
  const latency = ri(9, 24) + (Math.random() < 0.1 ? ri(40, 120) : 0);
  return {
    source: 'demo',
    wan: {
      status: 'ok', internet: true, isp: 'Acme Fiber', ip: '203.0.113.7', latencyMs: latency, drops: 0,
      downBps: down, upBps: up, speedtest: { down: 941.2, up: 38.7, ping: 11, at: Math.floor(Date.now() / 1000) - 3 * 3600 },
      uptimeSec: 23 * 86400 + 4000,
    },
    gateway: devices[0],
    subsystems: ['wan', 'www', 'lan', 'wlan', 'vpn'].map(name => ({ name, status: name === 'vpn' ? 'unknown' : 'ok' })),
    devices, clients, counts: {},
  };
}

const CAMS = [
  ['Front Door', 'G4 Doorbell Pro', true], ['Driveway', 'G5 Bullet', false], ['Backyard', 'G4 Bullet', false],
  ['Garage', 'G5 Flex', false], ['Side Gate', 'G3 Instant', false], ['Porch', 'G5 Dome', false],
];
const camEvents = [];
let evSeq = 0;
function seedEvents(n, maxAgeMs) {
  for (let i = 0; i < n; i++) {
    const ci = ri(0, CAMS.length - 1);
    const kind = pick(['motion', 'smartDetectZone', 'smartDetectZone', 'ring']);
    if (kind === 'ring' && !CAMS[ci][2]) continue;
    camEvents.push({
      id: `ev${evSeq++}`, type: kind, cameraId: `cam${ci}`, cameraName: CAMS[ci][0],
      start: Date.now() - ri(0, maxAgeMs), smartTypes: kind === 'smartDetectZone' ? [pick(['person', 'person', 'vehicle', 'animal', 'package'])] : [],
      score: ri(40, 99),
    });
  }
}
seedEvents(30, 20 * 3600 * 1000);

export function mockProtect() {
  if (Math.random() < 0.35) seedEvents(1, 10_000);
  camEvents.sort((a, b) => b.start - a.start);
  camEvents.splice(60);
  const hour = new Date().getHours();
  return {
    source: 'demo',
    nvr: { name: 'UNVR', storageUsed: 6.1e12, storageTotal: 8e12, uptimeSec: 23 * 86400, version: '4.1.5' },
    cameras: CAMS.map(([name, model, doorbell], i) => {
      const last = camEvents.find(e => e.cameraId === `cam${i}`);
      return {
        id: `cam${i}`, name, model, doorbell, online: i !== 4 || Math.random() > 0.3, recording: i !== 4,
        recordingMode: 'always', isDark: hour < 7 || hour > 17, motionNow: !!last && Date.now() - last.start < 30_000,
        lastMotion: last?.start || null, lastRing: null,
      };
    }),
    events: camEvents.slice(),
  };
}

export function mockWeather(units, place) {
  const imp = units === 'imperial';
  const C = v => imp ? Math.round(v * 9 / 5 + 32) : Math.round(v);
  const today = new Date();
  const codes = [3, 61, 63, 2, 0, 71, 45];
  return {
    source: 'demo', place,
    units: imp ? { temp: '°F', wind: 'mph', precip: 'in', vis: 'mi' } : { temp: '°C', wind: 'km/h', precip: 'mm', vis: 'km' },
    current: {
      temp: C(4.5), feels: C(1.2), humidity: 82, isDay: today.getHours() > 7 && today.getHours() < 17,
      precip: 0.1, code: 61, cloud: 90, pressure: 1008, wind: imp ? 14 : 22, windDir: 220, gust: imp ? 27 : 43, uv: 1, visibility: imp ? 6 : 9.6,
    },
    hourly: Array.from({ length: 24 }, (_, i) => ({
      time: new Date(today.getTime() + i * 3600e3).toISOString(), temp: C(4 + Math.sin(i / 4) * 3), pop: ri(10, 80), code: pick([3, 61, 2]),
    })),
    daily: codes.map((code, i) => {
      const d = new Date(today.getTime() + i * 86400e3);
      return {
        date: d.toISOString().slice(0, 10), code, hi: C(6 - i + ri(0, 3)), lo: C(-1 - i / 2), pop: [70, 85, 60, 20, 5, 75, 40][i],
        precip: 0.2, sunrise: `${d.toISOString().slice(0, 10)}T07:41`, sunset: `${d.toISOString().slice(0, 10)}T16:58`, uv: 1, wind: imp ? 18 : 29,
      };
    }),
  };
}

export function mockNews() {
  const now = Date.now();
  const items = [
    ['Council approves new footbridge over the river', 'Local'], ['Storm system expected to bring heavy rain this weekend', 'Weather Desk'],
    ['Markets edge higher as inflation cools', 'Business'], ['Library extends winter hours through January', 'Local'],
    ['Researchers unveil faster battery chemistry', 'Science'], ['High school robotics team heads to nationals', 'Local'],
    ['Airline delays ease after holiday rush', 'Travel'], ['New trail network opens in state forest', 'Outdoors'],
  ];
  return { source: 'demo', items: items.map(([title, source], i) => ({ title, source, link: '#', summary: '', published: new Date(now - i * 47 * 60e3).toISOString() })), errors: [] };
}

export function mockSnapshotSvg(name) {
  const hue = [...name].reduce((s, ch) => s + ch.charCodeAt(0), 0) % 360;
  const t = new Date().toLocaleTimeString();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},25%,38%)"/><stop offset="1" stop-color="hsl(${hue},20%,16%)"/></linearGradient></defs>
  <rect width="640" height="360" fill="url(#g)"/>
  <path d="M0 270 L140 200 L260 240 L400 170 L640 250 L640 360 L0 360Z" fill="hsl(${hue},18%,12%)" opacity=".8"/>
  <rect x="380" y="150" width="120" height="110" fill="hsl(${hue},12%,22%)"/><polygon points="370,150 440,100 510,150" fill="hsl(${hue},12%,18%)"/>
  <rect x="425" y="200" width="30" height="60" fill="hsl(40,60%,55%)" opacity=".7"/>
  <text x="16" y="30" font-family="monospace" font-size="18" fill="#fff" opacity=".85">${name.toUpperCase()}</text>
  <text x="624" y="344" font-family="monospace" font-size="16" fill="#fff" opacity=".7" text-anchor="end">${t} · DEMO</text>
</svg>`;
}

export function mockInternet() {
  const now = Date.now(), step = 5 * 60_000;
  const recent = Array.from({ length: 288 }, (_, i) => {
    const t = Math.floor((now - (287 - i) * step) / step) * step;
    const h = new Date(t).getHours();
    const evening = h >= 19 && h <= 23 ? 6 : 0;
    const blip = i > 200 && i < 204;
    return { t, lat: Math.round(11 + evening + r(0, 4) + (blip ? 60 : 0)), maxLat: Math.round(14 + evening + r(0, 8) + (blip ? 120 : 0)),
      loss: blip ? r(1, 4) : 0, uptime: i === 202 ? 60 : 100, downtime: i === 202 ? 120 : 0 };
  });
  const days = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(now - (29 - i) * 864e5);
    const bad = i === 11 || i === 23;
    return { date: d.toISOString().slice(0, 10), lat: Math.round(r(11, 17)), maxLat: Math.round(r(20, bad ? 220 : 45)),
      loss: bad ? r(0.5, 2) : 0, uptimePct: bad ? r(97, 99.5) : 100, outageMin: bad ? ri(8, 40) : 0 };
  });
  return { source: 'demo', isp: 'Acme Fiber', recent, days, plan: { downBps: 1.2e9, upBps: 42e6 },
    site: { txRetry: 9.8, wanUptime: 99.86, counts: {} } };
}

export function mockPower() {
  const now = Date.now(), h = new Date().getHours();
  const mid = new Date(); mid.setHours(0, 0, 0, 0);
  const evAt = t => { const hr = new Date(t).getHours(); return hr >= 23 || hr < 3; };
  const step = 15 * 60_000;
  const trace = Array.from({ length: 96 }, (_, i) => {
    const t = Math.floor((now - (95 - i) * step) / step) * step, hr = new Date(t).getHours();
    const base = 420 + r(0, 120), heat = hr >= 6 && hr <= 9 || hr >= 17 && hr <= 22 ? r(1500, 3200) : r(200, 900);
    return { t, w: Math.round(base + heat + (evAt(t) ? 7200 : 0) + (Math.random() < 0.06 ? 4200 : 0)), partial: i === 95 };
  });
  const evTrace = trace.map(p => ({ t: p.t, w: evAt(p.t) ? 7150 : 0, partial: p.partial }));
  const hourly = Array.from({ length: h + 1 }, (_, i) => {
    const pts = trace.filter(p => p.t >= mid.getTime() + i * 3600e3 && p.t < mid.getTime() + (i + 1) * 3600e3);
    return { t: mid.getTime() + i * 3600e3, kwh: +(pts.reduce((s, p) => s + p.w, 0) / 4000 || r(0.5, 2)).toFixed(2), partial: i === h };
  });
  const daily = Array.from({ length: 31 }, (_, i) => ({ t: mid.getTime() - (30 - i) * 864e5, kwh: +(i === 30 ? hourly.reduce((s, x) => s + x.kwh, 0) : r(34, 58)).toFixed(1), partial: i === 30 }));
  const evNow = evAt(now);
  return {
    source: 'demo',
    monitors: [{ id: 'Z000DEMO', name: 'Utility Meter', model: 'Vue Utility Connect', nowW: trace[95].w, at: new Date(now).toISOString(), trace, hourly, daily }],
    ev: [{ id: 'D000DEMO', name: 'Garage Charger', on: true, amps: evNow ? 30 : 0, maxAmps: 40, connected: true, charging: evNow,
      status: evNow ? 'Charging' : 'Plugged in', w: evNow ? 7150 : 0, trace: evTrace, todayKwh: +(evTrace.filter(p => p.t >= mid.getTime()).reduce((s, p) => s + p.w, 0) / 4000).toFixed(1) }],
  };
}

export function mockClimate() {
  const empty = Math.random() < 0.25;
  return { source: 'demo', devices: [{
    sn: 'HM-DEMO', name: 'Bedroom Humidifier', model: 'HM713S', product: 'Dreo Smart Humidifier', mac: null, kind: 'humidifier',
    connected: true, on: !empty, rh: empty ? 31 : ri(36, 44), target: 45, mode: 'auto', fog: empty ? 0 : ri(1, 4), mist: !empty,
    hotFog: false, water: empty ? 'empty' : 'ok', waterPct: empty ? 0 : ri(20, 90), temp: ri(66, 71), workHours: 182, filterHours: null, keys: [],
  }] };
}
