# ⚔ Hearthkeeper

A house dashboard styled as a D&D party sheet. Your network, cameras, internet connection, Wi-Fi,
power, weather and news become a party of characters. Each has HP, armor, conditions and a
character sheet. Your devices walk around a living map of the network as tokens.

It works with UniFi Network and Protect, Emporia energy monitors, Dreo humidifiers, Open-Meteo
weather and RSS news, and it can watch several properties ("sister realms") at once. There are
no dependencies: just Node ≥ 20 and a browser.

![The Hearth: party row, live network map and a character sheet](docs/screenshots/hero.png)

<sub>Screenshots use the built-in demo data (`npm run demo`); every name, place and device in them is made up.</sub>

```sh
cp .env.example .env   # then fill it in
npm start              # http://localhost:8080
npm run demo           # everything on fake data
```

Sources that aren't configured fall back to demo data, so the page always renders. The pills in
the top right show each source's state: **live**, **demo**, **stale** (serving the last good data),
or **down**.

## A tour in pictures

**The Road, The Watch and The Towers:** internet quality over 24 h and 30 days, camera
snapshots, and Wi-Fi health per access point, including channel quarrels.

![The Road, The Watch and The Towers](docs/screenshots/road-watch-towers.png)

While touring, the big sheet beside the map cycles through the party every 15 s. The Sentinels'
sheet features a live snapshot from the most recently active camera.

