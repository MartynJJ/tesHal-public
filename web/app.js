'use strict';
const $ = s => document.querySelector(s);
const STEPS = 72, SEQ = { wings: 24, frunk: 16, trunk: 16 };
const VIEW = { overview: 8, climate: null, charge: 24, controls: 10, history: 4 };
let S = null, tab = 'overview', az = 8, goal = 8, version = 0, anim = null, frameKey = '', armedUntil = 0, drag = null, more = null, tel = null, jobs = [];
const loaded = new Set();

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v !== null && v !== undefined) e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.filter(Boolean));
  return e;
}
let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}
async function api(path, body) {
  const opt = body === undefined ? { cache: 'no-store' } : { method: 'POST', cache: 'no-store', headers: { 'X-tesHal': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const r = await fetch(path, opt);
  if (r.status === 401) { location.reload(); throw new Error('signed out'); }
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j };
}

const src = key => '/frames/' + key + '.webp?v=' + version;
function preload(keys) {
  for (const k of keys) if (!loaded.has(k)) { loaded.add(k); new Image().src = src(k); }
}
function show(key) {
  if (key !== frameKey) { frameKey = key; const car = $('#car'); delete car.dataset.fallback; car.src = src(key); }
}
document.addEventListener('error', e => {
  const car = e.target;
  if (car.id === 'car' && !car.dataset.fallback) { car.dataset.fallback = '1'; car.src = '/frames/side.webp?v=' + version; }
}, true);
const turn = i => 'turn' + String(((i % STEPS) + STEPS) % STEPS).padStart(2, '0');
function openState() {
  const st = (S && S.state) || {};
  if (st.rt) return 'trunk';
  if (st.ft) return 'frunk';
  if (st.pr || st.dr) return 'wings';
  return null;
}
const ANGLE = { wings: 8, frunk: 8, trunk: 26 };
function tick() {
  if (tab === 'climate') return show('xray');
  const want = drag ? null : openState();
  if (anim && anim.name !== want) {
    anim.level -= 1;
    if (anim.level <= 0) anim = null; else return show(anim.name + anim.level);
  }
  const target = want && tab === 'overview' ? ANGLE[want] : goal;
  if (!drag && target !== null) {
    const d = ((target - az) % STEPS + STEPS * 1.5) % STEPS - STEPS / 2;
    if (d) { az = (az + Math.sign(d) * Math.min(3, Math.ceil(Math.abs(d) * 0.16)) + STEPS) % STEPS; return show(turn(az)); }
  }
  if (want && tab === 'overview') {
    preload(Array.from({ length: SEQ[want] }, (_, i) => want + (i + 1)));
    anim = anim || { name: want, level: 0 };
    anim.level = Math.min(SEQ[want], anim.level + 1);
    return show(anim.name + anim.level);
  }
  show(turn(az));
}
const view = $('#view');
view.addEventListener('pointerdown', e => { if (tab === 'climate') return; drag = { x: e.clientX, az }; goal = null; view.setPointerCapture(e.pointerId); });
view.addEventListener('pointermove', e => { if (drag) az = (((drag.az - Math.round((e.clientX - drag.x) / 5)) % STEPS) + STEPS) % STEPS; });
for (const n of ['pointerup', 'pointercancel']) view.addEventListener(n, () => { drag = null; });

const tempUnitF = () => S && S.units && S.units.gui_temperature_units === 'F';
const temp = c => c === undefined || c === null ? '–' : tempUnitF() ? Math.round(c * 9 / 5 + 32) + ' °F' : (Math.round(c * 2) / 2) + ' °C';
const when = s => new Date(s * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const psi = bar => bar ? (bar * 14.5038).toFixed(0) + ' psi' : '–';

async function wake() {
  const r = await api('/api/wake', {});
  if (!r.ok && r.status !== 429) return toast('Could not wake the car: ' + (r.j.error || r.status)), false;
  toast('Waking the car', 30000);
  for (let i = 0; i < 12; i++) {
    await new Promise(res => setTimeout(res, 5000));
    const o = await api('/api/online');
    if (o.j.online) { toast('Car is awake'); load(); return true; }
  }
  toast('The car did not wake. Try again in a minute.');
  return false;
}
async function send(id, value, label, guarded) {
  toast(label + '…', 30000);
  let r = await api('/api/command', { id, value });
  if (r.status === 409 && r.j.asleep) {
    if (!await wake()) return;
    if (guarded) return toast('Car is awake. Check again, then press and hold.', 6000);
    r = await api('/api/command', { id, value });
  }
  toast(r.ok ? label + ': done' : label + ' failed: ' + (r.j.error || r.status), r.ok ? 2500 : 8000);
  if (r.ok) setTimeout(load, 2500); else render();
}

const row = (label, right, sub) => el('div', { class: 'row' },
  el('div', { class: 'label', text: label }, sub && el('small', { text: sub })), right);
const value = text => el('div', { class: 'value', text });
const btn = (text, fn, cls) => el('button', { type: 'button', class: cls, text, onclick: fn });
const ctl = (...kids) => el('div', { class: 'ctl' }, ...kids);
function seg(options, current, fn) {
  return el('div', { class: 'seg' }, ...options.map(([v, label]) =>
    el('button', { type: 'button', text: label, 'aria-pressed': String(v === current), onclick: () => fn(v, label) })));
}
const onOff = (id, label, current, sub) => row(label,
  seg([[false, 'Off'], [true, 'On']], current === undefined || current === null ? undefined : !!current, v => send(id, v, label + (v ? ' on' : ' off'))), sub);
function stepper(label, shown, down, up) {
  return el('div', { class: 'ctl stepper' }, el('button', { type: 'button', text: '−', 'aria-label': label + ' down', onclick: down }),
    el('b', { text: shown }), el('button', { type: 'button', text: '+', 'aria-label': label + ' up', onclick: up }));
}

function holdButton(id, text) {
  const armed = Date.now() < armedUntil;
  const b = el('button', { type: 'button', class: 'hold', text, disabled: !armed });
  let timer = null;
  const stop = () => { clearTimeout(timer); timer = null; b.classList.remove('holding'); };
  b.addEventListener('pointerdown', () => { if (b.disabled) return; b.classList.add('holding'); timer = setTimeout(() => { stop(); send(id, null, text, true); }, 900); });
  for (const n of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(n, stop);
  b.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.repeat && confirm(text + '?')) send(id, null, text, true); });
  b.addEventListener('contextmenu', e => e.preventDefault());
  return b;
}
async function arm(on) {
  const r = await api('/api/arm', { on });
  if (r.ok) armedUntil = Date.now() + r.j.seconds * 1000;
  render();
}

