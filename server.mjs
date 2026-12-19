// server.mjs
// Server-app der lister ALLE tog fra Roskilde mod København H (KH),
// København Syd (NEL) og Østerport (KK) via mittog.dk, med vognantal,
// mellemstop og sammensætning pr. tog.
//
// Kør:   npm start   (Node 18+; kræver npm-afhængigheder)
// Åbn:   http://localhost:3000
//
// Datakilde: REST-endpoint https://api.mittog.dk/api/departure/RO/ som
// mittog.dk's detaljevisning bygger på. Hver "Trains"--post indeholder en
// Routes-liste, hvor hvert element er en vogn eller et togsæt med UnitId (fx
// "ABS-11", "BK-12", "MG-11") og døre ("Doors") med servicetyper. Antal vogne
// beregnes via UNIT_CARRIAGES-tabellen (enkeltvogne = 1, motorvognssæt pr. litra).
//
// API:
//   GET /api/departures   -> ALLE aktuelle tog fra Roskilde mod KH/NEL/KK, med vogne og sammensætning
//   GET /api/raw          -> seneste rå snapshot fra mittog

import http from 'node:http';
import { createMqttClientPublisher, readMqttConfig } from './mqtt.mjs';

const PORT = process.env.PORT || 3000;
const STATION = 'RO';                   // Roskilde
// København H = KH, København Syd = NEL, Østerport = KK
const TARGETS = new Set(['KH', 'NEL', 'KK']);
const TARGET_NAMES = { KH: 'København H', NEL: 'København Syd', KK: 'Østerport' };
// Hvor mange minutter ud i fremtiden en afgang stadig vises
const WINDOW_MINUTES = 60;
// Navne på stationer, der typisk optræder som destination/mellemstop fra RO.
// Mangler en station her, vises koden (fx "HTÅ") i stedet.
const STATION_NAMES = {
  KH: 'København H', NEL: 'København Syd', KK: 'Østerport', VPT: 'Vesterport',
  N: 'Nørreport', HTÅ: 'Høje Taastrup', KB: 'Køge', RO: 'Roskilde',
  GSL: 'Greve', SOL: 'Solrød', KØ: 'København Østerport',
  HN: 'Helsingør', KL: 'Klampenborg', HC: 'Hillerød', SP: 'Springforbi',
};
function stationName(code) {
  return (STATION_NAMES[code] || code).replace(/ /g, '\u00A0'); // hold navnet sammen i én linje
}

// Præfiks pr. produktkode i feedet (produkt -> togtype-label).
// RØ/RR/RV/EP/IR = DSB regional (Re), IC = Intercity, L/IL = Intercity Lily,
// IE/EX = ICE, EC/EJ = EuroCity, ØP/SK/SP = Øresundståg m.fl.
const PRODUCT_PREFIX = {
  RØ: 'Re', RR: 'Re', RV: 'Re', EP: 'Re', IR: 'Re',
  RA: 'RA', RX: 'Rex', AX: 'Rex',
  IC: 'IC', L: 'ICL', IL: 'ICL', IE: 'ICE', EX: 'ICE', EC: 'EC', EJ: 'EC',
  ØP: 'Øresund', SK: 'Øresund', SP: 'Øresund',
  SJ: 'SJ', JP: 'BTE',
};
function trainLabel(product, number) {
  const p = PRODUCT_PREFIX[product];
  return p ? `${p}\u00A0${number}` : number;
}
const BOARD_URL = `https://api.mittog.dk/api/departure/${STATION}/`;
const POLL_MS = 15000;

const TZ = 'Europe/Copenhagen';
const UNSET = '01-01-0001';

function parseDkTime(v) {
  if (typeof v !== 'string' || v.startsWith(UNSET)) return null;
  const m = v.match(/^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m) { const d = new Date(v); return isNaN(d) ? null : d; }
  const [, d, mo, y, h, mi, s] = m.map(Number);
  return dkTimeToUtc([y, mo, d, h, mi, s]);
}

function dkTimeToUtc(p) {
  const [y, mo, d, h, mi, s = 0] = p;
  const utcGuess = Date.UTC(y, mo - 1, d, h, mi, s);
  const off = tzOffsetMinutes(new Date(utcGuess));
  return new Date(utcGuess - off * 60000);
}