![The Sentinels' character sheet with a featured camera](docs/screenshots/sentinels-sheet.png)

**The Forge:** whole-home power from an Emporia Vue, with base load, peak and a 24-hour trace.
EV charging is marked underneath, next to **The Steed** (the EV charger).

![The Forge and The Steed](docs/screenshots/forge.png)

**Sister realms:** each property gets a banner tab. Party members at the other property wait by
its portal on the map.

![The Lake House, with Sam and Alex waiting at the portal to the Hearth](docs/screenshots/lake-realm.png)

**Quests, Rolls and the Sky:** auto-generated chores, camera and network events as dice rolls,
and the weather as a monster stat block, with the forecast as its Actions.

![Quest log, rolls and the weather monster](docs/screenshots/quests-rolls-sky.png)

<details><summary>Whole page</summary>

![Full dashboard](docs/screenshots/overview.png)
</details>

## The party

| Character | Source | HP | Shield |
|---|---|---|---|
| 🛡️ **The Warden**, Gateway Paladin | Internet / WAN | Health score (latency, drops, offline gear) | Latency (ms) |
| 👁️ **The Sentinels**, Watch Order | UniFi Protect | Cameras online | Cameras recording |
| 📯 **The Herald**, Bard | Weather + news | Temperature across today's low→high | UV index |
| 🏰 **The Keep**, Construct | UniFi hardware | Devices online | Gateway temperature |

Also in the party: **🧭 The Pathfinder** (the Road: latency, packet loss, uptime, rough days),
**🗼 The Spirekeeper** (the Towers: Wi-Fi health per AP, channel quarrels, overloaded towers),
**⚒️ The Forge** (Emporia power) and **💧 The Familiar** (Dreo humidifier), when those are configured.
The Sentinels' sheet features a live snapshot from the most recently active camera.

**The tour:** the big sheet beside the map cycles through the party every 15 s. A progress bar
fills along the active card, and hovering over the sheet holds it. Clicking a card, token,
location or camera pins that sheet, and the tour resumes after 3 minutes untouched. Use the
⏸/↺ button to pause or resume. `?cycle=20` sets the interval and `?cycle=0` turns the tour off.
A URL like `http://host:8080/#sentinels` pins a sheet permanently, which suits a wall tablet.

## The board

- **The Realm**: a living map of the network. Locations are the gateway (castle), switches
  (villages) and access points (watchtowers), joined by roads that follow the real uplinks. Every
  client is a token at the place it's connected to. When a Wi-Fi device roams to another AP, its
  token walks there and leaves a trail. Newcomers walk in from the Wilds and leavers walk out to it.
  Party members get gold rings and name banners, and wait in the Wilds while away. Strangers get a
  red "?" badge. Hover for details, or click a token or location to open its sheet. **✥ Arrange**
  lets you drag locations to match your floor plan; positions are saved on the server.
- **The Road**: internet quality. Latency over the last 24 h (hover for details), packet loss and
  outages marked underneath, a 30-day ledger of clear/rough/outage days, uptime, and when the last
  trouble was. Uses Ubiquiti's cloud ISP metrics with a cloud key; otherwise the server samples
  latency itself every 5 minutes.
- **The Towers**: Wi-Fi health per access point, showing client load and the retry rate per radio
  (✓ under 5% · ⚠ 5–15% · ✖ over 15% "cursed"), plus the site-wide retry rate.
- **Who's home**: open a phone's sheet and click **⚑ Recruit to party**. Its owner appears in the
  top bar and greys out once the phone has been off the network for 10 minutes. Arrivals and
  departures show up in Rolls.
- **Strangers**: any device never seen before raises a quest and a roll. Tick it off, or click
  "Known ally" on its sheet, to stop flagging it. Devices present on the very first run are trusted.
- **The Forge** (with an Emporia Vue): whole-home power now (split into house and EV), today's
  kWh against a typical day, peak today, base load (the always-on floor, with the EV taken out), a
  24-hour power trace with EV charging marked underneath, and an hourly chart. **The Steed** is the
  EV charger: galloping (charging), resting (plugged in) or out to pasture, with kW, amps and kWh
  today. Set `EMPORIA_EMAIL`/`EMPORIA_PASSWORD`. This uses the same cloud API as Emporia's own MCP
  server (undocumented and in beta), and `node scripts/emporia-probe.mjs` prints what your account
  returns.
- **The Familiar** (with a Dreo humidifier): a water spirit bound to the party. HP is indoor
  humidity against its target. It shows as Misting, Content (at target), Dormant, or **Thirsty**
  when the tank is empty, which adds a refill quest and a roll. Its sheet compares indoor and
  outdoor humidity. Set `DREO_EMAIL`/`DREO_PASSWORD`. This uses the unofficial Dreo cloud API
  (as in the hass-dreo integration), and `node scripts/dreo-probe.mjs` prints what your account returns.
- **The Watch**: camera snapshots, refreshed every 10 s. Click a camera to open its sheet, then
  click it again for a full-size view.
- **Quest Log**: quests generated from the house (offline gear, firmware upgrades, a parcel at the
  door, a hard freeze, rain tomorrow), plus your own quests and a lore note. These are saved in the
  browser's localStorage.
- **Rolls**: camera detections (d20 = confidence ÷ 5) and network events (arrivals, departures,
  devices going down or coming back).
- **The Town Crier**: headlines from your RSS feeds.
- **The Sky**: the current weather as a monster stat block. Its name, size and alignment come from
  the conditions. **Actions** are the 5-day forecast and **Legendary Actions** are the next 16 hours.

## Sister realms (several properties)

Add a `realms.json` (see `realms.example.json`) to watch more than one place:

```json
{ "realms": [
  { "id": "hearth", "name": "The Hearth",     "emblem": "🔥", "console": "Home - Dream Machine", "protectConsole": "Home-NVR" },
  { "id": "lake",   "name": "The Lake House", "emblem": "⚓", "console": "Lake - Dream Machine" }
] }
```

Each realm has its own map, cameras, weather, road and towers, plus its own history file
(`data/history-<id>.json`). Banner tabs above the party switch between realms and show each
realm's vitals. Weather uses `lat`/`lon` if given; otherwise the first realm uses `WEATHER_*`
and the others use the location their console reports.

- **Party across realms:** members are matched by name. Recruit "Sam's iPhone" at both places
  as "Sam", and the top bar shows where Sam is. On the other realm's map, Sam waits by its
  swirling portal, and arrivals in one realm appear in the other's Rolls.
- **Travel:** click a tab, a portal on the map, or a who's-home chip. `?realm=lake` links
  straight to a realm, and `?rotate=90` tours the realms every 90 s (good for a wall display).

## UniFi setup

Create a **local-only** user on the console (UniFi OS → Admins & Users) with view-only access to
Network and Protect, then set `UNIFI_USERNAME`/`UNIFI_PASSWORD`. This mode uses the classic
endpoints, which have the most detail: WAN latency, throughput, speedtest, Wi-Fi experience, motion
and smart-detect events.

Alternatively, use an API key with the official integration API. It has less data: no WAN
latency, no per-client traffic (so initiative goes to the newest arrivals), and no motion history.

- **Cloud key** (created on unifi.ui.com): `UNIFI_HOST=https://api.ui.com`,
  `UNIFI_CONSOLE="<console name>"`. Requests go through Ubiquiti's cloud connector, so this works
  away from home too. Don't use `https://unifi.ui.com`; that's the web UI and just redirects to a login page.
- **Local key** (created on the console under Network → Settings → Control Plane → Integrations):
  `UNIFI_HOST=https://192.168.1.1`.

Self-signed console certificates are accepted.

## Files

```
server.js        HTTP server, TTL cache, /api/* routes, snapshot proxy
lib/config.js    .env loader
lib/unifi.js     UniFi OS client (session or API key; Network + Protect)
lib/weather.js   Open-Meteo (no key)
lib/news.js      RSS/Atom parser
lib/history.js   known devices, party members, presence events (data/history.json)
lib/mock.js      demo data
public/          index.html, style.css, app.js (vanilla JS, no build step)
```

## Disclaimer

Hearthkeeper is a personal project. It isn't affiliated with or endorsed by Ubiquiti, Emporia,
Dreo or Wizards of the Coast. The Emporia and Dreo integrations use undocumented cloud APIs (the
same ones their apps and open-source clients use), so they can break when those services change.
Your credentials stay in your local `.env`, and tokens are cached in `data/`. Neither is
committed.

## License

[MIT](LICENSE)