const hmin = m => m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min';
const CH = { w: 640, h: 220, l: 62, r: 12, t: 12, b: 26 };
const svgEl = (tag, attrs = {}, ...kids) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids.filter(k => k !== undefined && k !== null && k !== false));
  return e;
};
const dayTick = ts => new Date(ts * 1000).toLocaleDateString([], { day: 'numeric', month: 'short' });
function niceTicks(lo, hi, n = 4) {
  if (hi <= lo) hi = lo + 1;
  const raw = (hi - lo) / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(st => st >= raw);
  const out = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step / 2; v += step) out.push(+v.toFixed(6));
  return out;
}
function table(head, rows) {
  return el('table', { class: 'tbl' }, el('thead', {}, el('tr', {}, ...head.map(h => el('th', { text: h })))),
    el('tbody', {}, ...rows.map(r => el('tr', {}, ...r.map(c => el('td', { text: String(c) }))))));
}
function lineChart(pts, fmtY, label) {
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const ticks = niceTicks(Math.min(...ys), Math.max(...ys));
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const X = x => CH.l + (x1 === x0 ? 0 : (x - x0) / (x1 - x0)) * (CH.w - CH.l - CH.r);
  const Y = y => CH.h - CH.b - ((y - y0) / (y1 - y0 || 1)) * (CH.h - CH.t - CH.b);
  return svgEl('svg', { viewBox: `0 0 ${CH.w} ${CH.h}`, class: 'plot', role: 'img', 'aria-label': label },
    ...ticks.map(v => svgEl('g', {}, svgEl('line', { class: 'grid', x1: CH.l, x2: CH.w - CH.r, y1: Y(v), y2: Y(v) }),
      svgEl('text', { x: CH.l - 6, y: Y(v) + 4, 'text-anchor': 'end' }, fmtY(v)))),
    svgEl('polyline', { class: 'series', points: pts.map(p => X(p.x) + ',' + Y(p.y)).join(' ') }),
    ...pts.map(p => svgEl('g', {}, svgEl('circle', { class: 'dot', cx: X(p.x), cy: Y(p.y), r: 3 }),
      svgEl('circle', { class: 'hit', cx: X(p.x), cy: Y(p.y), r: 12 }, svgEl('title', {}, p.label)))),
    svgEl('text', { x: CH.l, y: CH.h - 6, 'text-anchor': 'start' }, dayTick(x0)),
    svgEl('text', { x: CH.w - CH.r, y: CH.h - 6, 'text-anchor': 'end' }, dayTick(x1)));
}
function barChart(bars, fmtY) {
  const ticks = niceTicks(0, Math.max(...bars.map(b => b.y)) || 1);
  const top = ticks[ticks.length - 1];
  const bw = (CH.w - CH.l - CH.r) / bars.length;
  const Y = y => CH.h - CH.b - (y / top) * (CH.h - CH.t - CH.b);
  const tickLabel = b => b.short !== undefined ? b.short : b.x > 1e8 ? dayTick(b.x) : '';
  return svgEl('svg', { viewBox: `0 0 ${CH.w} ${CH.h}`, class: 'plot', role: 'img', 'aria-label': 'Bar chart' },
    ...ticks.map(v => svgEl('g', {}, svgEl('line', { class: 'grid', x1: CH.l, x2: CH.w - CH.r, y1: Y(v), y2: Y(v) }),
      svgEl('text', { x: CH.l - 6, y: Y(v) + 4, 'text-anchor': 'end' }, fmtY(v)))),
    ...bars.map((b, i) => svgEl('rect', { class: 'bar', x: CH.l + i * bw + 2, y: Y(b.y), width: Math.max(bw - 4, 2),
      height: Math.max(CH.h - CH.b - Y(b.y), 0), rx: 2 }, svgEl('title', {}, b.label))),
    svgEl('text', { x: CH.l, y: CH.h - 6, 'text-anchor': 'start' }, tickLabel(bars[0])),
    svgEl('text', { x: CH.w - CH.r, y: CH.h - 6, 'text-anchor': 'end' }, tickLabel(bars[bars.length - 1])));
}
function routeSvg(points) {
  const W = 640, H = 360, pad = 16;
  const lat0 = points.reduce((a, p) => a + p.latitude, 0) / points.length;
  const kx = Math.cos(lat0 * Math.PI / 180);
  const xs = points.map(p => p.longitude * kx), ys = points.map(p => -p.latitude);
  const minx = Math.min(...xs), miny = Math.min(...ys);
  const spanX = (Math.max(...xs) - minx) || 1e-6, spanY = (Math.max(...ys) - miny) || 1e-6;
  const scale = Math.min((W - 2 * pad) / spanX, (H - 2 * pad) / spanY);
  const ox = (W - spanX * scale) / 2, oy = (H - spanY * scale) / 2;
  const pt = i => [ox + (xs[i] - minx) * scale, oy + (ys[i] - miny) * scale];
  const last = points.length - 1;
  return svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'route', role: 'img', 'aria-label': 'Route map' },
    svgEl('polyline', { class: 'path', points: points.map((_, i) => pt(i).join(',')).join(' ') }),
    svgEl('circle', { class: 'start', cx: pt(0)[0], cy: pt(0)[1], r: 6 }),
    svgEl('circle', { class: 'end', cx: pt(last)[0], cy: pt(last)[1], r: 6 }));
}
function softwareRows() {
  const sw = S.software || {};
  if (!sw.status || ['', 'idle', 'none'].includes(sw.status)) return [];
  const pct = sw.install_perc || sw.download_perc;
  return [row('Software update', value(sw.version || '–'), sw.status + (pct ? ' · ' + pct + '%' : ''))];
}