function tzOffsetMinutes(d) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = {};
  for (const { type, value } of dtf.formatToParts(d)) p[type] = value;
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((asUtc - d.getTime()) / 60000);
}

// Antal vogne pr. enhed. De fleste elementer i sammensætningen er enkeltvogne
// (ABS, BK, B, EB osv.). Nogle er motorvognssæt med flere faste vogne:
//   MG  = IC4, 4 vogne pr. sæt
//   MFA/MFB = IC5 (Stadler FLIRT); feedet anfører A- og B-delen separat,
//     så hver anført enhed tæller 2, og et par (fx MFA-11 + MFA-21) giver 4.
// Tilføj nye litraer her, hvis der dukker andre sættyper op.
const UNIT_CARRIAGES = { MG: 4, MFA: 2, MFB: 2 };

function unitCarriages(unitId) {
  const litra = String(unitId || '').split('-')[0];
  return UNIT_CARRIAGES[litra] ?? 1;
}

// Vognsammensætning: ét Routes-element pr. vogn eller pr. togsæt.
function composition(train) {
  const coaches = [];
  for (const r of train.Routes || []) {
    if (!r.UnitId) continue;
    coaches.push({
      carriages: unitCarriages(r.UnitId),
      unitId: r.UnitId,
      unitType: r.UnitType || null,
      doors: (r.Doors || []).map((d) => ({
        number: d.Number,
        services: d.Services || [],
      })),
    });
  }
  return coaches;
}

function extractDepartures(message, now = new Date()) {
  const data = message?.data || {};
  const out = [];
  for (const train of data.Trains || []) {
    const product = String(train.Product || '');
    const scheduled = parseDkTime(train.ScheduleTimeDeparture || train.ScheduleTime);
    if (!scheduled) continue;
    const expected = parseDkTime(train.EstimatedTimeDeparture || train.DelayTime) || scheduled;

    // Rute: destinations- og stoppestationskoder (KH, NEL osv.)
    // samt forventet ankomsttid til hvert stop
    const dest = new Set();
    const stops = new Set();
    const arrivals = {};
    for (const r of train.Routes || []) {
      if (r.DestinationStationId) dest.add(r.DestinationStationId);
      for (const s of r.Stations || []) {
        stops.add(s.StationId);
        const t = parseDkTime(s.ExpectedDateTime);
        if (t && TARGETS.has(s.StationId) && !arrivals[s.StationId]) arrivals[s.StationId] = t;
      }
    }
    for (const d of train.TargetStation || []) dest.add(d);

    const toCph = [...dest, ...stops].some((c) => TARGETS.has(c));
    if (!toCph) continue;
    // Vis kun afgange inden for det kommende vindue
    if (expected - now > WINDOW_MINUTES * 60000) continue;

    const coaches = composition(train);
    const carriageTotal = coaches.reduce((s, c) => s + c.carriages, 0) || null;
    out.push({
      trainId: String(train.TrainId || ''),
      number: String(train.PublicTrainId || train.TrainId || ''),
      label: trainLabel(product, String(train.PublicTrainId || train.TrainId || '')),
      product,
      line: train.LineName || null,
      operator: train.TOC || null,
      destinations: [...dest],
      destinationNames: [...dest].map(stationName),
      stops: [...stops].filter((c) => c !== STATION),
      track: train.TrackCurrent || train.TrackOriginal || null,
      trackChanged: !!(train.TrackOriginal && train.TrackCurrent && train.TrackOriginal !== train.TrackCurrent),
      cancelled: train.IsCancelledDeparture ?? !!train.IsCancelled,
      departed: parseDkTime(train.TrainDeparted) != null,
      scheduled: scheduled.toISOString(),
      expected: expected.toISOString(),
      minutesToDeparture: Math.max(0, Math.ceil((expected - now) / 60000)),
      arrival: (() => {
        const code = ['KH', 'NEL', 'KK'].find((c) => arrivals[c]);
        if (!code) return null;
        return {
          station: stationName(code),
          expected: arrivals[code].toISOString(),
          travelMinutes: Math.round((arrivals[code] - expected) / 60000),
        };
      })(),
      delayMinutes: Math.max(0, Math.round((expected - scheduled) / 60000)),
      carriages: carriageTotal,
      composition: coaches.map((c) => c.unitId),
      cphStops: [...stops].filter((c) => TARGETS.has(c)).map(stationName),
      doors: coaches.flatMap((c) => c.doors.map((d) => ({ ...d, unitId: c.unitId }))),
    });
  }
  out.sort((a, b) => new Date(a.expected) - new Date(b.expected));
  return { created: data.Created || null, departures: out };
}

