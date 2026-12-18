import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Minimal .env loader (no dependencies). Real env vars win over the file.
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}
loadEnv(path.join(root, '.env'));

const e = process.env;
const demo = e.DEMO === '1' || e.DEMO === 'true';

export const config = {
  root,
  port: Number(e.PORT) || 8080,
  houseName: e.HOUSE_NAME || 'The Hearth',
  demo,
  unifi: {
    host: (e.UNIFI_HOST || '').replace(/\/+$/, ''),
    site: e.UNIFI_SITE || 'default',
    username: e.UNIFI_USERNAME || '',
    password: e.UNIFI_PASSWORD || '',
    apiKey: e.UNIFI_API_KEY || '',
    console: e.UNIFI_CONSOLE || '',
    // Protect can live on a different console (e.g. a dedicated NVR); defaults to UNIFI_CONSOLE.
    protectConsole: e.UNIFI_PROTECT_CONSOLE || '',
  },
  weather: {
    lat: e.WEATHER_LAT || '',
    lon: e.WEATHER_LON || '',
    place: e.WEATHER_PLACE || 'Home',
  },
  units: e.UNITS === 'metric' ? 'metric' : 'imperial',
  newsFeeds: (e.NEWS_FEEDS || 'https://feeds.npr.org/1001/rss.xml')
    .split(',').map(s => s.trim()).filter(Boolean),
};

// Optional realms.json: several properties ("sister realms"), each with its own console(s).
// Without it there's a single realm built from the env vars above.
const realmsFile = e.REALMS_FILE ? path.resolve(e.REALMS_FILE) : path.join(root, 'realms.json');
const fileRealms = fs.existsSync(realmsFile) ? JSON.parse(fs.readFileSync(realmsFile, 'utf8')).realms : null;
config.realms = (fileRealms?.length ? fileRealms : [{}]).map((r, i) => ({
  id: String(r.id || (i ? `realm${i + 1}` : 'hearth')).replace(/[^\w-]/g, ''),
  name: r.name || (i ? `Realm ${i + 1}` : config.houseName),
  emblem: r.emblem || (i ? '⚓' : '🔥'),
  console: r.console ?? (i ? '' : config.unifi.console),
  protectConsole: r.protectConsole ?? (i ? '' : config.unifi.protectConsole),
  // Weather: explicit coordinates, else (first realm) the WEATHER_* env, else the console's reported location.
  lat: r.lat ?? (i ? '' : config.weather.lat),
  lon: r.lon ?? (i ? '' : config.weather.lon),
  place: r.place || (i ? '' : config.weather.place),
  // Emporia energy monitor: "emporia": true in realms.json, or the first realm by default.
  emporia: r.emporia ?? (i === 0 && !fileRealms?.some(x => x.emporia)),
  dreo: r.dreo ?? (i === 0 && !fileRealms?.some(x => x.dreo)),
}));
config.emporia = { email: e.EMPORIA_EMAIL || '', password: e.EMPORIA_PASSWORD || '' };
config.emporia.configured = !demo && !!(config.emporia.email && config.emporia.password);
config.dreo = { email: e.DREO_EMAIL || '', password: e.DREO_PASSWORD || '' };
config.dreo.configured = !demo && !!(config.dreo.email && config.dreo.password);

config.unifi.configured = !demo && !!config.unifi.host &&
  !!((config.unifi.username && config.unifi.password) || config.unifi.apiKey);
config.weather.configured = !demo && !!config.weather.lat && !!config.weather.lon;
config.news = { configured: !demo && config.newsFeeds.length > 0 };