const PAGES = {
  overview() {
    const st = S.state || {}, c = S.climate || {};
    const doors = [['df', 'driver'], ['pf', 'passenger'], ['dr', 'rear left'], ['pr', 'rear right'], ['ft', 'frunk'], ['rt', 'trunk']].filter(([k]) => st[k]).map(([, n]) => n);
    return [
      ...softwareRows(),
      row('Doors', value(st.locked === undefined ? '–' : st.locked ? 'Locked' : 'Unlocked'), doors.length ? 'Open: ' + doors.join(', ') : 'All closed'),
      row('Cabin', value(temp(c.inside_temp)), 'Outside ' + temp(c.outside_temp)),
      row('Sentry', value(st.sentry_mode ? 'On' : 'Off')),
      el('h2', { text: 'Tyres' }),
      row('Front', value(psi(st.tpms_pressure_fl) + '  ·  ' + psi(st.tpms_pressure_fr))),
      row('Rear', value(psi(st.tpms_pressure_rl) + '  ·  ' + psi(st.tpms_pressure_rr))),
      el('h2', { text: 'Vehicle' }),
      row('Odometer', value(st.odometer ? Math.round(st.odometer).toLocaleString() + ' mi' : '–')),
      row('Software', value(st.car_version ? st.car_version.split(' ')[0] : '–')),
    ];
  },
  climate() {
    const c = S.climate || {};
    const target = c.driver_temp_setting || 21;
    const step = tempUnitF() ? 5 / 9 : 0.5;
    const setTemp = v => { const n = Math.min(28, Math.max(15, v)); S.climate = { ...c, driver_temp_setting: n }; render(); send('temp', n, 'Temperature ' + temp(n)); };
    const seat = (id, label, level) => row(label, seg([[0, 'Off'], [1, '1'], [2, '2'], [3, '3']], level, v => send(id, v, label + ' heat ' + (v || 'off'))));
    return [
      onOff('climate', 'Climate', c.is_climate_on, 'Cabin ' + temp(c.inside_temp)),
      row('Temperature', stepper('Temperature', temp(target), () => setTemp(target - step), () => setTemp(target + step))),
      onOff('defrost', 'Defrost', c.defrost_mode ? true : undefined),
      onOff('wheel_heat', 'Heated wheel', c.steering_wheel_heater),
      el('h2', { text: 'Seat heat' }),
      seat('seat_fl', 'Driver', c.seat_heater_left), seat('seat_fr', 'Passenger', c.seat_heater_right),
      seat('seat_rl', 'Rear left', c.seat_heater_rear_left), seat('seat_rr', 'Rear right', c.seat_heater_rear_right),
      el('h2', { text: 'Modes' }),
      row('Keep climate on', seg([[0, 'Off'], [1, 'Keep'], [2, 'Dog'], [3, 'Camp']], { off: 0, on: 1, dog: 2, party: 3, camp: 3 }[c.climate_keeper_mode],
        (v, l) => send('keeper', v, 'Climate mode ' + l))),
      onOff('bioweapon', 'Bioweapon defence', undefined),
      onOff('overheat', 'Overheat protection', c.cabin_overheat_protection === undefined ? undefined : c.cabin_overheat_protection !== 'Off'),
      el('h2', { text: 'Preheat later' }),
      ...preheatForm(),
    ];
  },
  charge() {
    const ch = S.charge || {};
    const limit = el('input', { type: 'range', min: 50, max: 100, step: 1, value: ch.charge_limit_soc || 80, 'aria-label': 'Charge limit' });
    const shown = value((ch.charge_limit_soc || '–') + '%');
    limit.addEventListener('input', () => { shown.textContent = limit.value + '%'; });
    limit.addEventListener('change', () => send('charge_limit', Number(limit.value), 'Charge limit ' + limit.value + '%'));
    const amps = ch.charge_current_request || ch.charger_actual_current || 16;
    const max = ch.charge_current_request_max || 48;
    const setAmps = v => { const n = Math.min(max, Math.max(5, v)); S.charge = { ...ch, charge_current_request: n }; render(); send('charge_amps', n, 'Current ' + n + ' A'); };
    const detail = ch.charging_state === 'Charging' ? (ch.charger_power || 0) + ' kW, ' + Math.round((ch.minutes_to_full_charge || 0) / 6) / 10 + ' h left' : '';
    return [
      row('Status', value(ch.charging_state || '–'), detail),
      row('Charging', ctl(btn('Start', () => send('charge', true, 'Start charging')), btn('Stop', () => send('charge', false, 'Stop charging')))),
      row('Limit', ctl(limit, shown)),
      row('Current', stepper('Current', amps + ' A', () => setAmps(amps - 1), () => setAmps(amps + 1))),
      el('p', { class: 'note', text: 'The charge port is under Controls, because it moves.' }),
    ];
  },
  controls() {
    const left = Math.max(0, Math.ceil((armedUntil - Date.now()) / 1000));
    const gate = el('div', { class: 'gate' },
      el('div', {}, el('b', { text: left ? 'Unlocked for ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') : 'Moving controls are locked' }),
        el('p', { class: 'note', text: left ? 'Press and hold a button to run it.' : 'Check there is room around and above the car first.' })),
      left ? btn('Lock again', () => arm(false)) : btn('There is room', () => arm(true), 'main'));
    return [
      row('Doors', ctl(btn('Lock', () => send('lock', null, 'Lock')))),
      onOff('sentry', 'Sentry', S.state && S.state.sentry_mode),
      gate,
      row('Doors', ctl(holdButton('unlock', 'Unlock'))),
      row('Frunk', ctl(holdButton('frunk', 'Open frunk')), 'Opens only. Close it by hand.'),
      row('Trunk', ctl(holdButton('trunk', 'Move trunk')), 'Opens if closed, closes if open.'),
      row('Windows', ctl(holdButton('windows_vent', 'Vent'), holdButton('windows_close', 'Close'))),
      row('Charge port', ctl(holdButton('port_open', 'Open port'), holdButton('port_close', 'Close port'))),
      row('Drive without key', ctl(holdButton('remote_start', 'Remote start'))),
      el('h2', { text: 'Find and signal' }),
      row('Signal', ctl(btn('Flash lights', () => send('flash', null, 'Flash')), btn('Honk', () => send('honk', null, 'Honk')), btn('Boombox', () => send('boombox', null, 'Boombox')))),
      el('h2', { text: 'Media' }),
      row('Playback', ctl(btn('Previous', () => send('media_prev', null, 'Previous')), btn('Play / pause', () => send('media_toggle', null, 'Play / pause')), btn('Next', () => send('media_next', null, 'Next')))),
      row('Volume', ctl(btn('Down', () => send('volume_down', null, 'Volume down')), btn('Up', () => send('volume_up', null, 'Volume up')))),
      el('h2', { text: 'Send to navigation' }),
      shareForm(),
    ];
  },
  history() {
    if (!more || !tel) { loadMore(); return [el('p', { class: 'note', text: 'Loading' })]; }
    const T = tel, tt = T.totals || {};
    const n = (x, d = 0) => x === null || x === undefined ? '–' : Number(x).toLocaleString([], { maximumFractionDigits: d });
    const day = ts => new Date(ts * 1000).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
    const dur = sec => { const m = Math.round(sec / 60); return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; };
    const exp = (table, label) => el('a', { href: '/api/export/' + table + '.csv', text: label });
    const sessions = T.charge_sessions || [], trips = T.trips || [], events = T.events || [];
    const weekOf = ts => { const d = new Date(ts * 1000); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime() / 1000; };
    const byWeek = (items, pick) => {
      const m = new Map();
      for (const it of items) { const w = weekOf(it.ts); m.set(w, (m.get(w) || 0) + pick(it)); }
      return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([w, v]) => ({ x: w, y: v, label: 'Week of ' + day(w) + ': ' + n(v, 1) }));
    };
    const tripItems = trips.filter(tr => tr.miles !== null && tr.miles !== undefined).map(tr => ({ ts: tr.start_ts, miles: tr.miles }));
    const sessItems = sessions.filter(c => c.energy_added_kwh).map(c => ({ ts: c.start_ts, kwh: c.energy_added_kwh }));
    const weekMiles = byWeek(tripItems, it => it.miles);
    const weekKwh = byWeek(sessItems, it => it.kwh);
    const battery = (T.series || []).map(p => ({ x: p.ts, y: p.battery_level, label: new Date(p.ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) + ': ' + p.battery_level + '%' }));
    const eff = trips.filter(tr => tr.kwh_per_100mi).map(tr => ({ x: tr.start_ts, y: tr.kwh_per_100mi, label: day(tr.start_ts) + ': ' + n(tr.kwh_per_100mi, 1) + ' kWh/100 mi' }));
    const months = new Map();
    for (const b of more.charging || []) {
      if (!b.date || !b.cost) continue;
      const d = new Date(b.date); const k = d.getFullYear() * 100 + d.getMonth();
      const cur = months.get(k) || { label: d.toLocaleDateString([], { month: 'short', year: '2-digit' }), cost: 0, kwh: 0 };
      cur.cost += b.cost; cur.kwh += b.kwh || 0; months.set(k, cur);
    }
    const monthRows = [...months.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => m);
    const ch = (title, node, rows, head) => el('figure', { class: 'chart' }, el('figcaption', { text: title }), node,
      el('details', {}, el('summary', { text: 'Table' }), table(head, rows)));
    const charts = [
      battery.length > 1 ? ch('Battery, last 14 days', lineChart(battery, v => v + '%', 'Battery level'), battery.map(p => [p.label, p.y + '%']), ['When', 'Battery']) : null,
      weekMiles.length ? ch('Miles driven per week', barChart(weekMiles, v => n(v) + ' mi'), weekMiles.map(p => [day(p.x), n(p.y, 1) + ' mi']), ['Week', 'Miles']) : null,
      eff.length > 1 ? ch('Efficiency, kWh per 100 mi', lineChart(eff, v => n(v, 0), 'Efficiency'), eff.map(p => [p.label, '']), ['Trip', '']) : null,
      weekKwh.length ? ch('Charged per week, kWh', barChart(weekKwh, v => n(v) + ' kWh'), weekKwh.map(p => [day(p.x), n(p.y, 1) + ' kWh']), ['Week', 'kWh']) : null,
      monthRows.length ? ch('Tesla charging bills per month', barChart(monthRows.map((m, i) => ({ x: i, y: m.cost, short: m.label, label: m.label + ': ' + n(m.cost, 2) })), v => n(v, 0)), monthRows.map(m => [m.label, n(m.kwh, 1) + ' kWh, ' + n(m.cost, 2)]), ['Month', 'Energy, cost']) : null,
    ].filter(Boolean);
    const placeRows = (T.places || []).map((p, i) => row('Place ' + (i + 1),
      value(p.sessions + ' sessions  ·  ' + n(p.kwh, 1) + ' kWh'),
      'Last ' + day(p.last_ts) + '  ·  ' + p.lat.toFixed(3) + ', ' + p.lon.toFixed(3)));
    const tripRow = tr => {
      const box = el('div', { class: 'routebox' });
      const bits = [tr.miles !== null ? n(tr.miles, 1) + ' mi' : '', tr.kwh_per_100mi ? n(tr.kwh_per_100mi, 1) + ' kWh/100 mi' : '',
        tr.start_soc !== null && tr.end_soc !== null ? tr.start_soc + '→' + tr.end_soc + '%' : ''].filter(Boolean).join('  ·  ');
      return el('div', {}, row(when(tr.start_ts), value(bits.split('  ·  ')[0] || ''), bits.split('  ·  ').slice(1).join('  ·  ') || undefined),
        el('p', { class: 'note' }, el('button', { class: 'link', type: 'button', text: 'Show route', onclick: async () => {
          const r = await api('/api/trip/' + tr.id);
          box.replaceChildren(r.ok && r.j.points && r.j.points.length > 1 ? routeSvg(r.j.points) : el('p', { class: 'note', text: 'No route recorded for this trip.' }));
        } })), box);
    };
    const kindLabel = { sentry_on: 'Sentry on', sentry_off: 'Sentry off', sentry_wake: 'Woke while Sentry was on', update_status: 'Software update', update_version: 'Software version', car_version: 'Software changed' };
    const sentry = (T.sentry_periods || []).map(pr => row(when(pr.start_ts),
      value(pr.end_ts ? dur(pr.end_ts - pr.start_ts) : 'on now')));
    const sentryEvents = events.filter(e => e.kind.startsWith('sentry')).slice(0, 30).map(e => row(when(e.ts), value(kindLabel[e.kind] || e.kind), e.detail || undefined));
    const sw = T.software;
    const swRows = [];
    if (sw) swRows.push(row('Current', value((sw.sw_status || '–') + (sw.sw_install_perc ? ' ' + sw.sw_install_perc + '%' : '')), (sw.sw_version ? 'Version ' + sw.sw_version + '  ·  ' : '') + (sw.car_version || '')));
    const swEvents = events.filter(e => e.kind === 'update_status' || e.kind === 'update_version' || e.kind === 'car_version').slice(0, 30).map(e => row(when(e.ts), value(kindLabel[e.kind]), e.detail || undefined));
    return [
      el('h2', { text: 'Summary' }),
      row('Recording since', value(T.since ? day(T.since) : 'Not yet')),
      row('Charge sessions', value(n(tt.charge_sessions) + '  ·  ' + n(tt.charged_kwh, 1) + ' kWh')),
      row('Trips', value(n(tt.trips) + '  ·  ' + n(tt.miles_driven, 1) + ' mi')),
      row('Pack size (estimate)', value(tt.pack_kwh_estimate ? n(tt.pack_kwh_estimate, 1) + ' kWh' : 'Needs a charge of 15% or more')),
      row('Billed by Tesla', value(n(tt.billed_kwh, 1) + ' kWh  ·  ' + n(tt.billed_cost, 2))),
      el('p', { class: 'note' }, 'Download: ', exp('samples', 'samples'), ' · ', exp('charge_sessions', 'charge sessions'), ' · ', exp('trips', 'trips'), ' · ', exp('events', 'events'), ' · ', exp('bills', 'bills')),
      el('h2', { text: 'Charts' }),
      ...(charts.length ? charts : [el('p', { class: 'note', text: 'Charts appear once there is some data.' })]),
      el('h2', { text: 'Trips' }),
      ...(trips.length ? trips.slice(0, 15).map(tripRow) : [el('p', { class: 'note', text: 'None yet.' })]),
      el('h2', { text: 'Charge sessions' }),
      ...(sessions.length ? sessions.slice(0, 15).map(c => row(when(c.start_ts), value([
        c.start_soc !== null && c.end_soc !== null ? c.start_soc + '→' + c.end_soc + '%' : '',
        c.energy_added_kwh ? n(c.energy_added_kwh, 1) + ' kWh' : '',
        c.miles_added_rated ? n(c.miles_added_rated) + ' mi' : '',
        c.fast ? 'fast' : '', c.closed ? '' : 'charging now'].filter(Boolean).join('  ·  ')))) : [el('p', { class: 'note', text: 'None yet.' })]),
      el('h2', { text: 'Places you charge' }),
      ...(placeRows.length ? placeRows : [el('p', { class: 'note', text: 'None yet.' })]),
      el('h2', { text: 'Sentry' }),
      ...(sentry.length ? sentry : [el('p', { class: 'note', text: 'No Sentry periods logged yet.' })]),
      ...(sentryEvents.length ? sentryEvents : []),
      el('p', { class: 'note', text: 'The Fleet API shows whether Sentry is on, not the clips or alerts it records. Those would need Tesla telemetry streaming.' }),
      el('h2', { text: 'Software' }),
      ...swRows,
      ...(swEvents.length ? swEvents : [el('p', { class: 'note', text: 'No updates logged yet.' })]),
      el('h2', { text: 'Paid charging' }),
      ...(more.charging.length ? more.charging.map(c => row(new Date(c.date).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }),
        value([c.kwh ? Math.round(c.kwh) + ' kWh' : '', c.cost !== null ? c.cost.toFixed(2) + ' ' + c.currency : ''].filter(Boolean).join('  ·  ')))) : [el('p', { class: 'note', text: more.charging_error || 'None recorded.' })]),
    ];
  },
};