// ---------- Polling af mittog REST-endpoint ----------
let latest = { created: null, departures: [] };
let rawLast = null;
let lastOk = null;

const mqttConfig = readMqttConfig(process.env);
const mqttPublisher = mqttConfig ? createMqttClientPublisher(mqttConfig) : null;

function currentSnapshot() {
  return { station: STATION, lastOk, ...latest };
}

async function poll() {
  try {
    const res = await fetch(BOARD_URL, { headers: { Origin: 'https://mittog.dk' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    rawLast = await res.json();
    latest = extractDepartures(rawLast);
    lastOk = new Date().toISOString();
    if (mqttPublisher) await mqttPublisher.publishSnapshot(currentSnapshot());
  } catch (e) {
    console.error('Hentning fejlede:', e.message);
  }
}
poll();
const pollTimer = setInterval(poll, POLL_MS);

// ---------- HTTP-server + web-UI ----------

const html = `<!doctype html>
<html lang="da"><head><meta charset="utf-8">
<title>Tog Roskilde til København</title>
<style>
  body{font-family:system-ui,sans-serif;margin:2rem;max-width:900px;background:#fafafa;color:#111}
  h1{font-size:1.4rem} .muted{color:#666;font-size:.85rem}
  table{border-collapse:collapse;width:100%;background:#fff;box-shadow:0 1px 3px #0002}
  th,td{padding:.5rem .7rem;border-bottom:1px solid #eee;text-align:left;font-size:.9rem}
  th{background:green;color:#fff}
  .cancel{color:#b00;text-decoration:line-through}
  .late{color:#c60}
  details summary{cursor:pointer}
</style></head><body>
<h1>Alle tog fra Roskilde mod København</h1>
<table><thead><tr>
<th>Tog</th><th>Forventet afgang</th><th>Min til afgang</th><th>Ankomst</th><th>Rejsetid</th><th>Forsinkelse</th><th>Spor</th><th>Vogne</th><th>Stopper ved</th>
</tr></thead><tbody id="rows"></tbody></table>
<p class="muted">Kilde: mittog.dk live-tavle. Viser afgange den næste time. Opdateres hvert 15. sek.</p>
<script>
function dk(s){return s?new Date(s).toLocaleTimeString('da-DK',{timeZone:'Europe/Copenhagen',hour:'2-digit',minute:'2-digit'}):''}
async function load(){
  const r=await fetch('/api/departures');
  const j=await r.json();
  document.getElementById('rows').innerHTML=j.departures.map(t=>
    '<tr class="'+(t.cancelled?'cancel':'')+'"><td>'+(t.label||t.number)+'</td><td>'+dk(t.expected)+'</td>'+
    '<td><b>'+t.minutesToDeparture+'</b></td>'+
    '<td>'+(t.arrival?dk(t.arrival.expected):'–')+'</td>'+
    '<td>'+(t.arrival?t.arrival.travelMinutes+' min':'–')+'</td>'+
    '<td class="'+(t.delayMinutes>0?'late':'')+'">'+t.delayMinutes+' min</td>'+
    '<td>'+t.track+(t.trackChanged?' (skiftet)':'')+'</td><td><b>'+(t.carriages??'?')+'</b></td>'+
    '<td>'+(t.cphStops&&t.cphStops.length?t.cphStops.join(', '):'–')+'</td></tr>').join('')
    || '<tr><td colspan="9">Ingen tog mod København på tavlen lige nu</td></tr>';
}
load(); setInterval(load,30000);
</script></body></html>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('content-type', 'application/json; charset=utf-8');
  if (url.pathname === '/api/departures') {
    res.end(JSON.stringify(currentSnapshot()));
  } else if (url.pathname === '/api/raw') {
    res.end(JSON.stringify(rawLast));
  } else {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(html);
  }
});
server.listen(PORT, () => console.log(`Kører på http://localhost:${PORT}`));

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(pollTimer);
  server.close();
  if (mqttPublisher) await mqttPublisher.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
