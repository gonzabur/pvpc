// Lógica pura del PVPC: sin DOM ni red.
export const VERSION = '2.0.2';
const TZ = 'Europe/Madrid';
const fmtMadrid = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

// Fecha (YYYY-MM-DD) y hora (0-23) actuales en Madrid para un instante dado.
export function madridNow(date = new Date()) {
  const p = Object.fromEntries(fmtMadrid.formatToParts(date).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

export function addDays(ymd, n) {
  return new Date(Date.parse(ymd + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
}

// AAAA-MM-DD real (rechaza 2026-02-30 o 2026-13-01).
export const isValidDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && addDays(s, 0) === s;

export function buildUrl(start, end) {
  return 'https://apidatos.ree.es/es/datos/mercados/precios-mercados-tiempo-real'
    + `?start_date=${start}T00:00&end_date=${end}T23:59&time_trunc=hour`;
}

export const toKwh = (eurMwh) => eurMwh / 1000;

// Respuesta de REE -> forma compacta (la que se guarda en el dispositivo):
// { p: { 'AAAA-MM-DD': [{ hour, price, t }] }, s: { 'AAAA-MM-DD': { 'HH': €/kWh } } }  (p = PVPC, s = media horaria del spot)
// Un día de spot sin exactamente 96 cuartos (sin datos aún, hueco o cambio horario) no entra en s.
export function extract(json) {
  if (json.errors) throw new Error('La API devolvió un error');
  const serie = json.included?.find((x) => x.id === '1001');
  if (!serie) throw new Error('Sin serie PVPC');
  const out = { p: {}, s: {} }, q = {};
  for (const v of serie.attributes.values) {
    (out.p[v.datetime.slice(0, 10)] ??= []).push({ hour: v.datetime.slice(11, 13), price: toKwh(v.value), t: Date.parse(v.datetime) });
  }
  for (const v of json.included.find((x) => x.id === '600')?.attributes.values ?? []) (q[v.datetime.slice(0, 10)] ??= []).push(v);
  for (const [d, vs] of Object.entries(q)) {
    if (vs.length !== 96) continue;
    const h = {};
    for (const v of vs) h[v.datetime.slice(11, 13)] = (h[v.datetime.slice(11, 13)] ?? 0) + toKwh(v.value) / 4;
    out.s[d] = h;
  }
  return out;
}

const allValle = (d) => period(d, 12) === 'valle';
const HH = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));

// Precios del día por hora ('HH' -> €/kWh) si el día tiene PVPC y spot de las 24 horas; si no, null.
function fullDay(x, d) {
  const p = x.p[d], s = x.s[d];
  return p?.length === 24 && s && HH.every((h) => s[h] !== undefined) ? { p: Object.fromEntries(p.map((e) => [e.hour, e.price])), s } : null;
}

// Parte del cambio del spot que llega al PVPC (0-1). El PVPC mezcla spot y futuros, así que no lo sigue al 100 %.
// Regresión con los 21 días anteriores a ymd: cada hora y tipo de día con su media, pendiente común. Sin datos suficientes, 1.
export function spotShare(x, ymd) {
  let sxy = 0, sxx = 0;
  for (const valle of [true, false]) {
    const r = [];
    for (let n = 1; n <= 21; n++) {
      const d = addDays(ymd, -n), f = allValle(d) === valle && fullDay(x, d);
      if (f) r.push(f);
    }
    if (r.length < 2) continue;
    for (const h of HH) {
      const mp = r.reduce((a, f) => a + f.p[h], 0) / r.length, ms = r.reduce((a, f) => a + f.s[h], 0) / r.length;
      for (const f of r) { sxy += (f.s[h] - ms) * (f.p[h] - mp); sxx += (f.s[h] - ms) ** 2; }
    }
  }
  return sxx > 1e-9 ? Math.min(1, Math.max(0, sxy / sxx)) : 1;
}

// PVPC estimado de ymd a partir de su spot: [{ hour, price, t }], o [] si falta algo (nunca estimaciones parciales).
// Media ponderada (50/30/20) de los 3 últimos días del mismo tipo de peaje (todo valle o laborable), cada uno corregido
// por lo que cambia el spot × spotShare. Solo usa días anteriores a ymd.
// Contrastado con REE (ago-nov 2026): error medio 1,4 cént/kWh frente a 2,2 del método anterior (spot + diferencia de hace 7 días).
const PESOS = [0.5, 0.3, 0.2];
export function estimate(x, ymd) {
  const s = x.s[ymd];
  return s && HH.every((h) => s[h] !== undefined) ? fromRefs(x, ymd, s, spotShare(x, ymd)) : [];
}

// Precio habitual de ymd (misma media, sin spot): orienta por la mañana, cuando aún no hay nada publicado de mañana.
// [] sin referencias o si ese día cambia la hora.
export function typical(x, ymd) {
  const off = (d) => madridNow(new Date(d + 'T00:00:00Z')).hour;
  return off(ymd) === off(addDays(ymd, 1)) ? fromRefs(x, ymd, null, 0) : [];
}

function fromRefs(x, ymd, s, b) {
  const refs = [];
  for (let n = 1; n <= 28 && refs.length < 3; n++) {
    const d = addDays(ymd, -n), f = allValle(d) === allValle(ymd) && fullDay(x, d);
    if (f) refs.push(f);
  }
  if (!refs.length) return [];
  const tot = refs.reduce((a, _, i) => a + PESOS[i], 0);
  // Medianoche de Madrid de ymd: la hora de Madrid a las 00:00 UTC es justo el desfase (1 o 2 h). Con 96 cuartos no hay cambio horario.
  const utc = Date.parse(ymd + 'T00:00:00Z'), t0 = utc - madridNow(new Date(utc)).hour * 36e5;
  return HH.map((h, k) => ({
    hour: h, t: t0 + k * 36e5,
    price: refs.reduce((a, f, i) => a + PESOS[i] / tot * (f.p[h] + (s ? b * (s[h] - f.s[h]) : 0)), 0),
  }));
}

// Error medio absoluto (€/kWh) que habría tenido la estimación en los últimos n días hasta ymd, o null con menos de 3 comparables.
export function estimateError(x, ymd, n = 7) {
  const e = [];
  for (let k = 0; k < n; k++) {
    const d = addDays(ymd, -k), real = fullDay(x, d), est = real ? estimate(x, d) : [];
    if (est.length) e.push(est.reduce((a, v) => a + Math.abs(v.price - real.p[v.hour]), 0) / 24);
  }
  return e.length >= 3 ? e.reduce((a, b) => a + b) / e.length : null;
}

// Datos compactos -> { today, tomorrow, estimate, error, hist }: arrays de { hour, price, t, spot } (€/kWh, t en ms; spot puede faltar).
// Lanza error si no hay datos de hoy; mañana vacío es normal (y entonces, si se puede, estimate). hist: días hasta hoy, el más reciente primero.
export function build(x, today, tomorrow) {
  const day = (d, list) => (list ?? []).map((e) => ({ ...e, spot: x.s[d]?.[e.hour] }));
  const out = { today: day(today, x.p[today]), tomorrow: day(tomorrow, x.p[tomorrow]), estimate: [], error: null, typical: [] };
  if (!out.today.length) throw new Error('Sin precios de hoy');
  if (!out.tomorrow.length) {
    out.estimate = day(tomorrow, estimate(x, tomorrow));
    if (out.estimate.length) out.error = estimateError(x, today);
    else out.typical = typical(x, tomorrow);
  }
  out.hist = Object.keys(x.p).filter((d) => d <= today).sort().reverse().map((date) => ({ date, day: x.p[date] }));
  return out;
}
export const parse = (json, today, tomorrow) => build(extract(json), today, tomorrow);

// Índice de la hora vigente en el instante nowMs (-1 si no está en el día).
// Por instante, no por hora: en el día de 25 horas la hora 02 aparece dos veces.
export const currentIndex = (day, nowMs) => day.findIndex((e) => nowMs >= e.t && nowMs < e.t + 36e5);

export function stats(day) {
  const p = day.map((e) => e.price);
  const min = Math.min(...p);
  const max = Math.max(...p);
  return {
    min, max,
    minI: p.indexOf(min), maxI: p.indexOf(max),
    avg: p.reduce((a, b) => a + b) / p.length,
  };
}

// Tercil del rango del propio día: 'barato' | 'medio' | 'caro'.
export function level(price, { min, max }) {
  const step = (max - min) / 3;
  return price <= min + step ? 'barato' : price >= max - step ? 'caro' : 'medio';
}

export const fmtNum = (p) => p.toFixed(4).replace('.', ',');
export const fmt = (p) => `${fmtNum(p)} €/kWh`;

// 'AAAA-MM-DD' -> 'vie 13 nov'
export const fmtDate = (ymd) => new Intl.DateTimeFormat('es-ES', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
  .format(Date.parse(ymd + 'T12:00:00Z')).replace(',', '');

// '13' -> '13-14', '23' -> '23-24'
export const fmtRange = (h) => `${h}-${String(Number(h) + 1).padStart(2, '0')}`;

// Periodo de peaje 2.0TD de una hora (hora local de Madrid) del día ymd: 'valle' | 'llano' | 'punta'.
// ponytail: solo festivos nacionales de fecha fija; ignora autonómicos y los trasladados a lunes (Semana Santa incluida);
// Ceuta y Melilla tienen otras franjas. Ampliar la lista FESTIVOS si hace falta.
const FESTIVOS = ['01-01', '01-06', '05-01', '08-15', '10-12', '11-01', '12-06', '12-08', '12-25'];
export function period(ymd, hour) {
  const dow = new Date(ymd + 'T00:00:00Z').getUTCDay();
  if (dow === 0 || dow === 6 || FESTIVOS.includes(ymd.slice(5))) return 'valle';
  const h = Number(hour);
  return h < 8 ? 'valle' : (h >= 10 && h < 14) || (h >= 18 && h < 22) ? 'punta' : 'llano';
}

// --- Calculadora de carga del coche ---
// ponytail: IEE 5,11269632 % y luego IVA 21 %; ignora el mínimo del IEE por MWh y el término de potencia.
// Los tipos cambian por ley: actualizar aquí.
export const TAX = 1.0511269632 * 1.21;

// Potencia de la línea (kW) y la que realmente se usa (limitada por el máximo del coche/cargador). phases: 1 | 3.
export function chargeKw(phases, amps, maxKw) {
  const line = (phases === 3 ? 400 * Math.sqrt(3) : 230) * amps / 1000;
  return { line, kw: Math.min(line, maxKw) };
}

// kWh tomados de la red para pasar de socPct a targetPct, con pérdidas de carga (eff).
export const chargeEnergy = (batKwh, socPct, targetPct, eff = 0.9) => batKwh * (targetPct - socPct) / 100 / eff;

// Tramos horarios que ocupa una carga de hours horas (tolera el error de coma flotante: 15.000000000000002 -> 15).
export const slotsNeeded = (hours) => Math.ceil(hours - 1e-9);

// Tramos que ocupa una carga que empieza en un tramo del que solo queda la fracción f (la hora en curso, "ahora").
export const chargeSlots = (hours, f = 1) => 1 + Math.max(0, slotsNeeded(hours - f));

// € (sin impuestos) consumiendo kw durante hours horas desde el tramo start; la última hora parcial cuenta en proporción.
// firstFraction: parte disponible del tramo 0 (0 < f <= 1; la hora en curso). null si se sale de los precios disponibles.
export function chargeCost(prices, start, hours, kw, firstFraction = 1) {
  const f = start === 0 ? firstFraction : 1;
  if (!(hours > 0 && kw > 0 && f > 0)) return null;
  const need = chargeSlots(hours, f);
  if (start + need > prices.length) return null;
  let cost = prices[start] * Math.min(f, hours);
  for (let i = 1, left = hours - f; i < need; i++, left--) cost += prices[start + i] * Math.min(1, left);
  return cost * kw;
}

// Inicio más barato que cabe: { start, cost } (empate -> el más temprano), o null.
export function cheapestStart(prices, hours, kw, firstFraction = 1) {
  if (!(firstFraction > 0)) return null;
  let best = null;
  for (let s = 0; s < prices.length; s++) {
    const cost = chargeCost(prices, s, hours, kw, firstFraction);
    if (cost !== null && (!best || cost < best.cost - 1e-12)) best = { start: s, cost };
  }
  return best;
}

// Plan de carga de kwh kWh desde el tramo start. kws: kW constantes (número) o kW de cada tramo (array indexado como prices;
// P1/P2 cambian según el periodo). Cada tramo aporta kW × tiempo disponible (el tramo 0 solo firstFraction); el último, en proporción.
// { cost (€ sin impuestos), hours (duración real), slots (tramos que ocupa) }, o null si no cabe o kW/kWh no válidos.
export function chargePlan(prices, start, kwh, kws, firstFraction = 1) {
  if (!(kwh > 0 && firstFraction > 0)) return null;
  let left = kwh, cost = 0, hours = 0, slots = 0;
  for (let i = start; left > 1e-9; i++) {
    const k = Array.isArray(kws) ? kws[i] : kws;
    if (i >= prices.length || !(k > 0)) return null;
    const take = Math.min(left, k * (i === 0 ? firstFraction : 1));
    cost += prices[i] * take; hours += take / k; left -= take; slots++;
  }
  return { cost, hours, slots };
}

// Inicio más barato con chargePlan: { start, cost, hours, slots } (empate -> el más temprano), o null.
// ok(start, plan): filtro opcional (p. ej. que la carga termine antes de una hora límite).
export function cheapestPlan(prices, kwh, kws, firstFraction = 1, ok = () => true) {
  let best = null;
  for (let s = 0; s < prices.length; s++) {
    const p = chargePlan(prices, s, kwh, kws, firstFraction);
    if (p && ok(s, p) && (!best || p.cost < best.cost - 1e-12)) best = { start: s, ...p };
  }
  return best;
}

// € (sin impuestos) que se pagan a la red con las placas (kwp, ws = W/m² de cada tramo): como chargePlan, pero en cada tramo
// la energía solar de ese tiempo (ws/1000 × kwp × PERF × horas) se resta de lo que consume el coche (sin bajar de 0). null si no cabe.
// comp (€/kWh de cada tramo): compensación de excedentes a la que se renuncia por cada kWh solar que se queda el coche.
export function chargeGridCost(prices, start, kwh, kws, ws, kwp, firstFraction = 1, comp = null) {
  if (!(kwh > 0 && firstFraction > 0)) return null;
  let left = kwh, cost = 0;
  for (let i = start; left > 1e-9; i++) {
    const k = Array.isArray(kws) ? kws[i] : kws;
    if (i >= prices.length || !(k > 0)) return null;
    const take = Math.min(left, k * (i === 0 ? firstFraction : 1));
    const sun = Math.min(take, ws[i] / 1000 * kwp * PERF * take / k);
    cost += prices[i] * (take - sun) + (comp ? comp[i] * sun : 0); left -= take;
  }
  return cost;
}

// W/m² que quedan para el coche o un aparato cuando la casa ya gasta casaKw: así las funciones de sol no cambian.
export const spareSun = (ws, kwp, casaKw) => ws.map((w) => (kwp > 0 ? Math.max(0, w - casaKw * 1000 / (kwp * PERF)) : 0));

// Índice del menor coste (null = no cabe) que cumple ok, o -1. Empate -> el más temprano.
export function minIndex(costs, ok = () => true) {
  let b = -1;
  costs.forEach((c, i) => { if (c !== null && ok(i) && (b < 0 || c < costs[b] - 1e-12)) b = i; });
  return b;
}

// Diferencia (€ sin impuestos) por debajo de la cual no merece la pena esperar: 3 céntimos con impuestos o el 2 %.
export const margin = (cost) => Math.max(0.03 / TAX, 0.02 * cost);

// Inicio recomendado: el más temprano que no se aleja del mínimo más que margin. -1 si no cabe ninguno.
export function bestStart(costs, ok = () => true) {
  const m = minIndex(costs, ok);
  return m < 0 ? -1 : costs.findIndex((c, i) => c !== null && ok(i) && c <= costs[m] + margin(costs[m]));
}

// 3.9 -> '3 h 54 min'; 0.5 -> '30 min'
export function fmtDuration(hours) {
  const m = Math.round(hours * 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

// --- Previsión solar (Open-Meteo) ---
export const PERF = 0.8;  // rendimiento global de la instalación (pérdidas de inversor, temperatura, suciedad…)
export const geoUrl = (q) => 'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(q) + '&count=5&language=es&countryCode=ES';
export const forecastUrl = (lat, lon) => `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
  + '&hourly=weather_code,shortwave_radiation,is_day&daily=weather_code,shortwave_radiation_sum,sunshine_duration,sunrise,sunset'
  + '&timezone=Europe%2FMadrid&forecast_days=3';

export const ICON_ES = { sun: 'Soleado', psun: 'Parcialmente nuboso', cloud: 'Nublado', rain: 'Lluvia' };
// Código WMO -> 'sun' | 'psun' | 'cloud' | 'rain' (nieve y desconocidos: 'cloud').
export function weatherIcon(code) {
  if (code === 0 || code === 1) return 'sun';
  if (code === 2) return 'psun';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || (code >= 95 && code <= 99)) return 'rain';
  return 'cloud';
}

// Sol del tramo local ymd + hour ('HH' o número) en la respuesta horaria de Open-Meteo, o null si falta.
// Se busca por texto 'AAAA-MM-DDTHH:00' (hora local de Madrid, a prueba de cambios horarios). shortwave_radiation es la
// media de la hora ANTERIOR a su marca: el tramo h-h+1 usa la marca h+1. Icono e is_day, la marca h.
export function slotSolar(hourly, ymd, hour) {
  const h = Number(hour);
  const stamp = (d, k) => `${d}T${String(k).padStart(2, '0')}:00`;
  const i = hourly.time.indexOf(stamp(ymd, h));
  const j = hourly.time.indexOf(h === 23 ? stamp(addDays(ymd, 1), 0) : stamp(ymd, h + 1));
  const w = hourly.shortwave_radiation[j];
  if (i < 0 || j < 0 || typeof w !== 'number') return null;
  return { w, icon: weatherIcon(hourly.weather_code[i]), day: hourly.is_day[i] === 1 || hourly.is_day[j] === 1 };
}

// kWh de las placas (kwp) que aprovecha el coche en una carga de kwh kWh desde el tramo start; ws = W/m² de cada tramo.
// Mismos tramos que chargeGridCost: en cada tramo, como mucho lo que consume el coche en él. null si no cabe o kW/kWh no válidos.
export function solarKwh(ws, start, kwh, kws, kwp, firstFraction = 1) {
  if (!(kwh > 0 && firstFraction > 0 && kwp >= 0)) return null;
  let left = kwh, sun = 0;
  for (let i = start; left > 1e-9; i++) {
    const k = Array.isArray(kws) ? kws[i] : kws;
    if (i >= ws.length || !(k > 0)) return null;
    const take = Math.min(left, k * (i === 0 ? firstFraction : 1));
    sun += Math.min(take, ws[i] / 1000 * kwp * PERF * take / k); left -= take;
  }
  return sun;
}

// Inicio con más sol aprovechable: { start, kwh } (empate -> el más temprano), o null. ok(start): filtro opcional.
export function bestSolarStart(ws, kwh, kws, kwp, firstFraction = 1, ok = () => true) {
  let best = null;
  for (let s = 0; s < ws.length; s++) {
    const sun = solarKwh(ws, s, kwh, kws, kwp, firstFraction);
    if (sun !== null && ok(s) && (!best || sun > best.kwh + 1e-12)) best = { start: s, kwh: sun };
  }
  return best;
}

export const dailyKwhM2 = (mj) => mj / 3.6;

// '2026-11-15T07:52', '2026-11-15T17:48' -> [8, 18] (horas redondeadas de salida y puesta de sol)
export const sunHours = (sunrise, sunset) => [sunrise, sunset].map((s) => Math.round(Number(s.slice(11, 13)) + Number(s.slice(14, 16)) / 60));

// Evento de calendario (iCalendar) con aviso al empezar. start y end en ms.
export function ics({ title, start, end, text = '' }) {
  const z = (t) => new Date(t).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const esc = (x) => x.replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//pvpc//ES', 'BEGIN:VEVENT', `UID:${start}-${end}@pvpc`, `DTSTAMP:${z(start)}`,
    `DTSTART:${z(start)}`, `DTEND:${z(end)}`, `SUMMARY:${esc(title)}`, `DESCRIPTION:${esc(text)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(title)}`, 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}