let shareText = '';
function shareForm() {
  const i = el('input', { type: 'text', class: 'grow', placeholder: 'Address or place', 'aria-label': 'Destination', value: shareText });
  i.addEventListener('input', () => { shareText = i.value; });
  return el('form', { class: 'form', onsubmit: e => { e.preventDefault(); if (i.value.trim()) send('share', i.value.trim(), 'Send destination'); } }, i, el('button', { text: 'Send' }));
}

let draft = null;
function preheatForm() {
  if (!draft) {
    const d = new Date(); d.setDate(d.getDate() + 1);
    const p = n => String(n).padStart(2, '0');
    draft = { when: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T05:00`, temp: 21, off: 30 };
  }
  const at = el('input', { type: 'datetime-local', value: draft.when, 'aria-label': 'Start at' });
  const t = el('select', { 'aria-label': 'Temperature' }, ...Array.from({ length: 11 }, (_, i) => el('option', { value: 16 + i, text: temp(16 + i), selected: 16 + i === draft.temp })));
  const off = el('select', { 'aria-label': 'Turn off after' }, ...[[15, 'Off after 15 min'], [30, 'Off after 30 min'], [60, 'Off after 60 min'], [0, 'Leave on']].map(([v, l]) => el('option', { value: v, text: l, selected: v === draft.off })));
  at.addEventListener('change', () => { draft.when = at.value; });
  t.addEventListener('change', () => { draft.temp = Number(t.value); });
  off.addEventListener('change', () => { draft.off = Number(off.value); });
  const submit = async e => {
    e.preventDefault();
    const run_at = new Date(at.value).getTime() / 1000;
    const r = await api('/api/schedules', { run_at, temp: Number(t.value), off_after: Number(off.value) });
    toast(r.ok ? 'Preheat set for ' + when(run_at) : 'Not scheduled: ' + (r.j.error || r.status), 6000);
    loadJobs();
  };
  const list = [...jobs].sort((a, b) => b.run_at - a.run_at).slice(0, 5).map(j => {
    const last = j.log.length ? j.log[j.log.length - 1][1] : '';
    const open = j.status === 'pending' || j.status === 'on';
    return row(when(j.run_at), open ? btn('Cancel', async () => { await api('/api/schedules/cancel', { id: j.id }); loadJobs(); }) : value(j.status), open && j.status === 'on' ? 'Running. ' + last : last);
  });
  return [el('form', { class: 'form', onsubmit: submit }, at, t, off, el('button', { class: 'main', text: 'Schedule' })), ...list];
}

function render() {
  if (!S) return;
  const focused = document.activeElement;
  if (focused && $('#body').contains(focused) && ['INPUT', 'SELECT'].includes(focused.tagName)) return;
  $('#body').replaceChildren(...PAGES[tab]().filter(Boolean));
}
function header() {
  const ch = S.charge || {};
  $('#name').textContent = S.name || 'Model X';
  const state = S.online_state === 'online' ? 'Awake' : 'Asleep';
  const t = new Date((S.data_at || S.fetched_at) * 1000).toLocaleString([], { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' });
  $('#status').textContent = S.error ? S.error : state + ' · as of ' + t;
  $('#miles').textContent = ch.battery_range ? Math.round(ch.battery_range) : '–';
  $('#batt').textContent = ch.battery_level ?? '–';
  $('#meter').style.width = (ch.battery_level || 0) + '%';
  const limit = ch.charge_limit_soc ? ' · limit ' + ch.charge_limit_soc + '%' : '';
  $('#chargeline').textContent = ch.charging_state === 'Charging'
    ? 'Charging' + (ch.charger_power ? ' · ' + ch.charger_power + ' kW' : '') + (ch.minutes_to_full_charge != null ? ' · ' + hmin(ch.minutes_to_full_charge) + ' to full' : '') + limit
    : (ch.charging_state || 'Not charging') + limit;
}
async function load() {
  try {
    const r = await api('/api/summary');
    if (!r.ok) return toast(r.j.error || 'Could not read the car', 6000);
    S = r.j; header(); render();
  } catch (e) { toast('No connection'); }
}
async function loadJobs() {
  const r = await api('/api/schedules');
  if (r.ok) { jobs = r.j; if (tab === 'climate') render(); }
}
let loadingMore = false;
async function loadMore() {
  if (loadingMore) return;
  loadingMore = true;
  const [r, tr, sr] = await Promise.all([api('/api/history'), api('/api/telemetry'), api('/api/series')]);
  more = r.ok ? r.j : { charging: [], charging_error: 'Could not load.' };
  tel = tr.ok ? { ...tr.j, series: sr.ok ? sr.j : [] } : null;
  loadingMore = false;
  if (tab === 'history') render();
}

$('#tabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  tab = b.dataset.tab; anim = null; goal = VIEW[tab];
  for (const x of $('#tabs').children) x.setAttribute('aria-selected', String(x === b));
  if (document.activeElement) document.activeElement.blur();
  history.replaceState(null, '', '#' + tab);
  render();
  if (tab === 'climate') loadJobs();
});
$('#refresh').addEventListener('click', () => { toast('Refreshing', 1500); load(); });
$('#wake').addEventListener('click', wake);

(async () => {
  const m = await api('/api/meta');
  version = m.j.frames || 0;
  armedUntil = Date.now() + (m.j.armed || 0) * 1000;
  show(turn(az));
  setInterval(tick, 30);
  setInterval(() => { if (tab === 'controls' && armedUntil) { render(); if (Date.now() >= armedUntil) armedUntil = 0; } }, 1000);
  setInterval(() => { if (tab === 'climate' && !document.hidden) loadJobs(); }, 20000);
  const start = $('#tabs [data-tab="' + location.hash.slice(1) + '"]');
  if (start) start.click();
  preload(['xray', ...Array.from({ length: STEPS }, (_, i) => turn(i))]);
  load();
})();
