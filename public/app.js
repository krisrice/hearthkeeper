// ============================================================================
// The Hearth — a house dashboard as a D&D party sheet
// ============================================================================
const POLL_MS = 15_000;
const SNAPSHOT_MS = 10_000;

const state = {
  realm: null,             // current realm id (property)
  cfg: null,
  data: null,
  pinned: null,            // {kind:'party'|'camera'|'client'|'device', key, sticky?} — overrides the tour
  pinnedAt: 0, pinnedRef: null,
  // The tour: the big sheet beside the map cycles through the party cards.
  cycle: { idx: 0, ms: 15_000, startedAt: Date.now(), hover: false, resumeAfter: 180_000 },
  rolls: [],               // derived network events (protect events come from API)
  prevClients: null,
  prevDevices: null,
  seenRolls: new Set(),
};

// ---------------------------------------------------------------- utilities
const $ = s => document.querySelector(s);
const rq = () => `realm=${encodeURIComponent(state.realm || '')}`;
const snapUrl = id => `/api/snapshot/${encodeURIComponent(id)}?${rq()}&t=${Date.now()}`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r0 = v => v == null || Number.isNaN(v) ? '—' : Math.round(v);
const days = s => s == null ? null : Math.floor(s / 86400);
const hash = s => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const d20 = seed => (hash(seed) % 20) + 1;
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(`hearth:${k}`)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(`hearth:${k}`, JSON.stringify(v)),
};

function mbps(bps) {
  if (bps == null) return '—';
  const m = bps / 1e6;
  if (m >= 100) return `${Math.round(m)}`;
  if (m >= 10) return m.toFixed(1);
  if (m >= 0.01) return m.toFixed(2);
  return '0';
}
function fmtRate(bps) {
  if (bps == null) return '—';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(2)} Gb/s`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} Mb/s`;
  if (bps >= 1e3) return `${Math.round(bps / 1e3)} kb/s`;
  return `${Math.round(bps)} b/s`;
}
function fmtDur(sec) {
  if (sec == null) return '—';
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
function ago(t) {
  if (!t) return '—';
  const s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3570) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
const hm = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const tb = b => b == null ? '—' : (b / 1e12).toFixed(1);
const signalPct = dbm => dbm == null ? null : clamp(Math.round((dbm + 90) * 100 / 45), 0, 100);

// ---------------------------------------------------------------- weather lore
const WMO = {
  0: ['Clear', '☀️'], 1: ['Mostly clear', '🌤️'], 2: ['Partly cloudy', '⛅'], 3: ['Overcast', '☁️'],
  45: ['Fog', '🌫️'], 48: ['Rime fog', '🌫️'], 51: ['Light drizzle', '🌦️'], 53: ['Drizzle', '🌦️'], 55: ['Heavy drizzle', '🌧️'],
  56: ['Freezing drizzle', '🌧️'], 57: ['Freezing drizzle', '🌧️'], 61: ['Light rain', '🌦️'], 63: ['Rain', '🌧️'], 65: ['Heavy rain', '🌧️'],
  66: ['Freezing rain', '🌧️'], 67: ['Freezing rain', '🌧️'], 71: ['Light snow', '🌨️'], 73: ['Snow', '🌨️'], 75: ['Heavy snow', '❄️'],
  77: ['Snow grains', '🌨️'], 80: ['Showers', '🌦️'], 81: ['Showers', '🌧️'], 82: ['Violent showers', '⛈️'], 85: ['Snow showers', '🌨️'],
  86: ['Snow showers', '❄️'], 95: ['Thunderstorm', '⛈️'], 96: ['Thunderstorm, hail', '⛈️'], 99: ['Thunderstorm, hail', '⛈️'],
};
const wx = code => WMO[code] || ['Unknown', '❔'];
const nightIcon = (code, isDay) => !isDay && code <= 1 ? '🌙' : wx(code)[1];

function weatherCreature(w) {
  const c = w.current, code = c.code;
  let name, type;
  if (code === 0) [name, type] = c.isDay ? ['Sun Sprite', 'Fey'] : ['Moon Wisp', 'Fey'];
  else if (code <= 2) [name, type] = ['Drifting Cloudling', 'Elemental'];
  else if (code === 3) [name, type] = ['Grey Shroud', 'Undead'];
  else if (code <= 48) [name, type] = ['Fog Phantom', 'Undead'];
  else if (code <= 57) [name, type] = ['Drizzle Imp', 'Fiend'];
  else if (code <= 64) [name, type] = ['Rain Elemental', 'Elemental'];
  else if (code <= 67) [name, type] = ['Greater Rain Elemental', 'Elemental'];
  else if (code <= 77 || code === 85 || code === 86) [name, type] = code >= 75 || code === 86 ? ['Snow Golem', 'Construct'] : ['Frost Wraith', 'Undead'];
  else if (code <= 82) [name, type] = ['Squall Harpy', 'Monstrosity'];
  else [name, type] = ['Thunderbird', 'Monstrosity'];
  const imp = w.units.wind === 'mph';
  const wind = imp ? c.wind : c.wind / 1.609;
  const size = wind < 5 ? 'Tiny' : wind < 10 ? 'Small' : wind < 18 ? 'Medium' : wind < 28 ? 'Large' : wind < 40 ? 'Huge' : 'Gargantuan';
  const tF = w.units.temp === '°F' ? c.temp : c.temp * 9 / 5 + 32;
  const law = (c.gust - c.wind) > (imp ? 10 : 16) ? 'Chaotic' : 'Lawful';
  const moral = code >= 65 || tF < 25 || tF > 95 ? 'Evil' : (tF >= 60 && tF <= 82 && code <= 2) ? 'Good' : 'Neutral';
  return { name, kind: `${size} ${type}, ${law === 'Lawful' && moral === 'Neutral' ? 'Lawful Neutral' : `${law} ${moral}`}` };
}

// ---------------------------------------------------------------- client lore
function clientGlyph(c) {
  if (c.mac && familiars().some(f => f.mac && f.mac === String(c.mac).toLowerCase())) return '💧';
  const n = `${c.name} ${c.vendor}`.toLowerCase();
  const rules = [
    [/iphone|pixel|galaxy|android|phone/, '📱'], [/ipad|tablet|kindle/, '📖'], [/macbook|mbp|laptop|thinkpad|lenovo|surface|xps/, '💻'],
    [/desktop|imac|pc\b|tower|workstation/, '🖥️'], [/tv|roku|chromecast|apple tv|shield|fire/, '📺'], [/playstation|xbox|switch|nintendo|steam/, '🎮'],
    [/sonos|echo|homepod|speaker|alexa/, '🔊'], [/nest|thermostat|ecobee/, '🌡️'], [/printer|brother|epson|canon/, '🖨️'],
    [/nas|synology|qnap|server|pi\b|raspberry/, '🗄️'], [/hue|lifx|light|bulb/, '💡'], [/cam|ring|doorbell/, '📷'],
    [/vacuum|roomba|irobot/, '🧹'], [/dreo|humidif/, '💧'], [/garage|opener|chamberlain|lock/, '🔐'], [/watch/, '⌚'],
  ];
  for (const [re, g] of rules) if (re.test(n)) return g;
  return c.wired ? '🔌' : '📶';
}
const hueOf = s => hash(s) % 360;
const portrait = (glyph, seed, size = '') =>
  `<span class="portrait ${size}" style="background:radial-gradient(circle at 35% 30%, hsl(${hueOf(seed)},45%,82%), hsl(${hueOf(seed)},35%,62%))">${glyph}</span>`;
const shieldSvg = `<svg viewBox="0 0 34 38"><path d="M17 1.5 L31.5 6 V17 C31.5 27 25 33.5 17 36.5 C9 33.5 2.5 27 2.5 17 V6 Z" fill="#f8ecd2" stroke="#8a6f4c" stroke-width="1.3"/><path d="M17 4.2 L29 8 V17 C29 25.5 23.5 31 17 33.7 C10.5 31 5 25.5 5 17 V8 Z" fill="none" stroke="#d6be8f" stroke-width=".8"/></svg>`;
const shield = (s, lg = '') => s ? `<span class="shield ${lg}" title="${esc(s.title || '')}">${shieldSvg}<span class="lbl">${esc(s.label)}</span><span class="val">${esc(s.value)}</span></span>` : '';

function hpBlock(hp) {
  if (!hp) return '';
  const pct = hp.max ? clamp((hp.pct ?? hp.cur / hp.max) * 100, 0, 100) : 0;
  const tone = hp.noTone ? '' : pct < 25 ? 'bad' : pct < 50 ? 'warn' : '';
  const tmpPct = hp.temp && hp.max ? clamp(hp.temp / hp.max * 100, 0, 100 - pct) : 0;
  return `<div class="hp"><b>${esc(hp.curText ?? r0(hp.cur))}</b>${hp.maxText === '' ? '' : `<span class="max">/ ${esc(hp.maxText ?? r0(hp.max))}</span>`}${hp.temp ? `<span class="tmp">+${esc(hp.tempText ?? hp.temp)}</span>` : ''}</div>
    <div class="bar"><i class="${tone}" style="width:${pct}%"></i>${tmpPct ? `<i class="t" style="width:${tmpPct}%"></i>` : ''}</div>`;
}

// ============================================================================
// Character sheets — each source becomes a party member
// ============================================================================
function wardenSheet(n) {
  if (!n || n.source === 'error') return errorSheet('warden', 'The Warden', '🛡️', 'Gateway Paladin', n?.error);
  const w = { ...n.wan }, online = n.devices.filter(d => d.online).length;
  const isum = internetSummary(state.data.internet);
  if (w.latencyMs == null && isum) w.latencyMs = isum.now;
  const lastIsp = state.data.internet?.recent?.slice(-1)[0];
  if (w.drops == null && lastIsp?.loss) w.drops = Math.round(lastIsp.loss);
  let hp = 100;
  if (w.internet === false) hp -= 70;
  if (w.latencyMs > 100) hp -= 25; else if (w.latencyMs > 50) hp -= 10;
  if (w.drops > 0) hp -= Math.min(20, w.drops * 2);
  hp -= (n.devices.length - online) * 5;
  hp = clamp(hp, 0, 100);
  const conds = [];
  if (w.internet === false) conds.push(['💀', 'Unconscious — internet down', 'bad']);
  if (w.latencyMs > 60) conds.push(['🐌', `Slowed — ${r0(w.latencyMs)} ms`, 'warn']);
  if (w.drops > 0) conds.push(['💫', `Staggered — ${w.drops} drops`, 'warn']);
  if (w.speedtest?.down > 500 || state.data.internet?.plan?.downBps > 500e6) conds.push(['⚡', 'Hasted', 'good']);
  const strangers = state.data.history?.strangers?.length || 0;
  if (strangers) conds.push(['👤', `Strangers about (${strangers})`, 'warn']);
  if (isum?.outageMin24) conds.push(['🌉', `Bridge out ${isum.outageMin24} min today`, 'bad']);
  if (!conds.some(c => c[2] !== 'good')) conds.unshift(['✨', 'Blessed', 'good']);
  const wired = n.clients.filter(c => c.wired).length;
  const up = days(w.uptimeSec);
  const subs = n.subsystems.length ? n.subsystems : [{ name: 'gateway', status: w.status }];
  return {
    key: 'warden', name: 'The Warden', glyph: '🛡️',
    cls: `Gateway Paladin · Level ${clamp(up ?? 1, 1, 20)}`, tag: w.isp || n.gateway?.name || 'Internet',
    hp: { cur: hp, max: 100 },
    shield: w.latencyMs != null ? { label: 'ms', value: r0(w.latencyMs), title: 'Internet latency' } : { label: 'AC', value: 10 + subs.filter(s => s.status === 'ok').length, title: '10 + healthy subsystems' },
    conds,
    passive: [[n.clients.length, 'Adventurers'], [wired, 'Wired'], [n.clients.length - wired, 'Wi-Fi']],
    saves: [
      ['STR', mbps(w.downBps), 'Mb/s ↓ now', w.downBps > 100e6], ['DEX', mbps(w.upBps), 'Mb/s ↑ now', false],
      ['CON', up ?? '—', 'days up', up > 30], ['INT', w.speedtest ? r0(w.speedtest.down) : '—', 'test ↓', false],
      ['WIS', w.speedtest ? r0(w.speedtest.up) : '—', 'test ↑', false], ['CHA', w.speedtest?.ping ?? '—', 'test ping', false],
    ],
    slots: { label: 'Wards', rows: subs.map(s => [s.name.toUpperCase(), s.status === 'ok' ? 1 : 0, 1]) },
    resources: [
      ['Hit Dice (devices)', `${online} / ${n.devices.length}`],
      ['Last speedtest', w.speedtest?.at ? ago(w.speedtest.at * 1000) : '—'],
      ['Top talker', topTalkers(n)[0]?.name || '—'],
    ],
    traits: [w.speedtest && `🏃 ${r0(w.speedtest.down)} ft.`, w.ip && `🗺️ ${w.ip}`, w.isp && `🏰 ${w.isp}`].filter(Boolean),
  };
}

function keepSheet(n) {
  if (!n || n.source === 'error') return errorSheet('keep', 'The Keep', '🏰', 'Construct', n?.error);
  const devs = n.devices, gw = n.gateway, online = devs.filter(d => d.online);
  const by = t => devs.filter(d => d.type === t);
  const conds = [];
  devs.filter(d => !d.online).forEach(d => conds.push(['🩸', `Wounded — ${d.name}`, 'bad']));
  const upg = devs.filter(d => d.upgradable);
  if (upg.length) conds.push(['🛏️', `Needs a long rest (${upg.length} upgrade${upg.length > 1 ? 's' : ''})`, 'warn']);
  if (gw?.tempC > 75) conds.push(['🔥', `Overheated — ${gw.tempC}°C`, 'bad']);
  if (gw?.cpu > 85) conds.push(['😤', 'Strained', 'warn']);
  if (!conds.length) conds.push(['🧱', 'Fortified', 'good']);
  return {
    key: 'keep', name: 'The Keep', glyph: '🏰',
    cls: `${gw?.model || 'UniFi'} · Construct`, tag: gw?.version ? `firmware ${gw.version}` : '',
    hp: { cur: online.length, max: devs.length },
    shield: gw?.tempC != null ? { label: '°C', value: r0(gw.tempC), title: 'Gateway temperature' } : { label: 'CPU', value: r0(gw?.cpu), title: 'Gateway CPU %' },
    conds,
    passive: [[`${r0(gw?.cpu)}%`, 'CPU'], [`${r0(gw?.mem)}%`, 'Memory'], [fmtDur(gw?.uptimeSec), 'Uptime']],
    saves: [
      ['STR', by('switch').length, 'switches', false], ['DEX', by('ap').length, 'APs', false],
      ['CON', days(gw?.uptimeSec) ?? '—', 'days up', false], ['INT', by('gateway').length, 'gateways', false],
      ['WIS', devs.reduce((s, d) => s + (d.clients || 0), 0) || '—', 'linked', false], ['CHA', upg.length, 'upgrades', upg.length > 0],
    ],
    slots: { label: 'Garrison', rows: [['Gateway', 'gateway'], ['Switches', 'switch'], ['APs', 'ap']]
      .map(([l, t]) => [l, by(t).filter(d => d.online).length, by(t).length]).filter(r => r[2]) },
    resources: devs.slice(0, 9).map(d => [`${d.online ? '' : '✖ '}${d.name}`, d.online ? `${d.clients != null ? `${d.clients} linked · ` : ''}${fmtDur(d.uptimeSec)}` : 'offline']),
    traits: [gw?.ip && `🗺️ ${gw.ip}`, gw?.model && `⚙️ ${gw.model}`].filter(Boolean),
  };
}

function sentinelSheet(p) {
  if (!p || p.source === 'error') return errorSheet('sentinels', 'The Sentinels', '👁️', 'Watch Order', p?.error);
  const cams = p.cameras, on = cams.filter(c => c.online), rec = cams.filter(c => c.recording);
  const day = p.events.filter(e => Date.now() - e.start < 864e5);
  const noEv = !!p.eventsUnavailable;
  const smart = t => noEv ? '—' : day.filter(e => e.smartTypes.includes(t)).length;
  const conds = [];
  cams.filter(c => !c.online).forEach(c => conds.push(['🙈', `Blinded — ${c.name}`, 'bad']));
  cams.filter(c => c.motionNow).forEach(c => conds.push(['❗', `Alerted — ${c.name}`, 'warn']));
  if (cams.some(c => c.isDark && c.online)) conds.push(['🌑', 'Darkvision', 'good']);
  if (!conds.some(c => c[2] !== 'good')) conds.unshift(['🦉', 'Vigilant', 'good']);
  const used = p.nvr.storageUsed, total = p.nvr.storageTotal;
  const storePct = used && total ? Math.round(used / total * 100) : null;
  return {
    key: 'sentinels', name: 'The Sentinels', glyph: '👁️',
    cls: `Watch Order · ${cams.length} rangers`, tag: p.nvr.name,
    hp: { cur: on.length, max: cams.length },
    shield: { label: 'REC', value: rec.length, title: 'Cameras recording' },
    conds,
    passive: [[noEv ? '—' : day.length, 'Perception (24h)'], [smart('person'), 'People seen'], [smart('vehicle'), 'Vehicles seen']],
    saves: [
      ['STR', storePct != null ? `${storePct}%` : '—', 'storage', storePct > 85], ['DEX', noEv ? '—' : p.events.filter(e => Date.now() - e.start < 36e5).length, 'last hour', false],
      ['CON', days(p.nvr.uptimeSec) ?? '—', 'days up', false], ['INT', smart('animal'), 'animals', false],
      ['WIS', smart('package'), 'packages', smart('package') > 0], ['CHA', noEv ? '—' : day.filter(e => e.type === 'ring').length, 'rings', false],
    ],
    slots: { label: 'Watchtowers', rows: [['Online', on.length, cams.length], ['Recording', rec.length, cams.length]] },
    resources: [
      ['Storage', total ? `${tb(used)} / ${tb(total)} TB` : '—'],
      ['Last sighting', p.events[0] ? `${p.events[0].cameraName} · ${ago(p.events[0].start)}` : '—'],
      ['Last ring', (() => { const r = p.events.find(e => e.type === 'ring'); return r ? ago(r.start) : '—'; })()],
    ],
    traits: cams.filter(c => c.lastMotion).sort((a, b) => b.lastMotion - a.lastMotion).slice(0, 3).map(c => `👣 ${c.name} ${ago(c.lastMotion)}`),
    ...(() => {
      const live = cams.filter(c => c.online);
      if (!live.length) return {};
      const recent = live.filter(c => c.lastMotion && Date.now() - c.lastMotion < 10 * 60_000).sort((a, b) => b.lastMotion - a.lastMotion)[0];
      const pick = recent || live[Math.floor(Date.now() / (state.cycle.ms || 15000) / 8) % live.length];
      return { image: snapUrl(pick.id), imageCap: `${recent ? '👣 ' : '👁 '}${pick.name}${recent ? ` · motion ${ago(recent.lastMotion)}` : ''}` };
    })(),
  };
}

function heraldSheet(w, news) {
  if (!w || w.source === 'error') return errorSheet('herald', 'The Herald', '📯', 'Bard', w?.error);
  const c = w.current, t = w.daily[0], u = w.units;
  const imp = u.temp === '°F';
  const freezing = imp ? 32 : 0;
  const conds = [];
  const code = c.code;
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) conds.push(['💧', 'Soaked', 'warn']);
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) conds.push(['❄️', 'Snowbound', 'warn']);
  if (code >= 95) conds.push(['⚡', 'Stormbound', 'bad']);
  if (code === 45 || code === 48) conds.push(['🌫️', 'Obscured', 'warn']);
  if (c.temp <= freezing) conds.push(['🥶', 'Frostbitten', 'bad']);
  if (c.gust >= (imp ? 25 : 40)) conds.push(['🌬️', 'Windswept', 'warn']);
  if (c.uv >= 6) conds.push(['🔥', 'Sunscorched', 'warn']);
  if (!conds.length) conds.push(['🌿', 'Fair skies', 'good']);
  const fresh = (news?.items || []).filter(i => i.published && Date.now() - Date.parse(i.published) < 36e5).length;
  if (fresh) conds.push(['📜', `${fresh} new rumor${fresh > 1 ? 's' : ''}`, '']);
  const span = Math.max(1, t.hi - t.lo);
  const sunset = new Date(t.sunset), left = (sunset - Date.now()) / 1000;
  return {
    key: 'herald', name: 'The Herald', glyph: '📯',
    cls: `Bard · Town Crier of ${w.place}`, tag: `${wx(code)[0]} · H ${r0(t.hi)}° L ${r0(t.lo)}°`,
    hp: { cur: c.temp, max: t.hi, curText: `${r0(c.temp)}°`, maxText: `${r0(t.hi)}°`, pct: (c.temp - t.lo) / span },
    shield: { label: 'UV', value: r0(c.uv), title: 'UV index' },
    conds,
    passive: [[`${r0(c.feels)}°`, 'Feels like'], [`${r0(c.humidity)}%`, 'Humidity'], [`${r0(c.wind)}`, `Wind ${u.wind}`]],
    saves: [
      ['STR', r0(c.gust), `gust ${u.wind}`, c.gust >= (imp ? 25 : 40)], ['DEX', `${r0(t.pop)}%`, 'precip', t.pop >= 60],
      ['CON', r0(c.pressure), 'hPa', false], ['INT', c.visibility != null ? c.visibility.toFixed(1) : '—', `vis ${u.vis}`, false],
      ['WIS', `${r0(c.humidity)}%`, 'humidity', false], ['CHA', `${r0(c.cloud)}%`, 'cloud', false],
    ],
    slots: { label: 'Rainy days ahead', rows: [['7-day', w.daily.filter(d => d.pop >= 50).length, w.daily.length]] },
    resources: [
      ['Sunrise', hm(t.sunrise)], ['Sunset', hm(t.sunset)],
      ['Daylight left', left > 0 && Date.now() > new Date(t.sunrise) ? fmtDur(left) : 'night'],
    ],
    traits: [`🧭 ${compass(c.windDir)} wind`, news?.items?.[0] && `📜 ${news.items[0].title}`].filter(Boolean),
  };
}
const compass = deg => deg == null ? '—' : ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];

function clientSheet(c) {
  const sig = signalPct(c.signal);
  const ac = c.wired ? 18 : sig != null ? 10 + Math.floor(sig / 12.5) : 12;
  const total = c.rxBps + c.txBps;
  const conds = [];
  if (c.wired) conds.push(['🛡️', 'Plate armor (wired)', 'good']);
  if (c.signal != null && c.signal < -72) conds.push(['🥀', `Weakened — ${c.signal} dBm`, 'warn']);
  if (total > 25e6) conds.push(['😡', 'Raging', 'warn']);
  if (c.guest) conds.push(['🧳', 'Guest', '']);
  if (c.satisfaction != null && c.satisfaction < 50) conds.push(['🤢', 'Poisoned (poor experience)', 'bad']);
  const key = clientKey(c);
  const hist = state.data.history;
  const member = hist?.party.find(m => m.key === key);
  const stranger = hist?.strangers.find(x => x.key === key);
  if (member) conds.unshift(['⚑', `Party member: ${member.label}`, 'good']);
  if (stranger) conds.unshift(['👤', `Stranger, first seen ${ago(stranger.firstSeen)}`, 'bad']);
  if (!conds.length) conds.push(['🙂', 'Healthy', 'good']);
  const actions = [member
    ? { act: 'dismiss', key, label: `Dismiss ${member.label} from the party` }
    : { act: 'recruit', key, label: '⚑ Recruit to party (track who’s home)', cls: 'primary' }];
  if (stranger) actions.push({ act: 'ack', key, label: '✓ Known ally, stop flagging' });
  return {
    actions,
    key: c.id, name: c.name, glyph: clientGlyph(c),
    cls: `${c.vendor || 'Unknown kin'} · ${c.wired ? 'Wired' : `Wi-Fi${c.essid ? ` · ${c.essid}` : ''}`}`, tag: c.ip,
    hp: c.satisfaction != null ? { cur: c.satisfaction, max: 100 } : sig != null ? { cur: sig, max: 100 } : { cur: 1, max: 1, curText: 'online', maxText: '' },
    shield: { label: 'AC', value: ac, title: c.wired ? 'Wired: plate armor' : '10 + signal quality / 12.5' },
    conds,
    passive: !(c.rxBps + c.txBps) && c.signal == null ? [[c.wired ? 'Wired' : 'Wi-Fi', 'Link'], [fmtDur(c.uptimeSec), 'Here for'], [c.ip || '—', 'IP']] : [[mbps(c.rxBps), 'Mb/s down'], [mbps(c.txBps), 'Mb/s up'], c.wired ? [fmtDur(c.uptimeSec), 'Uptime'] : [c.signal ?? '—', 'Signal dBm']],
    resources: [['Uptime', fmtDur(c.uptimeSec)], ['MAC', c.mac], ['IP', c.ip]],
    traits: total ? [`🏃 ${fmtRate(total)}`] : [],
  };
}

function cameraSheet(cam, p) {
  const evs = p.events.filter(e => e.cameraId === cam.id);
  const day = evs.filter(e => Date.now() - e.start < 864e5);
  const conds = [];
  if (!cam.online) conds.push(['🙈', 'Blinded', 'bad']);
  if (cam.motionNow) conds.push(['❗', 'Alerted', 'warn']);
  if (cam.isDark) conds.push(['🌑', 'Darkvision', 'good']);
  if (cam.recording) conds.push(['⏺️', `Recording${cam.recordingMode ? ` (${cam.recordingMode})` : ''}`, 'good']);
  return {
    key: `cam:${cam.id}`, name: cam.name, glyph: cam.doorbell ? '🔔' : '📷',
    cls: `${cam.model} · Ranger of the Watch`, tag: p.nvr.name,
    hp: { cur: cam.online ? 1 : 0, max: 1, curText: cam.online ? 'online' : 'offline', maxText: '' },
    shield: { label: '24H', value: day.length, title: 'Detections in last 24h' },
    conds,
    image: snapUrl(cam.id),
    passive: [[day.length, 'Detections'], [day.filter(e => e.smartTypes.includes('person')).length, 'People'], [day.filter(e => e.smartTypes.includes('vehicle')).length, 'Vehicles']],
    resources: [['Last motion', ago(cam.lastMotion)], ...evs.slice(0, 4).map(e => [hm(e.start), eventLabel(e)])],
    traits: [],
  };
}

function errorSheet(key, name, glyph, cls, error) {
  return {
    key, name, glyph, cls, tag: 'unreachable',
    hp: { cur: 0, max: 1, curText: '0', maxText: '?' }, shield: { label: 'AC', value: '?' },
    conds: [['💀', 'Unconscious', 'bad']], resources: [['Error', error || 'no data']], traits: [],
  };
}

function partySheets() {
  const d = state.data;
  return [wardenSheet(d.network), pathfinderSheet(d.internet), sentinelSheet(d.protect), spirekeeperSheet(d.network, d.internet?.site),
    heraldSheet(d.weather, d.news), keepSheet(d.network), forgeSheet(d.power), familiarSheet(d.climate, d.weather)].filter(Boolean);
}

// ============================================================================
// Rendering
// ============================================================================
function renderParty(sheets, activeKey) {
  $('#party').style.gridTemplateColumns = innerWidth > 1250 ? `repeat(${sheets.length}, minmax(0, 1fr))` : '';
  $('#party').classList.toggle('many', sheets.length > 6);
  const touring = !state.pinned && state.cycle.ms;
  const elapsed = Date.now() - state.cycle.startedAt;
  $('#party').innerHTML = sheets.map(s => `
    <div class="card glance ${s.key === activeKey ? 'active' : ''}" data-party="${s.key}">
      ${s.key === activeKey && touring ? `<i class="tourbar" style="width:${Math.min(100, elapsed / state.cycle.ms * 100).toFixed(1)}%"></i>` : ''}
      ${portrait(s.glyph, s.key)}
      <div class="who">
        <div class="nm" title="${esc(s.name)}">${esc(sheets.length > 6 ? s.name.replace(/^The /, '') : s.name)} <small>${esc(s.tag || '')}</small></div>
        ${hpBlock(s.hp)}
      </div>
      ${shield(s.shield)}
    </div>`).join('');
}

// Without per-client throughput (API-key / cloud mode) initiative goes to the newest arrivals,
// and devices still wearing their default MAC-ish names wait at the back.
const hasRates = n => (n?.clients || []).some(c => c.rxBps + c.txBps > 0);
const unnamed = c => /^[0-9A-F]{8,}|^([0-9a-f]{2}:){2,}/i.test(c.name);
function topTalkers(n) {
  const list = [...(n?.clients || [])];
  if (hasRates(n)) return list.sort((a, b) => (b.rxBps + b.txBps) - (a.rxBps + a.txBps) || a.name.localeCompare(b.name));
  return list.sort((a, b) => unnamed(a) - unnamed(b) || (a.uptimeSec ?? 1e12) - (b.uptimeSec ?? 1e12));
}
const initiativeOf = (c, rates = true) => rates
  ? clamp(Math.round(Math.log2((c.rxBps + c.txBps) / 1e5 + 1) * 3) + 1, 1, 25)
  : clamp(20 - Math.floor(Math.log2((c.uptimeSec ?? 0) / 3600 + 1) * 2), 1, 20);

// ============================================================================
// The Realm — a living map. Locations are the gateway, switches and access points
// (joined by their real uplinks); every client is a token standing at the place it's
// connected to. Roaming between APs makes a token walk; arrivals come in from the Wilds.
// ============================================================================
const MAP_W = 1000, MAP_H = 560;
const GATE = { x: 940, y: 62 };
const realm = {
  tokens: new Map(),   // key -> {el, site, x, y}
  slots: new Map(),    // siteId -> [key|null]  (stable spots so neighbours don't shuffle)
  autoSig: '', auto: {},
  drag: null, arrange: false, ready: false,
  lastActor: null,     // most recent traveller: shown on the sheet when nothing is pinned
};
const SITE_GLYPH = { gateway: '🏰', switch: '🏘️', ap: '🗼', other: '🪨' };
const SITE_KIND = { gateway: 'Castle', switch: 'Village', ap: 'Watchtower', other: 'Waystone' };

function autoLayout(devices, counts) {
  const root = devices.find(d => d.type === 'gateway') || devices[0];
  const kids = new Map(devices.map(d => [d.id, []]));
  const parent = {};
  const seen = new Set([root.id]);
  const queue = [root.id];
  // BFS from the gateway along real uplinks; orphans hang off the gateway.
  while (queue.length) {
    const id = queue.shift();
    for (const d of devices) if (!seen.has(d.id) && d.uplinkId === id) { seen.add(d.id); kids.get(id).push(d); parent[d.id] = id; queue.push(d.id); }
  }
  for (const d of devices) if (!seen.has(d.id)) { seen.add(d.id); kids.get(root.id).push(d); parent[d.id] = root.id; }
  const rad = id => 30 + 11 * Math.sqrt(counts[id] || 0);      // room a crowd needs
  const leaves = id => { const k = kids.get(id); return k.length ? k.reduce((s, c) => s + leaves(c.id), 0) : 1; };
  const P = { [root.id]: { x: 0, y: 0 } };
  const place = (id, dir, spread) => {
    const k = kids.get(id), total = k.reduce((s, c) => s + leaves(c.id), 0);
    let a = dir - spread / 2;
    for (const c of k) {
      const span = spread * leaves(c.id) / total, mid = a + span / 2;
      const dist = rad(id) + rad(c.id) + 55;
      P[c.id] = { x: P[id].x + Math.cos(mid) * dist * 1.25, y: P[id].y + Math.sin(mid) * dist * 0.85 };
      place(c.id, mid, clamp(span * 1.3, 1.1, 2.4));
      a += span;
    }
  };
  place(root.id, -Math.PI / 2, Math.PI * 2);
  // Relax: push overlapping crowds apart, keep roads roughly their length.
  const ids = devices.map(d => d.id);
  for (let it = 0; it < 240; it++) {
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = P[ids[i]], b = P[ids[j]];
      let dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 0.01;
      const min = rad(ids[i]) + rad(ids[j]) + 46;
      if (d < min) { const f = (min - d) / d / 2; dx *= f; dy *= f; a.x -= dx; a.y -= dy; b.x += dx; b.y += dy; }
    }
    for (const id of ids) {
      const pp = parent[id];
      if (!pp) continue;
      const a = P[pp], b = P[id], want = rad(pp) + rad(id) + 70;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 0.01;
      const f = (d - want) / d * 0.04;
      b.x -= dx * f; b.y -= dy * f;
    }
  }
  // Turn the realm to match the frame: if it grew tall, rotate it a quarter-turn.
  {
    let w0 = Infinity, w1 = -Infinity, h0 = Infinity, h1 = -Infinity;
    for (const id of ids) { w0 = Math.min(w0, P[id].x); w1 = Math.max(w1, P[id].x); h0 = Math.min(h0, P[id].y); h1 = Math.max(h1, P[id].y); }
    if (h1 - h0 > (w1 - w0) * 0.8) for (const id of ids) P[id] = { x: -P[id].y * 1.3, y: P[id].x * 0.8 };
  }
  // Fit the whole realm inside the frame (leaving room for the Wilds and compass).
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const id of ids) { const r = rad(id); x0 = Math.min(x0, P[id].x - r); x1 = Math.max(x1, P[id].x + r); y0 = Math.min(y0, P[id].y - r); y1 = Math.max(y1, P[id].y + r + 18); }
  const mx = 70, my = 60;
  const W = MAP_W - 2 * mx - 90, H = MAP_H - 2 * my;
  const scale = Math.min(W / (x1 - x0 || 1), H / (y1 - y0 || 1), 1.5);
  const sx = Math.min(W / (x1 - x0 || 1), scale * 1.6, 1.8);   // a little horizontal stretch fills the frame
  realm.scale = scale;
  const ox = mx + 20 + (W - (x1 - x0) * sx) / 2, oy = my + (H - (y1 - y0) * scale) / 2;
  const out = {};
  for (const id of ids) out[id] = { x: ox + (P[id].x - x0) * sx, y: oy + (P[id].y - y0) * scale };
  return out;
}

function sitePositions(devices) {
  const sig = devices.map(d => `${d.id}>${d.uplinkId || ''}`).sort().join('|');
  if (sig !== realm.autoSig) {
    const counts = {};
    for (const c of state.data.network?.clients || []) counts[c.uplinkId] = (counts[c.uplinkId] || 0) + 1;
    realm.autoSig = sig; realm.auto = autoLayout(devices, counts);
  }
  const saved = state.data.history?.layout || {};
  const pos = {};
  for (const d of devices) {
    const s = realm.drag?.pos[d.id] || (saved[d.id] && { x: saved[d.id].x * MAP_W, y: saved[d.id].y * MAP_H }) || realm.auto[d.id];
    pos[d.id] = { x: clamp(s.x, 60, MAP_W - 60), y: clamp(s.y, 50, MAP_H - 55) };
  }
  return pos;
}

// Golden-angle spiral around a location; each token keeps its slot while it stays.
function slotPos(center, i) {
  const k = clamp(realm.scale || 1, 0.7, 1);
  const a = i * 2.39996 + 0.6, r = (32 + 12.5 * Math.sqrt(i)) * k;
  return { x: center.x + Math.cos(a) * r * 1.2, y: center.y + Math.sin(a) * r * 0.85 };
}
function takeSlot(site, key, prefer = false) {
  const arr = realm.slots.get(site) || realm.slots.set(site, []).get(site);
  let i = arr.indexOf(key);
  if (i >= 0) return i;
  i = prefer ? arr.indexOf(null) : arr.indexOf(null);
  if (i < 0) { arr.push(key); return arr.length - 1; }
  arr[i] = key; return i;
}
function freeSlot(site, key) {
  const arr = realm.slots.get(site);
  if (!arr) return;
  const i = arr.indexOf(key);
  if (i >= 0) arr[i] = null;
}

function road(a, b, seed) {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const bend = ((hash(seed) % 100) / 100 - 0.5) * 0.35 * len;
  return `M${a.x.toFixed(1)},${a.y.toFixed(1)} Q${(mx - dy / len * bend).toFixed(1)},${(my + dx / len * bend).toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
}

function renderRealm() {
  const n = state.data.network;
  const el = $('#realm');
  const devices = (n?.devices || []);
  if (!devices.length) {
    el.innerHTML = `<div class="card-h"><h2><span class="ic">🗺️</span> The Realm</h2></div><div class="empty">${esc(n?.error || 'The map is blank. No network devices found.')}</div>`;
    realm.ready = false; realm.tokens.clear(); realm.slots.clear();
    return;
  }
  if (!el.querySelector('svg.realm')) {
    el.innerHTML = `
      <div class="card-h">
        <h2><span class="ic">🗺️</span> The Realm</h2><span class="meta" id="realm-meta"></span>
        <span class="spacer"></span>
        <span class="realm-legend"><span><i class="lg-party"></i>party</span><span><i class="lg-stranger"></i>stranger</span><span><i class="lg-new"></i>just arrived / busy</span></span>
        <button class="btn ghost" data-act="reset-layout" hidden title="Forget saved positions">Reset</button>
        <button class="btn ghost" data-act="arrange" title="Drag locations to match your floor plan">✥ Arrange</button>
      </div>
      <svg class="realm" viewBox="0 0 ${MAP_W} ${MAP_H}" aria-label="Map of the network">
        <defs>
          <filter id="paper" x="0" y="0" width="100%" height="100%">
            <feTurbulence type="fractalNoise" baseFrequency=".035" numOctaves="3" seed="7"/>
            <feColorMatrix values="0 0 0 0 .55  0 0 0 0 .4  0 0 0 0 .2  0 0 0 .22 0"/>
          </filter>
          <radialGradient id="vignette" cx="50%" cy="50%" r="70%"><stop offset="60%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#5b3a10" stop-opacity=".18"/></radialGradient>
        </defs>
        <rect width="${MAP_W}" height="${MAP_H}" rx="10" fill="#f3e3bf"/>
        <rect width="${MAP_W}" height="${MAP_H}" rx="10" filter="url(#paper)"/>
        <rect width="${MAP_W}" height="${MAP_H}" rx="10" fill="url(#vignette)"/>
        <rect x="8" y="8" width="${MAP_W - 16}" height="${MAP_H - 16}" rx="6" fill="none" stroke="#8a6f4c" stroke-width="1.5"/>
        <rect x="13" y="13" width="${MAP_W - 26}" height="${MAP_H - 26}" rx="4" fill="none" stroke="#c9ad7c" stroke-width=".8"/>
        <g class="wilds" transform="translate(${GATE.x},${GATE.y})">
          <text y="-14" text-anchor="middle" font-size="22">🌲🌲</text>
          <text y="8" text-anchor="middle" class="lbl">The Wilds</text>
        </g>
        <g class="compass" transform="translate(52,${MAP_H - 52})">
          <circle r="24" fill="none" stroke="#a8875a" stroke-width=".8"/>
          <path d="M0,-30 L5,0 L0,30 L-5,0Z" fill="#8c2a1c" opacity=".8"/><path d="M-30,0 L0,4 L30,0 L0,-4Z" fill="#8a6f4c" opacity=".6"/>
          <text y="-34" text-anchor="middle" class="lbl">N</text>
        </g>
        <g class="roads"></g><g class="trails"></g><g class="sites"></g><g class="portals"></g><g class="tokens"></g><g class="labels"></g>
      </svg>
      <div class="realm-foot"><span id="realm-note"></span><span id="realm-count"></span></div>`;
    realm.ready = false;
  }
  const svg = el.querySelector('svg.realm');
  svg.classList.toggle('arranging', realm.arrange);
  el.querySelector('[data-act="arrange"]').textContent = realm.arrange ? '✓ Done arranging' : '✥ Arrange';
  el.querySelector('[data-act="reset-layout"]').hidden = !realm.arrange;
  const pos = sitePositions(devices);
  const byId = Object.fromEntries(devices.map(d => [d.id, d]));
  const clients = n.clients || [];
  const dwellers = {};
  for (const c of clients) { const s = byId[c.uplinkId] ? c.uplinkId : (devices.find(d => d.type === 'gateway') || devices[0]).id; (dwellers[s] ||= []).push(c); }

  // Roads follow real uplinks; AP-to-AP links are wireless mesh, drawn dashed.
  svg.querySelector('.roads').innerHTML = devices.filter(d => d.uplinkId && pos[d.uplinkId]).map(d => {
    const mesh = d.type === 'ap' && byId[d.uplinkId]?.type === 'ap';
    return `<path d="${road(pos[d.uplinkId], pos[d.id], d.id)}" class="road ${mesh ? 'mesh' : ''}"/>`;
  }).join('');

  const worst = d => Math.max(-1, ...(d.radios || []).map(r => r.retries ?? -1));
  svg.querySelector('.sites').innerHTML = devices.map(d => {
    const p = pos[d.id], tone = d.type === 'ap' ? retryTone(worst(d) < 0 ? null : worst(d)) : '';
    const big = d.type === 'gateway';
    const count = (dwellers[d.id] || []).length;
    return `<g class="site ${d.online ? '' : 'down'} ${tone ? `tone-${tone}` : ''}" data-dev="${esc(d.id)}" transform="translate(${p.x.toFixed(1)},${p.y.toFixed(1)})">
      <circle r="${big ? 26 : 19}" class="plinth"/>
      <text class="glyph" y="${big ? 8 : 6}" font-size="${big ? 24 : 17}" text-anchor="middle">${d.online ? SITE_GLYPH[d.type] || '🪨' : '💀'}</text>
    </g>`;
  }).join('');
  // Labels sit above the tokens so crowds never hide a place name.
  svg.querySelector('.labels').innerHTML = devices.map(d => {
    const p = pos[d.id], big = d.type === 'gateway', count = (dwellers[d.id] || []).length;
    const tone = d.type === 'ap' ? retryTone(worst(d) < 0 ? null : worst(d)) : '';
    return `<g transform="translate(${p.x.toFixed(1)},${p.y.toFixed(1)})" class="site-label">
      <text class="lbl" y="${big ? -34 : -26}" text-anchor="middle">${esc(d.name)}</text>
      <text class="sub" y="${big ? 42 : 33}" text-anchor="middle">${d.online ? `${count ? `${count} dwell here` : SITE_KIND[d.type] || ''}${tone === 'bad' ? ' · ✖ cursed' : tone === 'warn' ? ' · ⚠ hexed' : ''}` : 'fallen'}</text>
    </g>`;
  }).join('');

  // ------------------------------------------------ portals to sister realms
  const sisters = (state.data.realms || []).filter(r => r.id !== state.realm);
  const portals = {};
  sisters.forEach((r, i) => { portals[r.id] = { x: MAP_W - 70, y: MAP_H - 62 - i * 78 }; });
  svg.querySelector('.portals').innerHTML = sisters.map(r => {
    const p = portals[r.id];
    const there = (state.data.party || []).filter(m => m.at === r.id).length;
    return `<g class="portal" data-realm="${esc(r.id)}" transform="translate(${p.x},${p.y})">
      <ellipse rx="21" ry="25" class="gate"/><ellipse rx="14" ry="18" class="swirl"/>
      <text y="6" text-anchor="middle" font-size="16">${r.emblem}</text>
      <text class="lbl" y="-31" text-anchor="middle">To ${esc(r.name)}</text>
      <text class="sub" y="40" text-anchor="middle">${there ? `${there} of the party there` : `${r.clients ?? '?'} abroad there`}</text>
    </g>`;
  }).join('');

  // ------------------------------------------------ tokens
  const hist = state.data.history || { party: [], strangers: [] };
  const party = Object.fromEntries(hist.party.map(m => [m.key, m]));
  const strangers = new Set(hist.strangers.map(s => s.key));
  const want = new Map();
  for (const [site, list] of Object.entries(dwellers)) {
    // party members claim the inner slots first
    list.sort((a, b) => !!party[clientKey(b)] - !!party[clientKey(a)]);
    for (const c of list) want.set(clientKey(c), { c, site });
  }
  // Party members not here: at a sister realm they wait by its portal, otherwise out in the Wilds.
  for (const m of state.data.party || []) {
    const local = m.where.find(w => w.realm === state.realm);
    if (local && want.has(local.key)) continue;
    const key = local?.key || `party:${m.label.toLowerCase()}`;
    want.set(key, { c: null, site: m.at && m.at !== state.realm ? `portal:${m.at}` : 'wilds', member: m });
    if (!party[key]) party[key] = { label: m.label };
  }

  const layer = svg.querySelector('.tokens');
  const animate = realm.ready;
  const busy = c => c && (c.rxBps + c.txBps > 2e6 || (c.uptimeSec != null && c.uptimeSec < 900));
  let wildsIdx = 0;
  const portalIdx = {};

  for (const [key, w] of want) {
    let t = realm.tokens.get(key);
    const m = party[key];
    const site = w.site;
    let target;
    if (site === 'wilds') target = { x: GATE.x - 30 - (wildsIdx++) * 30, y: GATE.y + 36 };
    else if (site.startsWith('portal:')) {
      const pp = portals[site.slice(7)] || GATE, i = portalIdx[site] = (portalIdx[site] ?? -1) + 1;
      target = { x: pp.x - 46 - i * 32, y: pp.y };
    }
    else target = slotPos(pos[site], takeSlot(site, key));
    if (!t) {
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.classList.add('tok');
      g.dataset.key = key;
      layer.appendChild(g);
      t = { el: g, site: null };
      realm.tokens.set(key, t);
      const fromAfar = animate && site !== 'wilds' && !site.startsWith('portal:');
      const start = fromAfar ? GATE : target;
      g.style.transform = `translate(${start.x}px, ${start.y}px)`;
      if (fromAfar) { g.getBoundingClientRect(); realm.lastActor = key; }
    } else if (t.site && t.site !== site) {
      if (pos[t.site]) freeSlot(t.site, key);
      if (animate) {
        const from = t.pos;
        const trail = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        trail.setAttribute('d', road(from, target, key));
        trail.setAttribute('class', 'trail');
        svg.querySelector('.trails').appendChild(trail);
        setTimeout(() => trail.remove(), 9000);
        realm.lastActor = key;
      }
    }
    const c = w.c;
    const r = m ? 15 : 11;
    const glyph = c ? clientGlyph(c) : '🧭';
    const sig = `${r}|${glyph}|${m?.label || ''}|${strangers.has(key)}`;
    if (t.el.dataset.sig !== sig) {
      t.el.dataset.sig = sig;
      t.el.innerHTML = `<circle class="aura" r="${r + 6}"/><circle class="ring" r="${r}"/>
        <text text-anchor="middle" y="${r * 0.38}" font-size="${r * 1.05}">${glyph}</text>
        ${m ? `<text class="nm" text-anchor="middle" y="${r + 12}">${esc(m.label)}</text>` : ''}
        ${strangers.has(key) ? `<g transform="translate(${r - 1},${-r + 1})"><circle r="5.5" class="qbadge"/><text text-anchor="middle" y="3" class="qmark">?</text></g>` : ''}`;
    }
    t.el.classList.toggle('party', !!m);
    t.el.classList.toggle('stranger', strangers.has(key));
    t.el.classList.toggle('busy', !!busy(c));
    t.el.classList.toggle('away', site === 'wilds' || site.startsWith('portal:'));
    t.el.classList.toggle('selected', state.pinned?.kind === 'client' && c && state.pinned.key === c.id);
    t.el.style.transform = `translate(${target.x.toFixed(1)}px, ${target.y.toFixed(1)}px)`;
    t.site = site; t.pos = target;
  }
  // Departures walk off to the Wilds and fade.
  for (const [key, t] of realm.tokens) {
    if (want.has(key)) continue;
    realm.tokens.delete(key);
    if (t.site && pos[t.site]) freeSlot(t.site, key);
    if (!animate) { t.el.remove(); continue; }
    t.el.classList.add('leaving');
    t.el.style.transform = `translate(${GATE.x}px, ${GATE.y}px)`;
    setTimeout(() => t.el.remove(), 2600);
  }
  realm.ready = true;

  const cp = state.data.party || [];
  const home = cp.filter(m => m.at === state.realm).length;
  $('#realm-meta').textContent = `${clients.length} adventurers abroad${cp.length ? ` · ${home}/${cp.length} of the party here` : ''}`;
  $('#realm-note').textContent = realm.arrange
    ? 'Drag locations to roughly where they sit in the house. Positions are saved for every screen.'
    : 'Tokens stand at the access point or switch they’re connected to. A Wi-Fi roam walks them to the new spot.';
  $('#realm-count').textContent = `${devices.length} locations · ${strangers.size ? `${strangers.size} stranger${strangers.size > 1 ? 's' : ''} · ` : ''}hover for details, click to open a sheet`;
}

function realmPoint(evt) {
  const svg = $('#realm svg.realm');
  const pt = svg.createSVGPoint(); pt.x = evt.clientX; pt.y = evt.clientY;
  return pt.matrixTransform(svg.getScreenCTM().inverse());
}

function deviceSheet(d) {
  const n = state.data.network;
  const here = (n.clients || []).filter(c => c.uplinkId === d.id);
  const worst = Math.max(-1, ...(d.radios || []).map(r => r.retries ?? -1));
  const conds = [];
  if (!d.online) conds.push(['💀', 'Fallen (offline)', 'bad']);
  if (d.type === 'ap' && worst >= 15) conds.push(['✖', `Cursed: ${pct(worst, 1)} retries`, 'bad']);
  else if (d.type === 'ap' && worst >= 5) conds.push(['⚠', `Hexed: ${pct(worst, 1)} retries`, 'warn']);
  if (d.upgradable) conds.push(['🛏️', 'Needs a long rest (upgrade)', 'warn']);
  if (!conds.length) conds.push(['🧱', 'Standing strong', 'good']);
  const up = n.devices.find(x => x.id === d.uplinkId);
  return {
    key: `dev:${d.id}`, name: d.name, glyph: SITE_GLYPH[d.type] || '🪨',
    cls: `${d.model} · ${SITE_KIND[d.type] || 'Waystone'}`, tag: up ? `road to ${up.name}` : d.ip,
    hp: { cur: d.online ? 1 : 0, max: 1, curText: d.online ? 'standing' : 'fallen', maxText: '' },
    shield: { label: 'DWELL', value: here.length, title: 'Clients connected here' },
    conds,
    passive: [[`${r0(d.cpu)}%`, 'CPU'], [`${r0(d.mem)}%`, 'Memory'], [fmtDur(d.uptimeSec), 'Uptime']],
    saves: d.radios?.length ? d.radios.filter(r => r.ghz).map(r => [`${r.ghz}G`, r.retries != null ? pct(r.retries, 1) : '—', r.channel ? `ch ${r.channel}${r.width ? ` · ${r.width}MHz` : ''}` : 'retries', (r.retries ?? 0) >= 15]) : null,
    resources: here.slice(0, 10).map(c => [`${clientGlyph(c)} ${c.name}`, fmtDur(c.uptimeSec)]),
    traits: [d.version && `⚙️ firmware ${d.version}`, here.length > 10 && `…and ${here.length - 10} more`].filter(Boolean),
  };
}

function sheetFor() {
  const d = state.data;
  if (state.pinned?.kind === 'party') {
    const s = partySheets().find(x => x.key === state.pinned.key);
    if (s) return s;
  }
  if (state.pinned?.kind === 'camera') {
    const cam = d.protect?.cameras?.find(c => c.id === state.pinned.key);
    if (cam) return cameraSheet(cam, d.protect);
  }
  if (state.pinned?.kind === 'client') {
    const c = d.network?.clients?.find(x => x.id === state.pinned.key);
    if (c) return clientSheet(c);
  }
  if (state.pinned?.kind === 'device') {
    const dev = d.network?.devices?.find(x => x.id === state.pinned.key);
    if (dev) return deviceSheet(dev);
  }
  // Nothing pinned: the tour's current party member.
  const sheets = partySheets();
  return sheets[state.cycle.idx % sheets.length];
}

function tourControl() {
  const n = partySheets().length;
  if (state.pinned) {
    const back = state.pinned.sticky ? '' : ` · resumes in ${Math.max(1, Math.ceil((state.cycle.resumeAfter - (Date.now() - state.pinnedAt)) / 60000))}m`;
    return `<button class="follow" data-act="follow" title="Resume touring the party">📌 pinned${back} · resume ↺</button>`;
  }
  if (!state.cycle.ms) return '';
  return `<span class="tour"><span class="meta">${(state.cycle.idx % n) + 1} / ${n}</span><button class="icon-btn" data-act="pause" title="Pause the tour on this card">⏸</button></span>`;
}

function renderSheet() {
  const s = sheetFor();
  const sec = (title, icon, body) => body ? `<div class="sec"><div class="sec-h">${icon} ${title}</div>${body}</div>` : '';
  $('#sheet').innerHTML = `
    <div class="sheet-h">
      ${portrait(s.glyph, s.key.startsWith('cam:') || s.key.includes(':') ? s.name : s.key, 'lg')}
      <div class="t">
        <h3>${esc(s.name)}</h3>
        <div class="cls">${esc(s.cls)}</div>
        ${s.tag ? `<div class="tag">${esc(s.tag)}</div>` : ''}
      </div>
      ${tourControl()}
    </div>
    <div class="sheet-hp">${shield(s.shield, 'lg')}<div class="grow">${hpBlock(s.hp)}</div></div>
    ${s.actions?.length ? `<div class="sheet-actions">${s.actions.map(a => `<button class="btn ${a.cls || ''}" data-act="${a.act}" data-key="${esc(a.key)}">${esc(a.label)}</button>`).join('')}</div>` : ''}
    ${s.imageCap ? `<div class="sheet-cap">${esc(s.imageCap)}</div>` : ''}
    ${s.image ? `<img class="sheet-img" src="${esc(s.image)}" alt="${esc(s.name)} snapshot">` : ''}
    ${sec('Conditions', '✦', s.conds?.length ? `<div class="conds">${s.conds.map(([g, t, tone]) => `<span class="cond ${tone || ''}">${g} ${esc(t)}</span>`).join('')}</div>` : '')}
    ${s.passive ? `<div class="sec flat"><div class="sec-h" style="margin-top:12px">👁 Passive</div><div class="passive">${s.passive.map(([v, l]) => `<div><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('')}</div></div>` : ''}
    ${s.saves ? `<div class="sec flat"><div class="sec-h" style="margin-top:12px">⬡ Saves</div><div class="saves">${s.saves.map(([k, v, cap, hi]) => `<div class="${hi ? 'hi' : ''}" title="${esc(cap)}"><em>${k}</em><b>${esc(v)}</b><small>${esc(cap)}</small></div>`).join('')}</div></div>` : ''}
    ${s.slots?.rows?.length ? `<div class="sec flat"><div class="sec-h" style="margin-top:12px">✧ ${esc(s.slots.label)}</div><div class="slots">${s.slots.rows.map(([l, f, t]) => `<span>${esc(l)} ${Array.from({ length: Math.min(t, 12) }, (_, i) => `<i class="${i < f ? 'on' : ''}"></i>`).join('')}</span>`).join('')}</div></div>` : ''}
    ${s.resources?.length ? `<div class="sec flat"><div class="sec-h" style="margin-top:12px">⚗ Resources</div><div class="res">${s.resources.map(([l, v]) => `<div><span>${esc(l)}</span><b>${esc(v)}</b></div>`).join('')}</div></div>` : ''}
    ${s.traits?.length ? `<div class="traits">${s.traits.map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}`;
  return s.key;
}

// ---------------------------------------------------------------- the watch (cameras)
function renderWatch() {
  const p = state.data.protect;
  const el = $('#watch');
  if (!p || p.source === 'error') {
    el.innerHTML = `<div class="card-h"><h2><span class="ic">👁</span> The Watch</h2></div><div class="empty">${esc(p?.error || 'Protect unavailable')}</div>`;
    return;
  }
  const sig = p.cameras.map(c => c.id).join(',');
  if (el.dataset.sig !== sig) {
    el.dataset.sig = sig;
    el.innerHTML = `<div class="card-h"><h2><span class="ic">👁</span> The Watch</h2><span class="spacer"></span><span class="meta" id="watch-meta"></span></div>
      <div class="cams">${p.cameras.map(c => `
        <div class="cam" data-cam="${esc(c.id)}">
          <img alt="${esc(c.name)}" src="${snapUrl(c.id)}" data-snap="${esc(c.id)}">
          <span class="dot"></span>
          <div class="cap"><b>${esc(c.name)}</b><span class="lm"></span></div>
        </div>`).join('')}</div>`;
  }
  for (const c of p.cameras) {
    const tile = el.querySelector(`[data-cam="${CSS.escape(c.id)}"]`);
    if (!tile) continue;
    tile.classList.toggle('off', !c.online);
    const dot = tile.querySelector('.dot');
    dot.className = `dot ${c.motionNow ? 'motion' : c.recording ? 'rec' : ''}`;
    dot.textContent = c.motionNow ? 'MOTION' : c.recording ? 'REC' : 'IDLE';
    tile.querySelector('.lm').textContent = c.lastMotion ? `👣 ${ago(c.lastMotion)}` : '';
  }
  $('#watch-meta').textContent = `${p.cameras.filter(c => c.online).length}/${p.cameras.length} watching · ${p.nvr.name}`;
}

function refreshSnapshots() {
  if (document.hidden) return;
  // Staggered so a wall of cameras doesn't hit the console all at once.
  document.querySelectorAll('.cam:not(.off) img, .sheet-img').forEach((img, i) => setTimeout(() => {
    const next = new Image();
    const id = img.dataset.snap || decodeURIComponent(new URL(img.src).pathname.split('/').pop());
    next.onload = () => { img.src = next.src; };
    next.src = snapUrl(id);
  }, i * 500));
}

// ---------------------------------------------------------------- quests
function autoQuests() {
  const { network: n, protect: p, weather: w } = state.data;
  const q = [];
  if (n?.devices) {
    n.devices.filter(d => !d.online).forEach(d => q.push([`revive:${d.id}`, `Revive the fallen ${d.name}`, 'Keep']));
    n.devices.filter(d => d.upgradable).forEach(d => q.push([`upg:${d.id}:${d.version}`, `Grant ${d.name} a long rest (firmware upgrade)`, 'Keep']));
    if (n.wan?.internet === false) q.push(['wan-down', 'Restore the bridge to the outside world (internet down)', 'Warden']);
    if (n.wan?.latencyMs > 80) q.push([`lat:${new Date().toDateString()}`, 'Investigate the sluggish roads (high latency)', 'Warden']);
  }
  for (const x of state.data.history?.strangers || []) {
    q.push([`stranger:${x.key}`, `Identify the stranger “${x.name}” (${x.ip || 'no IP'}), arrived ${ago(x.firstSeen)}`, 'Warden', x.key]);
  }
  if (p?.cameras) {
    p.cameras.filter(c => !c.online).forEach(c => q.push([`cam:${c.id}`, `Restore sight to ${c.name}`, 'Sentinels']));
    if (p.nvr.storageUsed / p.nvr.storageTotal > 0.9) q.push(['nvr-full', 'Clear the vaults — NVR storage over 90%', 'Sentinels']);
    p.events.filter(e => e.smartTypes.includes('package') && Date.now() - e.start < 8 * 36e5).slice(0, 1)
      .forEach(e => q.push([`pkg:${e.id}`, `Retrieve the parcel spotted at ${e.cameraName}`, 'Sentinels']));
  }
  for (const f of familiars()) {
    if (f.water === 'empty' || f.waterPct === 0) q.push([`refill:${f.sn}:${new Date().toDateString()}`, `Refill the Familiar’s water (${f.name})`, 'Familiar']);
  }
  if (w?.daily) {
    const imp = w.units.temp === '°F';
    const [today, tomorrow] = w.daily;
    if (today && today.lo <= (imp ? 28 : -2)) q.push([`freeze:${today.date}`, `Guard the pipes — hard freeze tonight (${r0(today.lo)}°)`, 'Herald']);
    if (tomorrow && tomorrow.pop >= 60) q.push([`rain:${tomorrow.date}`, `Bring in the cushions — ${tomorrow.pop}% rain tomorrow`, 'Herald']);
    if (w.current.gust >= (imp ? 35 : 55)) q.push([`wind:${today?.date}`, 'Secure loose items — strong gusts', 'Herald']);
    if (today && today.uv >= 7) q.push([`uv:${today.date}`, `Sunscreen for any expedition (UV ${r0(today.uv)})`, 'Herald']);
  }
  return q;
}

function renderQuests() {
  const done = store.get('done', {});
  const mine = store.get('quests', []);
  const auto = autoQuests();
  const el = $('#quests');
  const focused = document.activeElement?.closest?.('#quests');
  if (focused) return; // don't clobber typing
  el.innerHTML = `
    <div class="card-h"><h2><span class="ic">📜</span> Quest Log</h2><span class="spacer"></span><span class="meta">${auto.length + mine.filter(m => !m.done).length} open</span></div>
    <h4>Tonight</h4>
    <ul class="qlist">
      ${auto.map(([k, t, src, ackKey]) => ackKey
        ? `<li><input type="checkbox" data-ack="${esc(ackKey)}" title="Mark as a known ally"><span>${esc(t)}</span><small class="src">${src}</small></li>`
        : `<li class="${done[k] ? 'done' : ''}"><input type="checkbox" data-q="${esc(k)}" ${done[k] ? 'checked' : ''}><span>${esc(t)}</span><small class="src">${src}</small></li>`).join('')}
      ${mine.map((m, i) => `<li class="${m.done ? 'done' : ''}"><input type="checkbox" data-mq="${i}" ${m.done ? 'checked' : ''}><span>${esc(m.text)}</span><button class="icon-btn x" data-rmq="${i}" title="Abandon quest">×</button></li>`).join('')}
      ${!auto.length && !mine.length ? '<li class="empty">The realm is at peace. No quests tonight.</li>' : ''}
    </ul>
    <form class="qadd" id="qadd"><input name="q" placeholder="+ Add a quest…" autocomplete="off"></form>
    <div class="lore" contenteditable="true" id="lore" data-ph="Scribble lore for the household here…">${esc(store.get('lore', ''))}</div>`;
}

// ---------------------------------------------------------------- rolls
function eventLabel(e) {
  if (e.type === 'ring') return 'Knocks at the door';
  if (e.smartTypes?.length) return `Perception · ${e.smartTypes.join(', ')}`;
  return 'Perception · motion';
}

function deriveFamiliarRolls() {
  const f = familiars()[0], now = Date.now();
  if (!f) { state.prevFamiliar = null; return; }
  const cur = { empty: f.water === 'empty' || f.waterPct === 0, on: !!f.on, content: f.rh != null && f.target != null && f.rh >= f.target };
  const p = state.prevFamiliar;
  if (p) {
    if (cur.empty && !p.empty) state.rolls.unshift({ id: `fe${now}`, who: f.name, glyph: '🏜️', t: now, act: 'The Familiar grows thirsty (tank empty)', roll: 2 });
    if (!cur.empty && p.empty) state.rolls.unshift({ id: `ff${now}`, who: f.name, glyph: '💧', t: now, act: 'The Familiar drinks deep (refilled)', roll: 17 });
    if (cur.on !== p.on && !cur.empty) state.rolls.unshift({ id: `fo${now}`, who: f.name, glyph: cur.on ? '🌫️' : '💤', t: now, act: cur.on ? 'The Familiar awakens' : 'The Familiar slumbers', roll: d20(f.sn + now) });
    if (cur.content && !p.content) state.rolls.unshift({ id: `fc${now}`, who: f.name, glyph: '✨', t: now, act: `Reaches ${r0(f.target)}% humidity`, roll: 15 });
  }
  state.prevFamiliar = cur;
}

function derivePowerRolls() {
  const s = powerSummary(state.data.power);
  const ev = s?.ev, now = Date.now();
  const charging = !!ev && (ev.charging || ev.w > 500);
  if (state.prevCharging != null && ev && charging !== state.prevCharging) {
    state.rolls.unshift({ id: `ev${now}`, who: ev.name, glyph: charging ? '🐎' : '🐴', t: now,
      act: charging ? `The Steed gallops · ${kw(s.evW)} kW` : 'The Steed rests', roll: charging ? 18 : 6 });
  }
  state.prevCharging = ev ? charging : null;
}

function deriveNetworkRolls() {
  const n = state.data.network;
  if (!n?.clients) return;
  const now = Date.now();
  const cur = new Map(n.clients.map(c => [c.id, c]));
  const devs = new Map(n.devices.map(d => [d.id, d]));
  if (state.prevClients) {
    for (const [id, c] of cur) if (!state.prevClients.has(id))
      state.rolls.unshift({ id: `j${id}${now}`, who: c.name, glyph: clientGlyph(c), act: 'Arrives at the hearth', roll: d20(id + now), t: now });
    for (const [id, c] of state.prevClients) if (!cur.has(id))
      state.rolls.unshift({ id: `l${id}${now}`, who: c.name, glyph: clientGlyph(c), act: 'Departs into the wilds', roll: d20(id + now), t: now });
    for (const [id, d] of devs) {
      const was = state.prevDevices.get(id);
      if (was && was.online !== d.online)
        state.rolls.unshift({ id: `d${id}${now}`, who: d.name, glyph: '🏰', act: d.online ? 'Rises again (back online)' : 'Falls unconscious (offline)', roll: d.online ? 20 : 1, t: now });
    }
  }
  state.prevClients = cur;
  state.prevDevices = devs;
  state.rolls = state.rolls.slice(0, 40);
}

function renderRolls() {
  const p = state.data.protect;
  const camEvents = (p?.events || []).map(e => ({
    id: e.id, who: e.cameraName, glyph: e.type === 'ring' ? '🔔' : e.smartTypes.includes('person') ? '🧍' : e.smartTypes.includes('vehicle') ? '🚗' : e.smartTypes.includes('animal') ? '🐾' : e.smartTypes.includes('package') ? '📦' : '👣',
    act: eventLabel(e), roll: e.score != null ? clamp(Math.round(e.score / 5), 1, 20) : d20(e.id), t: e.start,
  }));
  const histEvents = (state.data.history?.events || []).map(e => ({
    id: `h${e.type}${e.key}${e.t}`, who: e.name, t: e.t,
    glyph: { stranger: '👤', arrive: '🏠', leave: '🌲', roam: '🥾' }[e.type] || '🧭',
    act: e.type === 'stranger' ? `A stranger appears · ${e.ip || ''}` : e.type === 'arrive' ? 'Returns to the hearth'
      : e.type === 'roam' ? `Travels ${e.from} → ${e.to}` : 'Ventures into the wilds',
    roll: e.type === 'stranger' ? 1 : d20(e.key + e.t),
  }));
  const awayEvents = (state.data.partyEvents || []).filter(e => e.realm !== state.realm).map(e => ({
    id: `x${e.realm}${e.key}${e.t}`, who: e.name, t: e.t, glyph: e.emblem,
    act: e.type === 'arrive' ? `Arrives at ${e.realmName}` : `Leaves ${e.realmName}`, roll: d20(e.key + e.t),
  }));
  const all = [...state.rolls, ...camEvents, ...histEvents, ...awayEvents].sort((a, b) => b.t - a.t).slice(0, 30);
  $('#rolls').innerHTML = `
    <div class="card-h"><h2><span class="ic">🎲</span> Rolls</h2><span class="spacer"></span><span class="meta">camera & network events</span></div>
    ${all.length ? `<ul class="rlist">${all.map(r => {
      const fresh = !state.seenRolls.has(r.id) && state.seenRolls.size > 0;
      return `<li class="${fresh ? 'fresh' : ''}">
        ${portrait(r.glyph, r.who, 'sm')}
        <div><div class="who">${esc(r.who)}</div><div class="act">${esc(r.act)} · <time>${ago(r.t)}</time></div></div>
        <div class="roll ${r.roll === 20 ? 'nat20' : ''}" title="d20 (camera confidence ÷ 5)">${r.roll}<span class="d">⬢</span></div>
      </li>`;
    }).join('')}</ul>` : '<div class="empty">No dice have been rolled yet.</div>'}`;
  all.forEach(r => state.seenRolls.add(r.id));
  if (!state.seenRolls.size) state.seenRolls.add('_');
}

// ---------------------------------------------------------------- town crier
function renderCrier() {
  const n = state.data.news;
  const items = n?.items || [];
  const el = $('#crier');
  if (!items.length) { el.innerHTML = `<div class="card-h"><h2><span class="ic">📯</span> The Town Crier</h2></div><div class="empty">${esc(n?.error || 'No proclamations today.')}</div>`; return; }
  const idx = Math.floor(Date.now() / 20000) % Math.min(5, items.length);
  const top = items[idx];
  const rest = items.filter((_, i) => i !== idx).slice(0, 10);
  const link = (i, inner) => i.link && i.link !== '#' ? `<a href="${esc(i.link)}" target="_blank" rel="noopener">${inner}</a>` : inner;
  el.innerHTML = `
    <div class="card-h"><h2><span class="ic">📯</span> The Town Crier</h2><span class="spacer"></span><span class="meta">${n.source === 'demo' ? 'demo rumors' : `${items.length} proclamations`}</span></div>
    <div class="proclaim">“${link(top, esc(top.title))}”</div>
    <div class="psrc">— ${esc(top.source)}, ${ago(top.published)}</div>
    <ul class="news">${rest.map(i => `<li>${link(i, esc(i.title))}<small>${esc(i.source.replace(/ - .*$/, '').slice(0, 18))} · ${ago(i.published)}</small></li>`).join('')}</ul>`;
}

// ---------------------------------------------------------------- weather monster
function renderMonster() {
  const w = state.data.weather;
  const el = $('#monster');
  if (!w || w.source === 'error') { el.innerHTML = `<div class="card-h"><h2><span class="ic">🐉</span> The Sky</h2></div><div class="empty">${esc(w?.error || 'Weather unavailable')}</div>`; return; }
  const c = w.current, u = w.units, today = w.daily[0];
  const m = weatherCreature(w);
  const dayName = d => new Date(`${d}T12:00`).toLocaleDateString([], { weekday: 'long' });
  const verb = code => code >= 95 ? 'Lightning Strike' : code >= 71 && code <= 86 && !(code >= 80 && code <= 82) ? 'Frost Breath' : code >= 51 ? 'Drenching Slam' : code === 45 || code === 48 ? 'Veil of Mist' : code === 3 ? 'Gloom Aura' : 'Radiant Glare';
  const hours = w.hourly.filter(h => new Date(h.time) >= Date.now() - 36e5).filter((_, i) => i % 2 === 0).slice(0, 8);
  el.innerHTML = `
    <div class="card-h"><h2><span class="ic">🐉</span> ${esc(m.name)}</h2><span class="spacer"></span><span class="meta">${esc(w.place)}${w.source === 'demo' ? ' · demo' : ''}</span></div>
    <div class="statblock">
      <h3>${esc(m.name)}</h3>
      <div class="kind">${esc(m.kind)}</div>
      <div class="taper"></div>
      <p><b>Armor Class</b> <span>${r0(c.uv)} (UV index)</span></p>
      <p><b>Hit Points</b> <span>${r0(c.temp)}${u.temp} (feels like ${r0(c.feels)}°)</span></p>
      <p><b>Speed</b> <span>${r0(c.wind)} ${u.wind} ${compass(c.windDir)}, gusts ${r0(c.gust)}</span></p>
      <div class="taper"></div>
      <div class="abil">
        <div><em>STR</em><b>${r0(c.gust)}</b><small>gust</small></div>
        <div><em>DEX</em><b>${r0(today.pop)}%</b><small>precip</small></div>
        <div><em>CON</em><b>${r0(c.pressure)}</b><small>hPa</small></div>
        <div><em>INT</em><b>${c.visibility != null ? c.visibility.toFixed(1) : '—'}</b><small>vis ${u.vis}</small></div>
        <div><em>WIS</em><b>${r0(c.humidity)}%</b><small>humid</small></div>
        <div><em>CHA</em><b>${r0(c.cloud)}%</b><small>cloud</small></div>
      </div>
      <div class="taper"></div>
      <p><b>Senses</b> <span>${wx(c.code)[0]}, ${c.isDay ? 'daylight' : 'darkvision'}</span></p>
      <p><b>Languages</b> <span>Sunrise ${hm(today.sunrise)} · Sunset ${hm(today.sunset)}</span></p>
      <p><b>Challenge</b> <span>H ${r0(today.hi)}° / L ${r0(today.lo)}° · ${today.precip != null ? (u.precip === 'in' ? today.precip.toFixed(2) : today.precip.toFixed(1)) : '—'} ${u.precip} expected</span></p>

      <h5>Actions</h5>
      ${w.daily.slice(1, 6).map(d => `<div class="action">${wx(d.code)[1]} <b>${dayName(d.date)}. ${verb(d.code)}.</b> <i>${wx(d.code)[0]}:</i> ${r0(d.hi)}° / ${r0(d.lo)}°${d.pop ? `, ${d.pop}% chance of precipitation` : ''}${d.wind > 20 ? `, winds to ${r0(d.wind)} ${u.wind}` : ''}.</div>`).join('')}

      <h5>Legendary Actions</h5>
      <div class="hourly">${hours.map(h => `<div><small>${h.pop ? `${h.pop}%` : '&nbsp;'}</small><span>${nightIcon(h.code, new Date(h.time).getHours() > 6 && new Date(h.time).getHours() < 18)}</span><b>${r0(h.temp)}°</b>${new Date(h.time).toLocaleTimeString([], { hour: 'numeric' }).replace(' ', '').toLowerCase()}</div>`).join('')}</div>
    </div>`;
}


// ============================================================================
// The Road — internet quality (ISP metrics: 5-min for 24h, daily for 30d)
// ============================================================================
const clientKey = c => String(c.mac || c.id || '').toLowerCase();
const issue = p => (p.uptime ?? 100) < 100 ? 'bad' : (p.loss ?? 0) > 0 ? 'warn' : null;
const dayIssue = d => d.outageMin > 0 || d.uptimePct < 99.9 ? 'bad' : d.loss > 0.1 || d.maxLat > 150 ? 'warn' : 'good';
const pct = (v, dp = 2) => v == null ? '—' : `${(+v).toFixed(dp).replace(/\.?0+$/, '')}%`;

function internetSummary(net) {
  const r = net?.recent || [];
  if (!r.length) return null;
  const lats = r.map(p => p.lat).filter(v => v != null);
  const last = r[r.length - 1];
  const uptime24 = r.reduce((s, p) => s + (p.uptime ?? 100), 0) / r.length;
  const loss24 = r.reduce((s, p) => s + (p.loss ?? 0), 0) / r.length;
  const lastIssue = [...r].reverse().find(issue);
  const lastDayIssue = !lastIssue && [...(net.days || [])].reverse().find(d => dayIssue(d) !== 'good');
  const days = net.days || [];
  const uptime30 = net.site?.wanUptime ?? (days.length ? days.reduce((s, d) => s + d.uptimePct, 0) / days.length : null);
  return {
    now: last.lat, avg: lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : null,
    max: Math.max(...r.map(p => p.maxLat ?? p.lat ?? 0)), loss24, uptime24, uptime30,
    lastIssueAt: lastIssue ? lastIssue.t : lastDayIssue ? Date.parse(`${lastDayIssue.date}T12:00`) : null,
    lastIssueKind: lastIssue ? issue(lastIssue) : lastDayIssue ? dayIssue(lastDayIssue) : null,
    outageMin24: Math.round(r.reduce((s, p) => s + (100 - (p.uptime ?? 100)) / 100 * 5, 0)),
  };
}

function renderRoad() {
  const net = state.data.internet;
  const el = $('#road');
  const sum = internetSummary(net);
  const isp = net?.isp || state.data.network?.wan?.isp || '';
  const head = `<div class="card-h"><h2><span class="ic">🛤️</span> The Road${isp ? ` · <span style="font-weight:500">${esc(isp)}</span>` : ''}</h2><span class="spacer"></span><span class="meta">travel conditions to the outside world${net?.source === 'demo' ? ' · demo' : net?.source === 'local' ? ' · sampled locally' : ''}</span></div>`;
  if (!sum) {
    el.innerHTML = head + `<div class="empty">${esc(net?.error || (net?.source === 'local' ? 'Gathering samples. The road map fills in every 5 minutes.' : 'No road reports yet.'))}</div>`;
    return;
  }
  const r = net.recent;
  const yMax = Math.max(40, Math.ceil(Math.max(...r.map(p => p.maxLat ?? p.lat ?? 0)) / 20) * 20);
  const t0 = r[0].t, t1 = r[r.length - 1].t, span = Math.max(1, t1 - t0);
  const X = t => ((t - t0) / span) * 1000;
  const Y = v => 100 - (Math.min(v, yMax) / yMax) * 100;
  const line = r.filter(p => p.lat != null).map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.lat).toFixed(1)}`).join('');
  const band = r.filter(p => p.lat != null);
  const bandPath = band.length ? `M${band.map(p => `${X(p.t).toFixed(1)},${Y(p.maxLat ?? p.lat).toFixed(1)}`).join('L')}L${[...band].reverse().map(p => `${X(p.t).toFixed(1)},${Y(p.lat).toFixed(1)}`).join('L')}Z` : '';
  const step = r.length > 1 ? (r[1].t - r[0].t) : 300000;
  const cellW = step / span * 100;
  const issues = r.filter(issue);
  const days = net.days || [];
  const statusWord = { bad: 'outage', warn: 'packet loss' };
  const lastTxt = sum.lastIssueAt ? `${statusWord[sum.lastIssueKind] || 'rough patch'} ${ago(sum.lastIssueAt)}` : 'none in 30 days';
  const plan = net.plan ? `${fmtRate(net.plan.downBps).replace('/s', '')} ↓ · ${fmtRate(net.plan.upBps).replace('/s', '')} ↑` : '—';

  el.innerHTML = head + `
    <div class="stats">
      <div class="stat"><span>Travel time now</span><b>${r0(sum.now)}<small>ms</small></b><em>24h avg ${r0(sum.avg)} · worst ${r0(sum.max)}</em></div>
      <div class="stat"><span>Ambushes (packet loss)</span><b>${pct(sum.loss24, 3)}</b><em>24h average</em></div>
      <div class="stat"><span>Bridge out (downtime)</span><b>${sum.outageMin24}<small>min</small></b><em>last 24h</em></div>
      <div class="stat"><span>Road open, 24h</span><b>${pct(sum.uptime24, 2)}</b><em>30d ${pct(sum.uptime30, 2)}</em></div>
      <div class="stat"><span>Last trouble</span><b style="font-size:15px;line-height:1.5">${esc(lastTxt)}</b><em>${sum.lastIssueAt ? new Date(sum.lastIssueAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '&nbsp;'}</em></div>
      <div class="stat"><span>Provisioned speed</span><b style="font-size:15px;line-height:1.5">${esc(plan)}</b><em>${esc(isp || 'ISP')}</em></div>
    </div>
    <div class="road-grid">
      <div>
        <div class="chart-h"><span>Latency · last 24 hours</span>
          <span class="legend"><span><i style="background:var(--blue)"></i>avg ms</span><span><i style="background:var(--blue);opacity:.2"></i>worst in 5 min</span><span><i class="st-warn"></i>packet loss</span><span><i class="st-bad"></i>outage</span></span></div>
        <div class="chart" id="lat-chart">
          <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-label="Latency over the last 24 hours">
            <line x1="0" x2="1000" y1="100" y2="100" stroke="#d6be8f" stroke-width="1" vector-effect="non-scaling-stroke"/>
            <line x1="0" x2="1000" y1="50" y2="50" stroke="#e2cfa6" stroke-width="1" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
            <line x1="0" x2="1000" y1="0" y2="0" stroke="#e2cfa6" stroke-width="1" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
            <path d="${bandPath}" fill="var(--blue)" opacity=".16"/>
            <path d="${line}" fill="none" stroke="var(--blue)" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
          </svg>
          <span class="ylab" style="top:0">${yMax}</span><span class="ylab" style="top:50%">${yMax / 2}</span><span class="ylab" style="top:100%">0 ms</span>
          <div class="xh"></div><div class="dot"></div><div class="hit"></div>
        </div>
        <div class="strip" title="Packet loss and outages">${issues.map(p => `<i class="st-${issue(p)}" style="left:${(X(p.t) / 10).toFixed(2)}%;width:${cellW.toFixed(2)}%"></i>`).join('')}</div>
        <div class="xaxis"><span>${hm(t0)}</span><span>${hm(t0 + span / 2)}</span><span>now</span></div>
      </div>
      <div>
        <div class="chart-h"><span>30-day ledger</span><span class="legend"><span><i class="st-good"></i>clear</span><span><i class="st-warn"></i>rough</span><span><i class="st-bad"></i>outage</span></span></div>
        ${days.length ? `<div class="ledger" style="margin-left:0">${days.slice(-30).map((d, i) => `<i class="st-${dayIssue(d)}" data-day="${i}"></i>`).join('')}</div>
        <div class="xaxis" style="margin-left:0"><span>${new Date(`${days.slice(-30)[0].date}T12:00`).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span><span>today</span></div>`
        : '<div class="empty">Daily history needs cloud ISP metrics.</div>'}
      </div>
    </div>`;

  // Hover: crosshair + tooltip on the latency line; per-cell tooltip on the ledger.
  const chart = $('#lat-chart'), hit = chart.querySelector('.hit'), xh = chart.querySelector('.xh'), dot = chart.querySelector('.dot');
  hit.onmousemove = e => {
    const box = hit.getBoundingClientRect();
    const t = t0 + ((e.clientX - box.left) / box.width) * span;
    const p = r.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a);
    const x = X(p.t) / 10;
    xh.style.left = `${x}%`; xh.style.display = 'block';
    if (p.lat != null) { dot.style.left = `${x}%`; dot.style.top = `${Y(p.lat)}%`; dot.style.display = 'block'; }
    const iss = issue(p);
    showTip(e, `<b>${new Date(p.t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</b><br>
      ${r0(p.lat)} ms avg <span class="s">· worst ${r0(p.maxLat)} ms</span><br>
      ${iss === 'bad' ? `✖ Outage: road open ${pct(p.uptime, 1)}` : iss === 'warn' ? `⚠ Packet loss ${pct(p.loss, 2)}` : '<span class="s">✓ Clear</span>'}`);
  };
  hit.onmouseleave = () => { xh.style.display = dot.style.display = 'none'; hideTip(); };
  el.querySelectorAll('[data-day]').forEach(c => {
    const d = days.slice(-30)[+c.dataset.day];
    c.onmousemove = e => showTip(e, `<b>${new Date(`${d.date}T12:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</b><br>
      ${{ bad: '✖ Outage', warn: '⚠ Rough', good: '✓ Clear' }[dayIssue(d)]}<br>
      Open ${pct(d.uptimePct, 2)}${d.outageMin ? ` · ${d.outageMin} min down` : ''}<br>
      <span class="s">${d.lat} ms avg · worst ${d.maxLat} ms · loss ${pct(d.loss, 2)}</span>`);
    c.onmouseleave = hideTip;
  });
}

function showTip(e, html) {
  const tip = $('#tip');
  tip.innerHTML = html; tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.min(innerWidth - w - 8, e.clientX + 14)}px`;
  tip.style.top = `${Math.max(8, e.clientY - h - 12)}px`;
}
function hideTip() { $('#tip').hidden = true; }

// ============================================================================
// The Towers — Wi-Fi health per access point
// ============================================================================
const retryTone = v => v == null ? '' : v < 5 ? 'good' : v < 15 ? 'warn' : 'bad';
const retryGlyph = { good: '✓', warn: '⚠', bad: '✖' };
function renderTowers() {
  const n = state.data.network;
  const el = $('#towers');
  const aps = (n?.devices || []).filter(d => d.type === 'ap');
  const site = state.data.internet?.site;
  const head = `<div class="card-h"><h2><span class="ic">📡</span> The Towers</h2><span class="spacer"></span>${site?.txRetry != null ? `<span class="meta">site retries <b class="radio ${retryTone(site.txRetry)}">${retryGlyph[retryTone(site.txRetry)]} ${pct(site.txRetry, 1)}</b></span>` : ''}</div>`;
  if (!aps.length) { el.innerHTML = head + `<div class="empty">${esc(n?.error || 'No access points found.')}</div>`; return; }
  const worst = d => Math.max(-1, ...(d.radios || []).map(r => r.retries ?? -1));
  const sorted = [...aps].sort((a, b) => worst(b) - worst(a));
  const maxLoad = Math.max(1, ...aps.map(a => a.clients || 0));
  const cursed = sorted.find(a => worst(a) >= 15);
  el.innerHTML = head + `
    ${cursed ? `<div class="cond bad" style="margin-bottom:8px">✖ ${esc(cursed.name)} is cursed: ${pct(worst(cursed), 1)} of packets re-sent</div>` : ''}
    <ul class="tlist">${sorted.map(a => `
      <li>
        ${portrait('📡', a.name, 'sm')}
        <div style="min-width:0">
          <div class="nm">${a.online ? '' : '✖ '}${esc(a.name)}<small>${esc(a.model)}</small></div>
          <div class="load"><span class="bar"><i style="width:${(a.clients || 0) / maxLoad * 100}%"></i></span>${a.online ? `${a.clients ?? '?'} linked` : 'offline'}</div>
        </div>
        <div class="radios">${(a.radios || []).filter(r => r.ghz).map(r => {
          const tone = retryTone(r.retries);
          return `<span class="radio ${tone}" title="${r.ghz} GHz: ${r.retries != null ? `${r.retries}% of transmissions retried` : 'no data'}${r.util != null ? ` · ${r.util}% channel busy` : ''}">${retryGlyph[tone] || ''} ${r.ghz} GHz ${r.retries != null ? pct(r.retries, 1) : '—'}</span>`;
        }).join('') || '<span class="radio">no radio stats</span>'}</div>
      </li>`).join('')}</ul>
    ${(() => {
      // Same channel on two APs = they take turns talking (co-channel contention).
      const byCh = {};
      for (const ap of aps.filter(x => x.online)) for (const r of ap.radios || []) if (r.channel && r.ghz >= 5) (byCh[`${r.ghz}|${r.channel}`] ||= []).push(ap.name);
      const clashes = Object.entries(byCh).filter(([, v]) => v.length > 1);
      return clashes.length ? `<div class="tfoot" style="color:var(--ink-2)">⚠ Shared 5 GHz channels: ${clashes.map(([k, v]) => `<b>ch ${k.split('|')[1]}</b> ${v.map(esc).join(' & ')}`).join(' · ')}. If they can hear each other they take turns talking.</div>` : '';
    })()}
    <div class="tfoot">Retries are packets that had to be re-sent: ✓ under 5% clear · ⚠ 5–15% hexed · ✖ over 15% cursed (interference, weak links or a crowded channel).</div>`;
}


// ============================================================================
// The Forge — home power (Emporia Vue) and The Steed (EV charger)
// ============================================================================
const kw = w => w == null ? '—' : (w / 1000).toFixed(w >= 10000 ? 0 : 1);
function powerSummary(pw) {
  const m = pw?.monitors?.find(x => !x.error);
  if (!m) return null;
  const done = (m.daily || []).filter(d => !d.partial);
  const avg = done.length ? done.reduce((s, d) => s + d.kwh, 0) / done.length : null;
  const today = (m.hourly || []).reduce((s, h) => s + h.kwh, 0);
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const month = (m.daily || []).filter(d => d.t >= monthStart.getTime()).reduce((s, d) => s + d.kwh, 0);
  const mid = new Date().setHours(0, 0, 0, 0);
  const dayFrac = (Date.now() - mid) / 864e5;
  const ev = (pw.ev || [])[0] || null;
  const evW = ev?.w ?? (ev?.charging && ev?.amps ? ev.amps * 240 : 0);
  const evAt = new Map((ev?.trace || []).map(p => [p.t, p.w]));
  const trace = m.trace || [];
  const todayPts = trace.filter(p => p.t >= mid);
  const peak = todayPts.reduce((a, p) => p.w > (a?.w ?? -1) ? p : a, null);
  // Base load: the quiet floor of the last 24h with the EV taken out (10th percentile of 15-min power).
  const houseOnly = trace.filter(p => !p.partial).map(p => Math.max(0, p.w - (evAt.get(p.t) || 0))).sort((a, b) => a - b);
  const base = houseOnly.length >= 8 ? houseOnly[Math.floor(houseOnly.length * 0.1)] : null;
  return { m, avg, today, month, pace: avg ? today / (avg * Math.max(dayFrac, 0.05)) : null, ev, evW, peak, base, evAt, evToday: ev?.todayKwh ?? null };
}
const steedState = ev => !ev ? null
  : (ev.charging || ev.w > 500) ? { glyph: '🐎', word: 'Galloping', text: 'charging', tone: 'good' }
  : ev.connected ? { glyph: '🐴', word: 'Resting', text: 'plugged in, not charging', tone: '' }
  : ev.connected === false ? { glyph: '🌾', word: 'Out to pasture', text: 'no vehicle connected', tone: '' }
  : { glyph: '🐴', word: ev.status || 'Unknown', text: ev.status || 'status unknown', tone: '' };

function forgeSheet(pw) {
  if (!pw) return null;
  if (pw.source === 'error') return errorSheet('forge', 'The Forge', '⚒️', 'Artificer', pw.error);
  const s = powerSummary(pw);
  if (!s) return errorSheet('forge', 'The Forge', '⚒️', 'Artificer', pw.monitors?.[0]?.error || 'no meter data');
  const { m, avg, today, month, ev, evW, peak, base, evToday } = s;
  const st = steedState(ev);
  const conds = [];
  if (st) conds.push([st.glyph, `Steed ${st.word.toLowerCase()}${evW > 500 ? ` (${kw(evW)} kW)` : ''}`, st.tone]);
  const houseW = m.nowW != null ? m.nowW - (evW > 500 ? evW : 0) : null;
  if (houseW > 8000) conds.push(['🔥', 'Furnace roaring', 'warn']);
  else if (houseW != null && base != null && houseW < base * 1.3) conds.push(['🌙', 'Embers (near base load)', 'good']);
  if (s.pace > 1.3) conds.push(['⚠', `Burning hot: ${Math.round(s.pace * 100)}% of a typical day’s pace`, 'warn']);
  return {
    key: 'forge', name: 'The Forge', glyph: '⚒️',
    cls: `Artificer · ${m.model || m.name || 'Emporia'}`, tag: `${kw(m.nowW)} kW now`,
    hp: { cur: today, max: avg || today || 1, curText: `${today.toFixed(0)}`, maxText: `${avg ? avg.toFixed(0) : '?'} kWh`, noTone: true },
    shield: { label: 'kW', value: kw(m.nowW), title: 'Whole-home power right now' },
    conds,
    passive: [[`${kw(m.nowW)} kW`, 'Drawing now'], [`${today.toFixed(1)} kWh`, 'Today'], [`${Math.round(month)} kWh`, 'This month']],
    saves: [
      ['STR', kw(peak?.w), `peak ${peak ? hm(peak.t) : ''}`, peak?.w > 10000], ['DEX', kw(houseW), 'house kW', false],
      ['CON', base != null ? kw(base) : '—', 'base load', base > 800], ['INT', avg ? avg.toFixed(0) : '—', 'typical kWh', false],
      ['WIS', evToday != null ? evToday.toFixed(1) : '—', 'EV kWh today', false], ['CHA', s.pace ? `${Math.round(s.pace * 100)}%` : '—', 'of usual pace', s.pace > 1.3],
    ],
    slots: ev?.maxAmps ? { label: 'The Steed', rows: [['Amps', Math.round((ev.amps || 0) / 8), Math.round(ev.maxAmps / 8)]] } : null,
    resources: [
      ['Base load (always on)', base != null ? `${kw(base)} kW ≈ ${(base * 24 / 1000).toFixed(0)} kWh/day` : '—'],
      ['Peak today', peak ? `${kw(peak.w)} kW at ${hm(peak.t)}` : '—'],
      ['EV share of today', evToday != null && today ? `${Math.round(evToday / today * 100)}%` : '—'],
    ],
    traits: [ev && `${st.glyph} ${ev.name}: ${st.text}${ev.amps ? ` · ${ev.amps}/${ev.maxAmps ?? '?'} A` : ''}`, avg && `📅 typical day ${avg.toFixed(0)} kWh`].filter(Boolean),
  };
}

function renderForge() {
  const pw = state.data.power;
  const el = $('#forge-card');
  el.hidden = !pw;
  if (!pw) return;
  const head = `<div class="card-h"><h2><span class="ic">⚒️</span> The Forge</h2><span class="meta">home power${pw.source === 'demo' ? ' · demo' : ''}</span><span class="spacer"></span><span class="meta">${pw.monitors?.[0]?.volts ? `⚡ ${pw.monitors[0].volts} V · ` : ''}${pw.monitors?.[0]?.at ? `Emporia · ${ago(pw.monitors[0].at)}` : ''}</span></div>`;
  if (pw.source === 'error') { el.innerHTML = head + `<div class="empty">${esc(pw.error)}</div>`; return; }
  const s = powerSummary(pw);
  if (!s) { el.innerHTML = head + `<div class="empty">${esc(pw.monitors?.[0]?.error || 'No readings from the panel yet.')}</div>`; return; }
  const { m, avg, today, month, ev, evW } = s;
  const { peak, base, evAt, evToday } = s;
  const trace = m.trace || [];
  const st = steedState(ev);
  const hours = m.hourly || [];
  const maxH = Math.max(0.5, ...hours.map(x => x.kwh));
  const pace = s.pace;
  el.innerHTML = head + `
    <div class="forge-grid">
      <div class="forge-stats">
        <div class="stat"><span>Drawing now</span><b>${kw(m.nowW)}<small>kW</small></b><em>${evW > 500 && m.nowW ? `${kw(Math.max(0, m.nowW - evW))} kW house + ${kw(evW)} kW EV` : m.nowW > 8000 ? 'roaring' : 'steady flame'}</em></div>
        <div class="stat"><span>Today</span><b>${today.toFixed(1)}<small>kWh</small></b><em>${avg ? `typical day ${avg.toFixed(0)} kWh${pace ? ` · ${pace > 1.15 ? '⚠ ' : ''}${Math.round(pace * 100)}% of usual pace` : ''}` : '&nbsp;'}</em></div>
        <div class="stat"><span>Peak today</span><b>${kw(peak?.w)}<small>kW</small></b><em>${peak ? `at ${hm(peak.t)}` : '&nbsp;'}</em></div>
        <div class="stat"><span>Base load (always on)</span><b>${base != null ? kw(base) : '—'}<small>kW</small></b><em>${base != null ? `≈ ${(base * 24 / 1000).toFixed(0)} kWh a day · ${Math.round(month)} kWh this month` : `${Math.round(month)} kWh this month`}</em></div>
      </div>
      <div>
        <div class="chart-h"><span>Whole home · last 24 hours · kW</span><span class="legend"><span><i style="background:#c0531f"></i>home power</span>${evAt.size ? '<span><i class="st-ev"></i>EV charging</span>' : ''}${base != null ? '<span><i style="border-top:2px dashed var(--ink-2);height:0;width:12px;vertical-align:3px"></i>base load</span>' : ''}</span></div>
        ${trace.length > 1 ? (() => {
          const t0 = trace[0].t, t1 = trace[trace.length - 1].t, span = Math.max(1, t1 - t0);
          const yMax = Math.max(2000, Math.ceil(Math.max(...trace.map(p => p.w)) / 2000) * 2000);
          const X = t => ((t - t0) / span) * 1000, Y = w => 100 - Math.min(w, yMax) / yMax * 100;
          const line = trace.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.w).toFixed(1)}`).join('');
          const area = `${line}L${X(t1)},100L${X(t0)},100Z`;
          const step = trace.length > 1 ? trace[1].t - trace[0].t : 900000;
          const evCells = (m.trace || []).filter(p => (evAt.get(p.t) || 0) > 500);
          return `<div class="chart" id="pw-chart" style="height:120px">
            <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-label="Whole-home power over the last 24 hours">
              <line x1="0" x2="1000" y1="100" y2="100" stroke="#d6be8f" stroke-width="1" vector-effect="non-scaling-stroke"/>
              <line x1="0" x2="1000" y1="50" y2="50" stroke="#e2cfa6" stroke-dasharray="3 4" stroke-width="1" vector-effect="non-scaling-stroke"/>
              <line x1="0" x2="1000" y1="0" y2="0" stroke="#e2cfa6" stroke-dasharray="3 4" stroke-width="1" vector-effect="non-scaling-stroke"/>
              <path d="${area}" fill="#c0531f" opacity=".14"/>
              <path d="${line}" fill="none" stroke="#c0531f" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
              ${base != null ? `<line x1="0" x2="1000" y1="${Y(base).toFixed(1)}" y2="${Y(base).toFixed(1)}" stroke="var(--ink-2)" stroke-width="1.5" stroke-dasharray="5 4" opacity=".6" vector-effect="non-scaling-stroke"/>` : ''}
            </svg>
            <span class="ylab" style="top:0">${yMax / 1000}</span><span class="ylab" style="top:50%">${yMax / 2000}</span><span class="ylab" style="top:100%">0 kW</span>
            <div class="xh"></div><div class="dot" style="background:#c0531f"></div><div class="hit"></div>
          </div>
          ${evAt.size ? `<div class="strip" title="EV charging">${evCells.map(p => `<i class="st-ev" style="left:${(X(p.t) / 10).toFixed(2)}%;width:${(step / span * 100).toFixed(2)}%;height:100%"></i>`).join('')}</div>` : ''}
          <div class="xaxis"><span>${hm(t0)}</span><span>${hm(t0 + span / 2)}</span><span>now</span></div>`;
        })() : '<div class="empty">No power history yet.</div>'}
      </div>
      <div class="steed ${st?.tone || ''}">
        ${ev ? `<div class="chart-h"><span>The Steed · ${esc(ev.name)}</span></div>
          <div class="steed-body"><span class="sg">${st.glyph}</span><div><b>${esc(st.word)}</b><small>${esc(st.text)}</small></div></div>
          <div class="steed-stats"><div><b>${evW > 0 ? kw(evW) : '0'}</b><span>kW</span></div><div><b>${ev.amps ?? '—'}</b><span>of ${ev.maxAmps ?? '?'} A</span></div><div><b>${ev.on === false ? 'off' : 'on'}</b><span>charger</span></div></div>
          <div class="tfoot">${evW > 0 && m.nowW ? `${Math.round(evW / m.nowW * 100)}% of the draw right now. ` : ''}${evToday != null ? `Drank ${evToday.toFixed(1)} kWh today${today ? ` (${Math.round(evToday / today * 100)}% of the house)` : ''}.` : ''}</div>`
        : '<div class="empty">No EV charger on this account.</div>'}
      </div>
    </div>
    ${hours.length ? `<div class="chart-h" style="margin-top:12px"><span>Today by the hour · kWh</span><span>${avg ? `a typical hour ≈ ${(avg / 24).toFixed(1)} kWh` : ''}</span></div>
    <div class="vbars">${Array.from({ length: 24 }, (_, i) => {
      const x = hours.find(hh => new Date(hh.t).getHours() === i);
      return `<div class="vb" ${x ? `data-tiph="${i}|${x.kwh}|${x.partial ? 1 : 0}"` : ''}><i class="${x?.partial ? 'partial' : ''}" style="height:calc(${x ? Math.max(2, x.kwh / maxH * 100).toFixed(1) : 0}% * .82)"></i><span>${i % 3 === 0 ? (i === 0 ? '12a' : i < 12 ? `${i}a` : i === 12 ? '12p' : `${i - 12}p`) : ''}</span></div>`;
    }).join('')}${avg ? `<div class="vavg" style="bottom:calc(${Math.min(100, (avg / 24) / maxH * 100)}% * .82 + 16px)" title="typical hour"></div>` : ''}</div>` : ''}`;
  el.querySelectorAll('[data-tiph]').forEach(b => {
    const [hr, k, partial] = b.dataset.tiph.split('|');
    b.onmousemove = e => showTip(e, `<b>${+hr === 0 ? '12' : +hr > 12 ? +hr - 12 : hr}${+hr < 12 ? ' am' : ' pm'}</b><br>${(+k).toFixed(2)} kWh${+partial ? ' <span class="s">(so far)</span>' : ''}${avg ? `<br><span class="s">typical hour ≈ ${(avg / 24).toFixed(2)} kWh</span>` : ''}`);
    b.onmouseleave = hideTip;
  });
  const chart = el.querySelector('#pw-chart');
  if (chart && trace.length > 1) {
    const t0 = trace[0].t, span = Math.max(1, trace[trace.length - 1].t - t0);
    const yMax = Math.max(2000, Math.ceil(Math.max(...trace.map(p => p.w)) / 2000) * 2000);
    const hit = chart.querySelector('.hit'), xh = chart.querySelector('.xh'), dot = chart.querySelector('.dot');
    hit.onmousemove = e => {
      const box = hit.getBoundingClientRect();
      const t = t0 + ((e.clientX - box.left) / box.width) * span;
      const p = trace.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a);
      const x = (p.t - t0) / span * 100;
      xh.style.left = `${x}%`; xh.style.display = 'block';
      dot.style.left = `${x}%`; dot.style.top = `${100 - Math.min(p.w, yMax) / yMax * 100}%`; dot.style.display = 'block';
      const evp = evAt.get(p.t) || 0;
      showTip(e, `<b>${new Date(p.t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</b><br>${kw(p.w)} kW whole home${evp > 500 ? `<br>🐎 ${kw(evp)} kW EV · ${kw(Math.max(0, p.w - evp))} kW house` : ''}${p.partial ? '<br><span class="s">(interval in progress)</span>' : ''}`);
    };
    hit.onmouseleave = () => { xh.style.display = dot.style.display = 'none'; hideTip(); };
  }
}


// ============================================================================
// The Familiar — a water spirit (Dreo humidifier) bound to the party
// ============================================================================
const familiars = () => (state.data.climate?.devices || []).filter(d => !d.error);
function familiarState(f) {
  if (!f) return null;
  if (f.connected === false) return { glyph: '💀', word: 'Banished (offline)', tone: 'bad' };
  if (f.water === 'empty' || f.waterPct === 0) return { glyph: '🏜️', word: 'Thirsty (tank empty)', tone: 'bad' };
  if (!f.on) return { glyph: '💤', word: 'Dormant (off)', tone: '' };
  if (f.rh != null && f.target != null && f.rh >= f.target) return { glyph: '✨', word: 'Content (at target)', tone: 'good' };
  return { glyph: '🌫️', word: `Misting${f.fog ? ` (level ${f.fog})` : ''}`, tone: 'good' };
}
function familiarSheet(climate, weather) {
  if (!climate) return null;
  if (climate.source === 'error') return errorSheet('familiar', 'The Familiar', '💧', 'Water spirit', climate.error);
  const f = familiars()[0];
  if (!f) return errorSheet('familiar', 'The Familiar', '💧', 'Water spirit', climate.devices?.[0]?.error || 'no humidifier on this account');
  const st = familiarState(f);
  const outRh = weather?.current?.humidity;
  const conds = [[st.glyph, st.word, st.tone]];
  if (f.rh != null && f.rh < 30) conds.push(['🌵', 'Parched air (below 30%)', 'warn']);
  if (f.rh != null && f.rh > 60) conds.push(['🍄', 'Damp air (above 60%, mould risk)', 'warn']);
  if (f.waterPct != null && f.waterPct > 0 && f.waterPct <= 20) conds.push(['🥤', `Running low (${f.waterPct}%)`, 'warn']);
  return {
    key: 'familiar', name: 'The Familiar', glyph: '💧',
    cls: `Water spirit · ${f.name}`, tag: `${r0(f.rh)}% now${f.target != null ? ` · wants ${r0(f.target)}%` : ''}`,
    hp: { cur: f.rh ?? 0, max: f.target || 100, curText: `${r0(f.rh)}%`, maxText: `${r0(f.target)}%`, noTone: true },
    shield: { label: 'RH', value: r0(f.rh), title: 'Indoor relative humidity' },
    conds,
    passive: [[`${r0(f.rh)}%`, 'Indoor humidity'], [`${r0(f.target)}%`, 'Target'], [f.mode || '—', 'Mode']],
    saves: [
      ['STR', f.fog ?? '—', 'mist level', false], ['DEX', f.waterPct != null ? `${f.waterPct}%` : (f.water || '—'), 'water', f.water === 'empty'],
      ['CON', f.workHours ?? '—', 'hours worked', false], ['INT', f.temp != null ? `${r0(f.temp)}°` : '—', 'room temp', false],
      ['WIS', outRh != null ? `${r0(outRh)}%` : '—', 'outdoor RH', false], ['CHA', f.on ? 'on' : 'off', 'power', !f.on],
    ],
    resources: [
      ['Indoor vs outdoor', outRh != null && f.rh != null ? `${r0(f.rh)}% inside · ${r0(outRh)}% outside` : '—'],
      ['Tank', f.water === 'empty' ? 'empty' : f.waterPct != null ? `${f.waterPct}%` : (f.water || '—')],
      ['Model', `${f.product || ''} ${f.model || ''}`.trim() || '—'],
    ],
    traits: [f.hotFog && '♨️ warm mist', 'Comfort zone 40–50% RH'].filter(Boolean),
  };
}


// ============================================================================
// The Pathfinder (the Road) and The Spirekeeper (the Towers)
// ============================================================================
function pathfinderSheet(net) {
  if (!net) return null;
  if (net.source === 'error') return errorSheet('pathfinder', 'The Pathfinder', '🧭', 'Ranger of the road', net.error);
  const sum = internetSummary(net);
  const isp = net.isp || state.data.network?.wan?.isp || 'the ISP';
  if (!sum) return errorSheet('pathfinder', 'The Pathfinder', '🧭', `Ranger · ${isp}`, 'gathering road reports…');
  const days = net.days || [];
  const rough = days.filter(d => dayIssue(d) !== 'good');
  const conds = [];
  if (sum.outageMin24) conds.push(['🌉', `Bridge out ${sum.outageMin24} min today`, 'bad']);
  if (sum.loss24 > 0) conds.push(['🏹', `Ambushed: ${pct(sum.loss24, 3)} packet loss`, 'warn']);
  if (sum.now > 60) conds.push(['🐌', `Slowed: ${r0(sum.now)} ms`, 'warn']);
  if (!conds.length) conds.push(['🛤️', 'Clear roads', 'good']);
  const week = days.slice(-7);
  return {
    key: 'pathfinder', name: 'The Pathfinder', glyph: '🧭',
    cls: `Ranger of the road · ${isp}`, tag: `${r0(sum.now)} ms now`,
    hp: { cur: sum.uptime24, max: 100, curText: pct(sum.uptime24, 1), maxText: 'open', noTone: sum.uptime24 >= 99 },
    shield: { label: 'ms', value: r0(sum.now), title: 'Latency right now' },
    conds,
    passive: [[`${r0(sum.now)} ms`, 'Travel time now'], [`${r0(sum.avg)} ms`, '24h average'], [`${r0(sum.max)} ms`, 'Worst in 24h']],
    saves: [
      ['STR', pct(sum.loss24, 3), 'loss 24h', sum.loss24 > 0.1], ['DEX', pct(sum.uptime24, 2), 'open 24h', sum.uptime24 < 99.9],
      ['CON', pct(sum.uptime30, 2), 'open 30d', sum.uptime30 < 99.5], ['INT', sum.outageMin24, 'min down 24h', sum.outageMin24 > 0],
      ['WIS', net.plan ? fmtRate(net.plan.downBps).replace('/s', '') : '—', 'plan ↓', false], ['CHA', net.plan ? fmtRate(net.plan.upBps).replace('/s', '') : '—', 'plan ↑', false],
    ],
    slots: week.length ? { label: 'Clear days this week', rows: [['7 days', week.filter(d => dayIssue(d) === 'good').length, week.length]] } : null,
    resources: [
      ['Last trouble', sum.lastIssueAt ? ago(sum.lastIssueAt) : 'none in 30 days'],
      ['Rough days (30d)', `${rough.length} of ${days.length || '?'}`],
      ['Worst day', rough.length ? (() => { const w = [...rough].sort((a, b) => b.outageMin - a.outageMin || b.loss - a.loss)[0]; return `${new Date(`${w.date}T12:00`).toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${w.outageMin} min down`; })() : '—'],
    ],
    traits: [`🗺️ ${isp}`],
  };
}

function spirekeeperSheet(n, site) {
  if (!n) return null;
  if (n.source === 'error') return errorSheet('spirekeeper', 'The Spirekeeper', '🗼', 'Keeper of the towers', n.error);
  const aps = (n.devices || []).filter(d => d.type === 'ap');
  if (!aps.length) return null;
  const worst = d => Math.max(-1, ...(d.radios || []).map(r => r.retries ?? -1));
  const sorted = [...aps].sort((a, b) => worst(b) - worst(a));
  const healthy = aps.filter(a => a.online && worst(a) < 15).length;
  const wifi = (n.clients || []).filter(c => !c.wired).length;
  const loads = aps.map(a => a.clients || 0).sort((a, b) => a - b);
  const median = loads[Math.floor(loads.length / 2)] || 0;
  const busiest = [...aps].sort((a, b) => (b.clients || 0) - (a.clients || 0))[0];
  const byCh = {};
  for (const ap of aps.filter(x => x.online)) for (const r of ap.radios || []) if (r.channel && r.ghz >= 5) (byCh[r.channel] ||= []).push(ap.name);
  const clashes = Object.entries(byCh).filter(([, v]) => v.length > 1);
  const conds = [];
  aps.filter(a => !a.online).forEach(a => conds.push(['💀', `Fallen: ${a.name}`, 'bad']));
  sorted.filter(a => worst(a) >= 15).forEach(a => conds.push(['✖', `Cursed: ${a.name} (${pct(worst(a), 1)})`, 'bad']));
  if (clashes.length) conds.push(['⚔️', `Towers quarrel on ch ${clashes.map(c => c[0]).join(', ')}`, 'warn']);
  if (busiest && median && busiest.clients > median * 3 && busiest.clients >= 10) conds.push(['🏋️', `Overburdened: ${busiest.name} (${busiest.clients})`, 'warn']);
  if (!conds.length) conds.push(['📡', 'Clear signals', 'good']);
  const abil = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
  return {
    key: 'spirekeeper', name: 'The Spirekeeper', glyph: '🗼',
    cls: `Keeper of the towers · ${aps.length} spires`, tag: site?.txRetry != null ? `${pct(site.txRetry, 1)} retries` : `${wifi} on Wi-Fi`,
    hp: { cur: healthy, max: aps.length },
    shield: site?.txRetry != null ? { label: 'RTRY', value: Math.round(site.txRetry), title: 'Site-wide Wi-Fi retry rate %' } : { label: 'APs', value: aps.length },
    conds,
    passive: [[wifi, 'On Wi-Fi'], [aps.length, 'Towers'], [site?.txRetry != null ? pct(site.txRetry, 1) : '—', 'Site retries']],
    saves: sorted.slice(0, 6).map((a, i) => [abil[i], worst(a) >= 0 ? pct(worst(a), 1) : '—', a.name, worst(a) >= 15]),
    slots: { label: 'Towers standing clear', rows: [['Healthy', healthy, aps.length]] },
    resources: [...aps].sort((a, b) => (b.clients || 0) - (a.clients || 0)).slice(0, 8)
      .map(a => [`${a.online ? '' : '✖ '}${a.name}`, a.online ? `${a.clients ?? '?'} linked · worst ${worst(a) >= 0 ? pct(worst(a), 1) : '—'}` : 'offline']),
    traits: clashes.map(([ch, v]) => `⚔️ ch ${ch}: ${v.join(' & ')}`),
  };
}

// ============================================================================
// Who's home + strangers
// ============================================================================
function renderHome() {
  const party = state.data.party;
  const el = $('#home');
  if (!party) { el.innerHTML = ''; return; }
  if (!party.length) { el.innerHTML = '<span class="hint">Open a phone’s sheet and ⚑ recruit it to see who’s home</span>'; return; }
  el.innerHTML = party.map(m => {
    const here = m.at === state.realm, elsewhere = m.at && !here;
    return `<div class="member ${m.at ? '' : 'away'} ${elsewhere ? 'elsewhere' : ''}" ${elsewhere ? `data-goto="${esc(m.at)}"` : ''}
      title="${esc(m.label)}: ${m.at ? `at ${esc(m.atName)} since ${hm(m.since)}` : m.lastSeen ? `last seen ${ago(m.lastSeen)}` : 'not seen yet'}">
      <span class="pwrap">${portrait(esc(m.label[0]?.toUpperCase() || '?'), m.label, 'sm')}${elsewhere ? `<span class="emb">${m.emblem}</span>` : ''}</span>
      <span>${esc(m.label)}</span><small>${here ? 'home' : elsewhere ? `at ${esc(m.atName.replace(/^The /, ''))}` : m.lastSeen ? `away ${ago(m.lastSeen).replace(' ago', '')}` : 'away'}</small>
    </div>`;
  }).join('');
}

// ============================================================================
// Sister realms: banner tabs that double as portals
// ============================================================================
function realmVitals(r) {
  const bits = [];
  if (r.clients != null) bits.push(`${r.clients} abroad`);
  if (r.cams) bits.push(`👁 ${r.camsOnline}/${r.cams}`);
  if (r.temp != null) bits.push(`${wx(r.code)[1]} ${Math.round(r.temp)}°`);
  if (r.latency != null) bits.push(`${r.latency} ms`);
  return bits.join(' · ');
}
function renderRealmTabs() {
  const list = state.data.realms || [];
  const el = $('#realms');
  if (list.length < 2) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = list.map(r => {
    const bad = r.down || r.internet === false || (r.cams && r.camsOnline < r.cams) || (r.devices && r.devicesOnline < r.devices);
    const here = (state.data.party || []).filter(m => m.at === r.id).map(m => m.label);
    return `<button class="realm-tab ${r.id === state.realm ? 'active' : ''}" data-goto="${esc(r.id)}">
      <span class="emblem">${r.emblem}</span>
      <span class="rt"><b>${esc(r.name)}</b><small>${esc(r.place)}${here.length ? ` · ${here.map(esc).join(', ')} here` : ''}</small></span>
      <span class="rv"><i class="${bad ? 'warnd' : 'okd'}" title="${bad ? 'Something needs attention' : 'All well'}"></i>${realmVitals(r)}</span>
    </button>`;
  }).join('');
}

function switchRealm(id) {
  if (!id || id === state.realm) return;
  state.realm = id;
  store.set('realm', id);
  const u = new URL(location.href); u.searchParams.set('realm', id); history.replaceState(null, '', u);
  // Fresh map, fresh event memory for the new realm.
  realm.tokens.clear(); realm.slots.clear(); realm.autoSig = ''; realm.lastActor = null; realm.ready = false; realm.arrange = false;
  state.prevClients = state.prevDevices = null; state.prevCharging = null; state.prevFamiliar = null; state.rolls = []; state.seenRolls = new Set();
  if (state.pinned?.kind !== 'party') state.pinned = null;
  $('#realm').innerHTML = ''; $('#watch').dataset.sig = '';
  const r = state.cfg?.realms?.find(x => x.id === id);
  if (r) { $('#house-name').textContent = r.name; document.title = `${r.name} · Party Sheet`; }
  document.body.classList.add('traveling');
  setTimeout(() => document.body.classList.remove('traveling'), 700);
  poll();
}

async function api(method, url, body) {
  url += (url.includes('?') ? '&' : '?') + rq();
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
  state.data.history = await res.json();
  render();
}

// ---------------------------------------------------------------- header
function renderHeader() {
  const { cfg, data } = state;
  const mover = realm.lastActor && data.network?.clients?.find(c => clientKey(c) === realm.lastActor);
  $('#round-line').innerHTML = mover ? `Last on the move: <b>${esc(state.data.history?.party.find(m => m.key === realm.lastActor)?.label || mover.name)}</b>` : `${data.network?.clients?.length ?? 0} adventurers in the realm`;
  const pill = (label, src) => {
    const cls = !src || src.source === 'error' ? 'err' : src.source === 'demo' ? 'demo' : src.stale ? 'err' : '';
    const txt = !src || src.source === 'error' ? 'down' : src.source === 'demo' ? 'demo' : src.stale ? 'stale' : 'live';
    return `<span class="pill ${cls}" title="${esc(src?.error || src?.fetchedAt || '')}">${label} · ${txt}</span>`;
  };
  $('#sources').innerHTML = pill('Network', data.network) + pill('Protect', data.protect) + pill('Weather', data.weather) + pill('News', data.news);
}

function tickClock() {
  const d = new Date();
  $('#clock-time').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('#clock-date').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

function render() {
  if (!state.data) return;
  renderHeader();
  renderRealmTabs();
  if (state.data.realm) { $('#house-name').textContent = state.data.realm.name; document.title = `${state.data.realm.name} · Party Sheet`; }
  renderRealm();
  const key = renderSheet();
  renderParty(partySheets(), !state.pinned || state.pinned.kind === 'party' ? key : null);
  renderRoad();
  renderForge();
  renderTowers();
  renderHome();
  renderWatch();
  renderQuests();
  renderRolls();
  renderCrier();
  renderMonster();
}

// ============================================================================
// Data + interactions
// ============================================================================
async function poll() {
  try {
    const realmAtStart = state.realm;
    const res = await fetch(`/api/all?${rq()}`);
    const data = await res.json();
    if (realmAtStart !== state.realm) return; // switched realms mid-flight
    state.data = data;
    deriveNetworkRolls();
    derivePowerRolls();
    deriveFamiliarRolls();
    render();
  } catch (err) {
    console.error(err);
    $('#round-line').textContent = 'The scrying pool is clouded (server unreachable)…';
  }
}


document.addEventListener('click', e => {
  const t = e.target;
  const act = t.closest('[data-act]')?.dataset.act;
  const goto = t.closest('[data-goto], .portal');
  if (goto) return switchRealm(goto.dataset.goto || goto.dataset.realm);
  if (act === 'arrange') { realm.arrange = !realm.arrange; return render(); }
  if (act === 'reset-layout') return api('DELETE', '/api/map/layout').catch(err => alert(err.message));
  if (act === 'follow') { resumeTour(); return render(); }
  if (act === 'pause') {
    const sh = partySheets()[state.cycle.idx % partySheets().length];
    state.pinned = { kind: 'party', key: sh.key }; return render();
  }
  const key = t.closest('[data-key]')?.dataset.key;
  if (act === 'recruit') {
    const c = state.data.network?.clients?.find(x => clientKey(x) === key);
    const label = prompt(`Who carries “${c?.name || key}”? (e.g. Sam)`, '');
    if (label?.trim()) api('POST', `/api/party/${encodeURIComponent(key)}`, { label: label.trim() }).catch(err => alert(err.message));
    return;
  }
  if (act === 'dismiss') return api('DELETE', `/api/party/${encodeURIComponent(key)}`).catch(err => alert(err.message));
  if (act === 'ack') return api('POST', `/api/strangers/${encodeURIComponent(key)}/ack`).catch(err => alert(err.message));
  const party = t.closest('[data-party]');
  if (party) {
    const key = party.dataset.party;
    if (state.pinned?.kind === 'party' && state.pinned.key === key) resumeTour(key);
    else state.pinned = { kind: 'party', key };
    return render();
  }
  const tok = t.closest('.tok');
  if (tok) {
    const c = state.data.network?.clients?.find(x => clientKey(x) === tok.dataset.key);
    if (c) { state.pinned = { kind: 'client', key: c.id }; return render(); }
    return;
  }
  const site = t.closest('.site');
  if (site && !realm.arrange) { state.pinned = { kind: 'device', key: site.dataset.dev }; return render(); }
  const cam = t.closest('[data-cam]');
  if (cam) {
    if (state.pinned?.kind === 'camera' && state.pinned.key === cam.dataset.cam) {
      const lb = $('#lightbox');
      lb.querySelector('img').src = cam.querySelector('img').src;
      lb.querySelector('.lb-cap').textContent = cam.querySelector('b').textContent;
      lb.hidden = false;
    } else {
      state.pinned = { kind: 'camera', key: cam.dataset.cam };
      render();
    }
    return;
  }
  if (t.closest('#lightbox')) { $('#lightbox').hidden = true; return; }
  if (t.matches('[data-rmq]')) {
    const mine = store.get('quests', []); mine.splice(+t.dataset.rmq, 1); store.set('quests', mine); t.blur(); renderQuests();
  }
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.ack) { api('POST', `/api/strangers/${encodeURIComponent(t.dataset.ack)}/ack`).catch(err => alert(err.message)); return; }
  if (t.dataset.q) { const done = store.get('done', {}); done[t.dataset.q] = t.checked; store.set('done', done); t.blur(); renderQuests(); }
  if (t.dataset.mq) { const mine = store.get('quests', []); mine[+t.dataset.mq].done = t.checked; store.set('quests', mine); t.blur(); renderQuests(); }
});

document.addEventListener('submit', e => {
  if (e.target.id !== 'qadd') return;
  e.preventDefault();
  const v = e.target.q.value.trim();
  if (!v) return;
  store.set('quests', [...store.get('quests', []), { text: v, done: false }]);
  e.target.q.value = '';
  e.target.q.blur();
  renderQuests();
});

document.addEventListener('input', e => { if (e.target.id === 'lore') store.set('lore', e.target.textContent); });
document.addEventListener('focusout', e => { if (e.target.id === 'lore') setTimeout(renderQuests, 0); });
document.addEventListener('keydown', e => {
  if (e.target.closest('input, [contenteditable]')) return;
  if (e.key === 'Escape') { $('#lightbox').hidden = true; resumeTour(); render(); }
});

// ---------------------------------------------------------------- realm hover + arrange (drag)
document.addEventListener('mousemove', e => {
  if (realm.drag) return;
  const tok = e.target.closest?.('.tok'), site = e.target.closest?.('.site');
  const n = state.data?.network;
  if (tok && n) {
    const key = tok.dataset.key;
    const c = n.clients.find(x => clientKey(x) === key);
    const m = state.data.history?.party.find(x => x.key === key);
    const s = state.data.history?.strangers.find(x => x.key === key);
    const at = c && n.devices.find(d => d.id === c.uplinkId);
    return showTip(e, c
      ? `<b>${esc(m ? `${m.label} · ` : '')}${esc(c.name)}</b><br>${clientGlyph(c)} ${c.wired ? 'wired' : 'Wi-Fi'} at ${esc(at?.name || 'the castle')}<br>
         <span class="s">${esc(c.ip)} · here ${fmtDur(c.uptimeSec)}${c.rxBps + c.txBps ? ` · ${fmtRate(c.rxBps + c.txBps)}` : ''}</span>${s ? '<br>👤 Stranger, never seen before' : ''}`
      : (() => {
          const cm = (state.data.party || []).find(x => x.where.some(w => w.key === key) || `party:${x.label.toLowerCase()}` === key);
          return `<b>${esc(cm?.label || m?.label || key)}</b><br>${cm?.at ? `${cm.emblem} At ${esc(cm.atName)} since ${hm(cm.since)}` : '🌲 Out in the wilds'}<br><span class="s">${cm?.lastSeen ? `last seen ${ago(cm.lastSeen)}` : 'not seen yet'}</span>`;
        })());
  }
  const portal = e.target.closest?.('.portal');
  if (portal && state.data?.realms) {
    const r = state.data.realms.find(x => x.id === portal.dataset.realm);
    if (r) return showTip(e, `<b>${r.emblem} ${esc(r.name)}</b> · ${esc(r.place)}<br>${realmVitals(r)}<br><span class="s">Click to travel there</span>`);
  }
  if (site && n) {
    const d = n.devices.find(x => x.id === site.dataset.dev);
    if (!d) return;
    const here = n.clients.filter(c => c.uplinkId === d.id).length;
    return showTip(e, `<b>${esc(d.name)}</b><br>${SITE_KIND[d.type] || 'Waystone'} · ${esc(d.model)}<br>
      <span class="s">${d.online ? `${here} dwell here` : 'offline'}${(d.radios || []).filter(r => r.ghz).map(r => `<br>${r.ghz} GHz${r.channel ? ` ch ${r.channel}` : ''}: ${r.retries != null ? `${pct(r.retries, 1)} retries` : '—'}`).join('')}</span>`);
  }
  if (e.target.closest?.('#realm svg')) hideTip();
});
document.addEventListener('pointerdown', e => {
  const site = e.target.closest?.('#realm .site');
  if (!site || !realm.arrange) return;
  e.preventDefault();
  const pos = sitePositions(state.data.network.devices);
  realm.drag = { id: site.dataset.dev, pos };
  $('#realm svg.realm').classList.add('dragging');
  hideTip();
});
document.addEventListener('pointermove', e => {
  if (!realm.drag) return;
  const p = realmPoint(e);
  realm.drag.pos[realm.drag.id] = { x: p.x, y: p.y };
  renderRealm();
});
document.addEventListener('pointerup', () => {
  if (!realm.drag) return;
  const out = {};
  for (const [id, p] of Object.entries(realm.drag.pos)) out[id] = { x: p.x / MAP_W, y: p.y / MAP_H };
  realm.drag = null;
  $('#realm svg.realm').classList.remove('dragging');
  api('PUT', '/api/map/layout', out).catch(err => alert(err.message));
});

// ---------------------------------------------------------------- the tour
function currentSheetKey() {
  if (state.pinned && state.pinned.kind !== 'party') return null;
  if (state.pinned) return state.pinned.key;
  const sh = partySheets(); return sh[state.cycle.idx % sh.length]?.key;
}
function resumeTour(fromKey) {
  const sh = state.data ? partySheets() : [];
  const i = sh.findIndex(x => x.key === (fromKey || state.pinned?.key));
  if (i >= 0) state.cycle.idx = i;
  state.pinned = null;
  state.cycle.startedAt = Date.now();
}
function tourTick() {
  if (!state.data || document.hidden) return;
  const now = Date.now();
  if (state.pinned !== state.pinnedRef) { state.pinnedRef = state.pinned; state.pinnedAt = now; }
  // A poke at the wall display shouldn't freeze it forever.
  if (state.pinned && !state.pinned.sticky && !state.cycle.hover && now - state.pinnedAt > state.cycle.resumeAfter) { resumeTour(); render(); return; }
  if (state.pinned || !state.cycle.ms || realm.drag || realm.arrange) return;
  if (state.cycle.hover) { state.cycle.startedAt += 500; return; }   // hold: freeze the clock while reading
  const bar = $('#party .tourbar');
  if (bar) bar.style.width = `${Math.min(100, (now - state.cycle.startedAt) / state.cycle.ms * 100).toFixed(1)}%`;
  if (document.activeElement?.closest?.('#quests')) return;      // don't yank things while typing a quest
  if (now - state.cycle.startedAt >= state.cycle.ms) {
    state.cycle.idx = (state.cycle.idx + 1) % partySheets().length;
    state.cycle.startedAt = now;
    renderSheet();
    renderParty(partySheets(), currentSheetKey());
    $('#sheet').classList.remove('turning'); void $('#sheet').offsetWidth; $('#sheet').classList.add('turning');
  }
}

// ---------------------------------------------------------------- boot
(async function boot() {
  tickClock();
  setInterval(tickClock, 1000);
  try {
    state.cfg = await (await fetch('/api/config')).json();
  } catch { /* server will be retried by poll */ }
  const ids = (state.cfg?.realms || []).map(r => r.id);
  const qs = new URLSearchParams(location.search);
  state.realm = [qs.get('realm'), store.get('realm', null)].find(x => ids.includes(x)) || ids[0] || null;
  const r = state.cfg?.realms?.find(x => x.id === state.realm);
  if (r) { $('#house-name').textContent = r.name; document.title = `${r.name} · Party Sheet`; }
  // Wall displays: ?rotate=90 tours the realms every 90 seconds.
  const rot = Number(qs.get('rotate'));
  if (rot >= 15 && ids.length > 1) setInterval(() => { if (!document.hidden) switchRealm(ids[(ids.indexOf(state.realm) + 1) % ids.length]); }, rot * 1000);
  const pinFromHash = () => {
    const h = location.hash.slice(1);
    state.pinned = ['warden', 'pathfinder', 'sentinels', 'spirekeeper', 'herald', 'keep', 'forge', 'familiar'].includes(h) ? { kind: 'party', key: h, sticky: true } : null;
  };
  pinFromHash();
  addEventListener('hashchange', () => { pinFromHash(); render(); });
  await poll();
  setInterval(poll, POLL_MS);
  setInterval(refreshSnapshots, state.cfg?.snapshotMs || SNAPSHOT_MS);
  // ?cycle=N seconds (0 = off). Default 15s.
  if (qs.has('cycle')) state.cycle.ms = Math.max(0, Number(qs.get('cycle')) || 0) * 1000;
  setInterval(tourTick, 500);
  const sheetEl = $('#sheet');
  sheetEl.addEventListener('mouseenter', () => { state.cycle.hover = true; });
  sheetEl.addEventListener('mouseleave', () => { state.cycle.hover = false; });
})();
