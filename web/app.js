'use strict';
const $ = s => document.querySelector(s);
const STEPS = 72, SEQ = { wings: 24, frunk: 16, trunk: 16 };
const VIEW = { overview: 8, climate: null, charge: 24, controls: 10, history: 4 };
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const version = $('#view').dataset.frames;
let S = null, stale = false, loadedAt = 0, tab = 'overview', armedUntil = 0, holding = false, sliding = false;
let more = null, tel = null, moreAt = 0, moreFailed = false, jobs = [];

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
  try {
    const r = await fetch(path, opt);
    if (r.status === 401) { location.reload(); return { ok: false, status: 401, j: { error: 'signed out' } }; }
    return { ok: r.ok, status: r.status, j: await r.json() };
  } catch (e) {
    return { ok: false, status: 0, j: { error: body === undefined ? 'No connection' : 'No reply. Check the car before trying again.' } };
  }
}

const src = key => '/frames/' + key + '.webp?v=' + version;
const turn = i => 'turn' + String(((i % STEPS) + STEPS) % STEPS).padStart(2, '0');
let az = 8, goal = 8, anim = null, drag = null, wanted = turn(8), painted = turn(8), active = 0;
const ready = new Map([[turn(8), null]]), asked = new Set(ready.keys()), queue = [];
function pump() {
  while (active < 6 && queue.length) {
    const k = queue.shift(), im = new Image();
    active++;
    im.onload = () => { active--; ready.set(k, im); show(wanted); pump(); };
    im.onerror = () => { active--; asked.delete(k); pump(); };
    im.src = src(k);
  }
}
function preload(keys, first) {
  const fresh = keys.filter(k => !asked.has(k));
  for (const k of fresh) asked.add(k);
  queue[first ? 'unshift' : 'push'](...fresh);
  pump();
}
function nearest(key) {
  if (ready.has(key)) return key;
  const [, name, num] = key.match(/^([a-z]+)([0-9]*)$/);
  if (name !== 'turn') {
    for (let i = Number(num) - 1; i > 0; i--) if (ready.has(name + i)) return name + i;
    return painted;
  }
  for (let d = 1; d <= STEPS / 2; d++) for (const k of [turn(Number(num) - d), turn(Number(num) + d)]) if (ready.has(k)) return k;
  return painted;
}
function show(key) {
  wanted = key;
  const k = nearest(key);
  if (k !== painted) { painted = k; $('#car').src = src(k); }
}
const sideFrame = () => '/frames/side.webp?v=' + version;
document.addEventListener('error', e => {
  if (e.target.id === 'car' && !e.target.src.includes('side.webp')) e.target.src = sideFrame();
}, true);
{
  const car = document.getElementById('car');
  if (car && car.complete && !car.naturalWidth && !car.src.includes('side.webp')) car.src = sideFrame();
}
const everyTurn = () => [8, 4, 2, 1].flatMap(n => Array.from({ length: STEPS / n }, (_, i) => turn(i * n)));
function openState() {
  const st = (S && S.state) || {};
  if (st.rt) return 'trunk';
  if (st.ft) return 'frunk';
  if (st.pr || st.dr) return 'wings';
  return null;
}
const ANGLE = { wings: 8, frunk: 8, trunk: 26 };
/* Draws one step and returns whether another is needed. */
function step() {
  if (tab === 'climate') { show('xray'); return false; }
  const want = drag ? null : openState(), open = want && tab === 'overview';
  const target = open ? ANGLE[want] : goal;
  if (calm.matches) {
    anim = null;
    if (!drag && target !== null) az = target;
    show(open ? want + SEQ[want] : turn(az));
    return false;
  }
  if (anim && anim.name !== want) {
    anim.level -= 1;
    if (anim.level > 0) { show(anim.name + anim.level); return true; }
    anim = null;
  }
  if (!drag && target !== null) {
    const d = ((target - az) % STEPS + STEPS * 1.5) % STEPS - STEPS / 2;
    if (d) { az = (az + Math.sign(d) * Math.min(3, Math.ceil(Math.abs(d) * 0.16)) + STEPS) % STEPS; show(turn(az)); return true; }
  }
  if (open) {
    anim = anim || { name: want, level: 0 };
    anim.level = Math.min(SEQ[want], anim.level + 1);
    show(anim.name + anim.level);
    return anim.level < SEQ[want];
  }
  show(turn(az));
  return false;
}
let running = false, lastStep = 0;
function frame(now) {
  if (now - lastStep >= 30) { lastStep = now; running = step(); fetchWanted(); }
  if (running) requestAnimationFrame(frame);
}
function fetchWanted() {
  if (!ready.has(wanted)) preload([wanted], true);
  const want = openState();
  if (want && tab === 'overview') preload(Array.from({ length: SEQ[want] }, (_, i) => want + (i + 1)));
  const deg = (goal === null ? az : goal) * 360 / STEPS;
  if (tab !== 'climate') { view.setAttribute('aria-valuenow', deg); view.setAttribute('aria-valuetext', deg + ' degrees'); }
}
function kick() { if (!running) { running = true; requestAnimationFrame(frame); } }
const view = $('#view');
view.addEventListener('pointerdown', e => {
  if (tab === 'climate' || e.button || !e.isPrimary) return;
  drag = { x: e.clientX, az }; goal = null; view.setPointerCapture(e.pointerId); preload(everyTurn());
});
view.addEventListener('pointermove', e => { if (drag && e.isPrimary) { az = (((drag.az - Math.round((e.clientX - drag.x) / 5)) % STEPS) + STEPS) % STEPS; kick(); } });
for (const n of ['pointerup', 'pointercancel']) view.addEventListener(n, e => { if (e.isPrimary) { drag = null; kick(); } });
view.addEventListener('keydown', e => {
  const by = { ArrowLeft: -2, ArrowDown: -2, ArrowRight: 2, ArrowUp: 2, PageDown: -9, PageUp: 9 }[e.key];
  if (tab === 'climate' || (!by && e.key !== 'Home')) return;
  e.preventDefault(); preload(everyTurn());
  goal = by ? ((goal === null ? az : goal) + by + STEPS) % STEPS : 0;
  kick();
});

const tempUnitF = () => S && S.units && S.units.gui_temperature_units === 'F';
const temp = c => c === undefined || c === null ? '–' : tempUnitF() ? Math.round(c * 9 / 5 + 32) + ' °F' : (Math.round(c * 2) / 2) + ' °C';
const when = s => new Date(s * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const known = v => v !== undefined && v !== null;
const psi = bar => bar ? (bar * 14.5038).toFixed(0) + ' psi' : '–';

let waking = null;
function wake() {
  waking = waking || wakeOnce().finally(() => { waking = null; $('#wake').disabled = false; });
  $('#wake').disabled = true;
  return waking;
}
async function wakeOnce() {
  toast('Waking the car…', 90000);
  const r = await api('/api/wake', {});
  if (!r.ok && r.status !== 429) { toast('Could not wake the car. ' + (r.j.error || r.status), 8000); return false; }
  for (let i = 0; i < 12; i++) {
    await new Promise(res => setTimeout(res, 5000));
    const o = await api('/api/online');
    if (o.j.online) { toast('Car is awake'); load(); return true; }
  }
  toast('The car did not wake. Try again in a minute.', 8000);
  return false;
}
async function send(id, value, label, guarded) {
  toast(label + '…', 90000);
  let r = await api('/api/command', { id, value });
  if (r.status === 409 && r.j.asleep) {
    if (!await wake()) return load();
    if (guarded) return toast('Car is awake. Check again, then press and hold.', 6000);
    toast(label + '…', 90000);
    r = await api('/api/command', { id, value });
  }
  toast(r.ok ? label + ': done' : label + ' failed. ' + (r.j.error || r.status), r.ok ? 2500 : 8000);
  if (r.status === 403) { armedUntil = 0; render(); }
  setTimeout(load, r.ok ? 2500 : 0);
}
/* Steppers and sliders settle before one command goes out. */
const pending = {};
function sendSoon(id, value, label) {
  clearTimeout(pending[id]);
  pending[id] = setTimeout(() => { delete pending[id]; send(id, value, label); }, 700);
}

const row = (label, right, sub) => el('div', { class: 'row' },
  el('div', { class: 'label', text: label }, sub && el('small', { text: sub })), right);
/* Rows whose controls are too wide to share a narrow line with the label. */
const wideRow = (...args) => { const r = row(...args); r.classList.add('stack'); return r; };
const value = text => el('div', { class: 'value', text });
const note = text => el('p', { class: 'note', text });
const failed = (text, retry) => el('div', { class: 'empty' }, note(text), btn('Try again', retry));
const unread = part => Object.keys(part || {}).length ? null : note('No reading yet. Press Wake to read the car.');
const btn = (text, fn, cls, key) => el('button', { type: 'button', class: cls, text, onclick: fn, 'data-key': key });
const ctl = (...kids) => el('div', { class: 'ctl' }, ...kids);
function seg(label, options, current, fn) {
  return el('div', { class: 'seg', role: 'group', 'aria-label': label }, ...options.map(([v, text]) =>
    el('button', { type: 'button', text, 'aria-pressed': String(v === current), onclick: () => fn(v, text) })));
}
const onOff = (id, label, current, sub) => row(label,
  seg(label, [[false, 'Off'], [true, 'On']], known(current) ? !!current : undefined, v => send(id, v, label + (v ? ' on' : ' off'))), sub);
function stepper(label, shown, down, up) {
  return el('div', { class: 'ctl stepper', role: 'group', 'aria-label': label }, el('button', { type: 'button', text: '−', 'aria-label': label + ' down', onclick: down }),
    el('b', { class: 'set', text: shown }), el('button', { type: 'button', text: '+', 'aria-label': label + ' up', onclick: up }));
}

function holdButton(id, text) {
  const armed = () => Date.now() < armedUntil;
  const b = el('button', { type: 'button', class: 'hold', text, disabled: !armed(), 'aria-describedby': 'gatenote' });
  let timer = null;
  const stop = () => {
    if (timer === null) return;
    clearTimeout(timer); timer = null; holding = false; b.classList.remove('holding');
    for (const n of ENDS) removeEventListener(n, stop);
    setTimeout(render, 0);
  };
  const ENDS = ['pointerup', 'pointercancel', 'blur'];
  b.addEventListener('pointerdown', e => {
    if (b.disabled || e.button || !e.isPrimary || holding) return;
    if (b.hasPointerCapture(e.pointerId)) b.releasePointerCapture(e.pointerId);
    holding = true; b.classList.add('holding');
    for (const n of ENDS) addEventListener(n, stop);
    timer = setTimeout(() => { stop(); if (b.isConnected && armed()) send(id, null, text, true); }, 900);
  });
  b.addEventListener('pointerleave', stop);
  b.addEventListener('keydown', e => { if (e.repeat) e.preventDefault(); });
  /* Keyboards and screen readers click without a pointer (detail 0), so they confirm instead of holding. */
  b.addEventListener('click', e => { if (e.detail === 0 && armed() && confirm(text + '?') && armed()) send(id, null, text, true); });
  b.addEventListener('contextmenu', e => e.preventDefault());
  return b;
}
async function arm(on) {
  const r = await api('/api/arm', { on });
  if (r.ok) armedUntil = Date.now() + r.j.seconds * 1000;
  else toast((on ? 'Not unlocked. ' : 'Could not lock. ') + (r.j.error || r.status), 6000);
  render();
}
const gateText = () => {
  const left = Math.max(0, Math.ceil((armedUntil - Date.now()) / 1000));
  return left ? 'Unlocked for ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') : 'Moving controls are locked';
};
function gateTick() {
  if (!armedUntil) return;
  const t = $('#gate');
  if (t) t.textContent = gateText();
  if (Date.now() < armedUntil) return;
  armedUntil = 0;
  for (const b of document.querySelectorAll('button.hold')) b.disabled = true;
  render();
}

const hmin = m => m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min';
const CHARGE = { Disconnected: 'Not plugged in', Stopped: 'Plugged in, not charging', Complete: 'Charge complete', NoPower: 'Plugged in, no power', Starting: 'Starting to charge' };
const chargeText = s => CHARGE[s] || s || '–';
const CH = { w: 640, h: 200, l: 40, r: 0, t: 8, b: 26 };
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
  for (let v = Math.floor(lo / step) * step; v < hi + step; v += step) out.push(+v.toFixed(6));
  return out;
}
function table(title, head, rows) {
  return el('div', { class: 'scroll', tabindex: 0, role: 'region', 'aria-label': title }, el('table', { class: 'tbl' },
    el('thead', {}, el('tr', {}, ...head.map(h => el('th', { scope: 'col', text: h })))),
    el('tbody', {}, ...rows.map(r => el('tr', {}, ...r.map(c => el('td', { text: String(c) })))))));
}
const axis = (ticks, Y, fmtY) => ticks.map(v => svgEl('g', {}, svgEl('line', { class: 'grid', x1: CH.l, x2: CH.w - CH.r, y1: Y(v), y2: Y(v) }),
  svgEl('text', { x: CH.l - 8, y: Y(v) + 4, 'text-anchor': 'end' }, fmtY(v))));
const xText = (x, anchor, text) => svgEl('text', { x, y: CH.h - 6, 'text-anchor': anchor }, text);
const plot = (...kids) => svgEl('svg', { viewBox: `0 0 ${CH.w} ${CH.h}`, class: 'plot', role: 'img' }, ...kids);
/* One listener per chart: the point nearest the pointer is read out in the caption. */
function track(svg, xs, pick) {
  const w = CH.w;
  const move = e => {
    const r = svg.getBoundingClientRect(), x = (e.clientX - r.left) * w / r.width;
    let best = 0;
    for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
    pick(best);
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', () => pick(-1));
}
function lineChart(pts, fmtY, read) {
  const ys = pts.map(p => p.y), x0 = pts[0].x, x1 = pts[pts.length - 1].x;
  const ticks = niceTicks(Math.min(...ys), Math.max(...ys));
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const X = x => CH.l + (x1 === x0 ? 0 : (x - x0) / (x1 - x0)) * (CH.w - CH.l - CH.r);
  const Y = y => CH.h - CH.b - ((y - y0) / (y1 - y0 || 1)) * (CH.h - CH.t - CH.b);
  const mark = svgEl('circle', { class: 'dot', r: 4, visibility: 'hidden' });
  const svg = plot(...axis(ticks, Y, fmtY),
    svgEl('polyline', { class: 'series', points: pts.map(p => X(p.x).toFixed(1) + ',' + Y(p.y).toFixed(1)).join(' ') }), mark,
    xText(CH.l, 'start', dayTick(x0)), xText(CH.w - CH.r, 'end', dayTick(x1)));
  track(svg, pts.map(p => X(p.x)), i => {
    mark.setAttribute('visibility', i < 0 ? 'hidden' : 'visible');
    if (i >= 0) { mark.setAttribute('cx', X(pts[i].x)); mark.setAttribute('cy', Y(pts[i].y)); }
    read(i);
  });
  return svg;
}
function barChart(bars, fmtY, read) {
  const ticks = niceTicks(0, Math.max(...bars.map(b => b.y)) || 1);
  const top = ticks[ticks.length - 1];
  const slot = (CH.w - CH.l - CH.r) / bars.length, bw = Math.min(40, Math.max(slot - 4, 2));
  const mid = i => CH.l + (i + .5) * slot;
  const Y = y => CH.h - CH.b - (y / top) * (CH.h - CH.t - CH.b);
  const every = Math.ceil(60 / slot);
  const rects = bars.map((b, i) => svgEl('rect', { class: 'bar', x: mid(i) - bw / 2, y: Y(b.y), width: bw, height: CH.h - CH.b - Y(b.y) }));
  const svg = plot(...axis(ticks, Y, fmtY), ...rects,
    ...bars.map((b, i) => (bars.length - 1 - i) % every ? null : xText(Math.min(mid(i), CH.w - 26), 'middle', b.short)));
  track(svg, bars.map((_, i) => mid(i)), i => {
    rects.forEach((r, j) => r.classList.toggle('dim', i >= 0 && i !== j));
    read(i);
  });
  return svg;
}
function figure(title, kind, pts, fmtY, head, cells) {
  const last = pts[pts.length - 1], out = el('span', { class: 'read' });
  const read = i => { out.textContent = (pts[i] || last).label; };
  read(-1);
  const svg = kind(pts, fmtY, read), ys = pts.map(p => p.y);
  svg.setAttribute('aria-label', title + '. Lowest ' + fmtY(Math.min(...ys)) + ', highest ' + fmtY(Math.max(...ys)) + ', latest ' + last.label + '.');
  const d = el('details', {}, el('summary', { text: 'Table' }));
  d.addEventListener('toggle', () => { if (d.open && d.children.length === 1) d.append(table(title, head, pts.map(cells).reverse())); });
  return el('figure', { class: 'chart' }, el('figcaption', {}, el('span', { text: title }), out), svg, d);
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
  return svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'route', role: 'img', 'aria-label': 'Route, drawn from ' + points.length + ' recorded points' },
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
      unread(S.state),
      ...softwareRows(),
      row('Doors', value(st.locked === undefined ? '–' : st.locked ? 'Locked' : 'Unlocked'), doors.length ? 'Open: ' + doors.join(', ') : known(st.df) ? 'All closed' : undefined),
      row('Cabin', value(temp(c.inside_temp)), 'Outside ' + temp(c.outside_temp)),
      row('Sentry', value(known(st.sentry_mode) ? st.sentry_mode ? 'On' : 'Off' : '–')),
      el('h2', { text: 'Tyres' }),
      row('Front left', value(psi(st.tpms_pressure_fl))),
      row('Front right', value(psi(st.tpms_pressure_fr))),
      row('Rear left', value(psi(st.tpms_pressure_rl))),
      row('Rear right', value(psi(st.tpms_pressure_rr))),
      el('h2', { text: 'Vehicle' }),
      row('Odometer', value(st.odometer ? Math.round(st.odometer).toLocaleString() + ' mi' : '–')),
      row('Software', value(st.car_version ? st.car_version.split(' ')[0] : '–')),
    ];
  },
  climate() {
    const c = S.climate || {};
    const target = c.driver_temp_setting || 21;
    /* The car takes half degrees C, so step in the shown unit and round to the nearest half. */
    const moved = by => tempUnitF() ? (Math.round(target * 9 / 5 + 32) + by - 32) * 5 / 9 : target + by / 2;
    const setTemp = by => { const n = Math.min(28, Math.max(15, Math.round(moved(by) * 2) / 2)); S.climate = { ...c, driver_temp_setting: n }; render(); sendSoon('temp', n, 'Temperature ' + temp(n)); };
    const seat = (id, label, level) => row(label, seg(label + ' seat heat', [[0, 'Off'], [1, '1'], [2, '2'], [3, '3']], level, v => send(id, v, label + ' heat ' + (v || 'off'))));
    return [
      unread(S.climate),
      onOff('climate', 'Climate', c.is_climate_on, 'Cabin ' + temp(c.inside_temp)),
      row('Temperature', stepper('Temperature', temp(c.driver_temp_setting), () => setTemp(-1), () => setTemp(1))),
      onOff('defrost', 'Defrost', c.defrost_mode),
      onOff('wheel_heat', 'Heated wheel', c.steering_wheel_heater),
      el('h2', { text: 'Seat heat' }),
      seat('seat_fl', 'Driver', c.seat_heater_left), seat('seat_fr', 'Passenger', c.seat_heater_right),
      seat('seat_rl', 'Rear left', c.seat_heater_rear_left), seat('seat_rr', 'Rear right', c.seat_heater_rear_right),
      el('h2', { text: 'Modes' }),
      wideRow('Keep climate on', seg('Keep climate on', [[0, 'Off'], [1, 'Keep'], [2, 'Dog'], [3, 'Camp']], { off: 0, on: 1, dog: 2, party: 3, camp: 3 }[c.climate_keeper_mode],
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
    const shown = el('b', { class: 'set end', text: ch.charge_limit_soc ? ch.charge_limit_soc + '%' : '–' });
    limit.addEventListener('input', () => { shown.textContent = limit.value + '%'; S.charge = { ...S.charge, charge_limit_soc: Number(limit.value) }; });
    limit.addEventListener('pointerdown', () => { sliding = true; });
    limit.addEventListener('change', () => sendSoon('charge_limit', Number(limit.value), 'Charge limit ' + limit.value + '%'));
    const amps = ch.charge_current_request || ch.charger_actual_current || 16;
    const max = ch.charge_current_request_max || 48;
    const setAmps = v => { const n = Math.min(max, Math.max(5, v)); S.charge = { ...S.charge, charge_current_request: n }; render(); sendSoon('charge_amps', n, 'Current ' + n + ' A'); };
    const detail = ch.charging_state === 'Charging' ? [known(ch.charger_power) && ch.charger_power + ' kW', ch.minutes_to_full_charge && hmin(ch.minutes_to_full_charge) + ' left'].filter(Boolean).join(' · ') : '';
    return [
      unread(S.charge),
      row('Status', value(chargeText(ch.charging_state)), detail),
      row('Charging', ctl(btn('Start', () => send('charge', true, 'Start charging')), btn('Stop', () => send('charge', false, 'Stop charging')))),
      row('Limit', ctl(limit, shown)),
      row('Current', stepper('Current', known(ch.charge_current_request || ch.charger_actual_current) ? amps + ' A' : '–', () => setAmps(amps - 1), () => setAmps(amps + 1))),
      note('The charge port is under Controls, because it moves.'),
    ];
  },
  controls() {
    const left = Date.now() < armedUntil;
    const gate = el('div', { class: left ? 'gate armed' : 'gate' },
      el('div', {}, el('b', { id: 'gate', text: gateText() }),
        el('p', { class: 'note', id: 'gatenote', text: left ? 'Press and hold a button to run it.' : 'Check there is room around and above the car first.' })),
      left ? btn('Lock again', () => arm(false), null, 'gate') : btn('There is room', () => arm(true), 'main', 'gate'));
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
      wideRow('Signal', ctl(btn('Flash lights', () => send('flash', null, 'Flash')), btn('Honk', () => send('honk', null, 'Honk')), btn('Boombox', () => send('boombox', null, 'Boombox')))),
      el('h2', { text: 'Media' }),
      wideRow('Playback', ctl(btn('Previous', () => send('media_prev', null, 'Previous')), btn('Play / pause', () => send('media_toggle', null, 'Play / pause')), btn('Next', () => send('media_next', null, 'Next')))),
      row('Volume', ctl(btn('Down', () => send('volume_down', null, 'Volume down')), btn('Up', () => send('volume_up', null, 'Volume up')))),
      el('h2', { text: 'Send to navigation' }),
      shareForm(),
    ];
  },
  history() {
    if (!more || !tel) {
      if (moreFailed) return [failed('History did not load. Try again in a moment.', () => { moreFailed = false; render(); })];
      loadMore();
      return [note('Loading history…')];
    }
    const T = tel, tt = T.totals || {};
    CH.w = Math.max(280, $('#body').clientWidth);
    const n = (x, d = 0) => known(x) ? Number(x).toLocaleString([], { maximumFractionDigits: d }) : '–';
    const currency = tt.billed_currency && !tt.billed_currency.includes(',') ? tt.billed_currency : '';
    const money = (x, cur = currency) => known(x) ? x.toLocaleString([], { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (cur ? ' ' + cur : '') : '–';
    const latest = (items, max, draw, none) => items.length ? [...items.slice(0, max).map(draw), items.length > max && note('Latest ' + max + ' of ' + items.length + '.')] : [note(none)];
    const dots = bits => bits.filter(Boolean).join(' · ');
    const tally = (count, sum, unit) => dots([known(count) && n(count), known(sum) && n(sum, 1) + unit]) || '–';
    const day = ts => new Date(ts * 1000).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
    const dur = sec => hmin(Math.round(sec / 60));
    const exp = (table, label) => el('a', { href: '/api/export/' + table + '.csv', text: label });
    const sessions = T.charge_sessions || [], trips = T.trips || [], events = T.events || [];
    const weekOf = ts => { const d = new Date(ts * 1000); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime() / 1000; };
    const byWeek = (items, pick, unit) => {
      if (!items.length) return [];
      const m = new Map();
      for (const it of items) { const w = weekOf(it.start_ts); m.set(w, (m.get(w) || 0) + pick(it)); }
      const out = [], d = new Date(Math.min(...m.keys()) * 1000), end = Math.max(...m.keys());
      for (; d.getTime() / 1000 <= end; d.setDate(d.getDate() + 7)) {
        const w = d.getTime() / 1000, y = m.get(w) || 0;
        out.push({ x: w, y, short: dayTick(w), label: 'Week of ' + dayTick(w) + ': ' + n(y, 1) + unit });
      }
      /* The server sends the newest 200, so the oldest week may be cut short. */
      return items.length >= 200 && out.length > 1 ? out.slice(1) : out;
    };
    const weekMiles = byWeek(trips, tr => tr.miles || 0, ' mi');
    const weekKwh = byWeek(sessions, c => c.energy_added_kwh || 0, ' kWh');
    const battery = (T.series || []).map(p => ({ x: p.ts, y: p.battery_level, label: when(p.ts) + ': ' + p.battery_level + '%' }));
    const eff = trips.filter(tr => tr.kwh_per_100mi).map(tr => ({ x: tr.start_ts, y: tr.kwh_per_100mi, label: dayTick(tr.start_ts) + ': ' + n(tr.kwh_per_100mi, 1) })).reverse();
    const months = new Map();
    for (const b of T.bills || []) {
      if (!b.start_ts || !b.cost) continue;
      const d = new Date(b.start_ts * 1000), k = d.getFullYear() * 12 + d.getMonth();
      const cur = months.get(k) || { cost: 0, kwh: 0 };
      cur.cost += b.cost; cur.kwh += b.kwh || 0; months.set(k, cur);
    }
    const bills = [];
    for (let k = Math.min(...months.keys()); k <= Math.max(...months.keys()); k++) {
      const m = months.get(k) || { cost: 0, kwh: 0 }, short = new Date(Math.floor(k / 12), k % 12, 1).toLocaleDateString([], { month: 'short', year: 'numeric' });
      bills.push({ y: m.cost, kwh: m.kwh, short, label: short + ': ' + money(m.cost) });
    }
    const charts = [
      battery.length > 1 && figure('Battery, last 14 days', lineChart, battery, v => n(v) + '%', ['When', 'Battery'], p => [when(p.x), p.y + '%']),
      weekMiles.length && figure('Miles driven per week', barChart, weekMiles, v => n(v, 1), ['Week of', 'Miles'], p => [day(p.x), n(p.y, 1)]),
      eff.length > 1 && figure('Estimated kWh per 100 mi', lineChart, eff, v => n(v, 1), ['Trip', 'kWh per 100 mi'], p => [when(p.x), n(p.y, 1)]),
      weekKwh.length && figure('Charged per week, kWh', barChart, weekKwh, v => n(v, 1), ['Week of', 'kWh'], p => [day(p.x), n(p.y, 1)]),
      bills.length && figure('Tesla charging bills per month', barChart, bills, v => n(v, 2), ['Month', 'Energy', 'Cost'], p => [p.short, n(p.kwh, 1) + ' kWh', money(p.y)]),
    ].filter(Boolean);
    const placeRows = (T.places || []).map((p, i) => row('Place ' + (i + 1),
      value(p.sessions + ' sessions · ' + n(p.kwh, 1) + ' kWh'),
      'Last ' + day(p.last_ts) + ' · ' + p.lat.toFixed(3) + ', ' + p.lon.toFixed(3)));
    const tripRow = tr => {
      const box = el('div', { class: 'routebox' });
      const toggle = btn('Show route', async () => {
        const open = toggle.getAttribute('aria-expanded') === 'true';
        toggle.setAttribute('aria-expanded', String(!open));
        name(open ? 'Show route' : 'Hide route');
        if (open) return box.replaceChildren();
        box.replaceChildren(note('Loading route…'));
        const r = await api('/api/trip/' + tr.id);
        if (toggle.getAttribute('aria-expanded') !== 'true') return;
        if (!r.ok) return box.replaceChildren(note('The route did not load. Hide it and try again.'));
        box.replaceChildren(...(r.j.points.length > 1 ? [routeSvg(r.j.points), note('Grey is the start, blue is the end.')] : [note('No route recorded for this trip.')]));
      }, 'link');
      toggle.setAttribute('aria-expanded', 'false');
      const name = text => { toggle.textContent = text; toggle.setAttribute('aria-label', text + ', ' + when(tr.start_ts)); };
      name('Show route');
      return el('div', { class: 'trip' }, row(when(tr.start_ts), ctl(value(known(tr.miles) ? n(tr.miles, 1) + ' mi' : '–'), toggle),
        dots([known(tr.start_soc) && known(tr.end_soc) && tr.start_soc + ' → ' + tr.end_soc + '%', tr.kwh_per_100mi && n(tr.kwh_per_100mi, 1) + ' kWh/100 mi'])), box);
    };
    const kindLabel = { update_status: 'Software update', update_version: 'Software version', car_version: 'Software changed' };
    const wakes = events.filter(e => e.kind === 'sentry_wake');
    const sw = T.software;
    const swRows = [];
    if (sw) swRows.push(row('Current', value((sw.sw_status || '–') + (sw.sw_install_perc ? ' ' + sw.sw_install_perc + '%' : '')), (sw.sw_version ? 'Version ' + sw.sw_version + ' · ' : '') + (sw.car_version || '')));
    const swEvents = events.filter(e => e.kind in kindLabel);
    return [
      el('h2', { text: 'Summary' }),
      row('Recording since', value(T.since ? day(T.since) : 'Not yet')),
      row('Charge sessions', value(tally(tt.charge_sessions, tt.charged_kwh, ' kWh'))),
      row('Trips', value(tally(tt.trips, tt.miles_driven, ' mi'))),
      row('Pack size (estimate)', value(tt.pack_kwh_estimate ? n(tt.pack_kwh_estimate, 1) + ' kWh' : '–'), !tt.pack_kwh_estimate && 'Needs a charge of 15% or more'),
      row('Billed by Tesla', value(known(tt.billed_cost) ? n(tt.billed_kwh, 1) + ' kWh · ' + money(tt.billed_cost) : '–')),
      el('h2', { text: 'Download as CSV' }),
      el('div', { class: 'files' }, exp('samples', 'Samples'), exp('charge_sessions', 'Charge sessions'), exp('trips', 'Trips'), exp('events', 'Events'), exp('bills', 'Bills')),
      el('h2', { text: 'Charts' }),
      ...(charts.length ? charts : [note('No charts yet. They appear after a few readings.')]),
      el('h2', { text: 'Trips' }),
      ...latest(trips, 15, tripRow, 'No trips yet. They appear after the next drive.'),
      el('h2', { text: 'Charge sessions' }),
      ...latest(sessions, 15, c => row(when(c.start_ts), value(c.energy_added_kwh ? n(c.energy_added_kwh, 1) + ' kWh' : '–'), dots([
        known(c.start_soc) && known(c.end_soc) && c.start_soc + ' → ' + c.end_soc + '%',
        c.miles_added_rated && n(c.miles_added_rated) + ' mi', c.fast && 'fast', !c.closed && 'not finished'])), 'No charge sessions yet. They appear after the next charge.'),
      el('h2', { text: 'Places you charge' }),
      ...(placeRows.length ? placeRows : [note('No places yet. They appear after the next charge.')]),
      el('h2', { text: 'Sentry' }),
      ...latest(T.sentry_periods || [], 15, pr => row(when(pr.start_ts), value(pr.end_ts ? dur(pr.end_ts - pr.start_ts) : 'On at last reading')), 'No Sentry periods yet. They appear once Sentry has been on.'),
      ...wakes.slice(0, 15).map(e => row(when(e.ts), value('Woke while Sentry was on'))),
      note('The Fleet API shows whether Sentry is on, not the clips or alerts it records. Those would need Tesla telemetry streaming.'),
      el('h2', { text: 'Software' }),
      ...swRows,
      ...latest(swEvents, 15, e => row(when(e.ts), value(kindLabel[e.kind]), e.detail || undefined), 'No updates yet. They appear after the next install.'),
      el('h2', { text: 'Paid charging' }),
      ...latest(more.charging || [], 30, c => row(c.date ? day(new Date(c.date) / 1000) : '–', value(dots([c.kwh && n(c.kwh) + ' kWh', known(c.cost) && money(c.cost, c.currency)]) || '–')), more.charging_error || 'No paid charging yet. Tesla bills appear here.'),
    ];
  },
};

let shareText = '';
function shareForm() {
  const i = el('input', { type: 'text', class: 'grow', placeholder: 'Address or place', 'aria-label': 'Destination', value: shareText });
  i.addEventListener('input', () => { shareText = i.value; });
  return el('form', { class: 'form', onsubmit: e => { e.preventDefault(); if (i.value.trim()) send('share', i.value.trim(), 'Send destination'); } }, i, el('button', { type: 'submit', text: 'Send' }));
}

let draft = null;
function preheatForm() {
  if (!draft) {
    const d = new Date(); d.setDate(d.getDate() + 1);
    const p = n => String(n).padStart(2, '0');
    draft = { when: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T05:00`, temp: 21, off: 30 };
  }
  const at = el('input', { type: 'datetime-local', class: 'all', value: draft.when, 'aria-label': 'Start at' });
  const t = el('select', { 'aria-label': 'Temperature' }, ...Array.from({ length: 11 }, (_, i) => el('option', { value: 16 + i, text: temp(16 + i), selected: 16 + i === draft.temp })));
  const off = el('select', { 'aria-label': 'Turn off after' }, ...[[15, 'Off after 15 min'], [30, 'Off after 30 min'], [60, 'Off after 60 min'], [0, 'Leave on']].map(([v, l]) => el('option', { value: v, text: l, selected: v === draft.off })));
  at.addEventListener('change', () => { draft.when = at.value; });
  t.addEventListener('change', () => { draft.temp = Number(t.value); });
  off.addEventListener('change', () => { draft.off = Number(off.value); });
  const submit = async e => {
    e.preventDefault();
    const run_at = new Date(at.value).getTime() / 1000;
    if (!run_at) return toast('Pick a date and time first.');
    const r = await api('/api/schedules', { run_at, temp: Number(t.value), off_after: Number(off.value) });
    toast(r.ok ? 'Preheat set for ' + when(run_at) : 'Not scheduled: ' + (r.j.error || r.status), 6000);
    loadJobs();
  };
  const list = [...jobs].sort((a, b) => b.run_at - a.run_at).slice(0, 5).map(j => {
    const last = j.log.length ? j.log[j.log.length - 1][1] : '';
    const open = j.status === 'pending' || j.status === 'on';
    return row(when(j.run_at), open ? btn(j.status === 'on' ? 'Cancel auto-off' : 'Cancel', async () => {
      const r = await api('/api/schedules/cancel', { id: j.id });
      if (!r.ok) toast('Not cancelled. ' + (r.j.error || r.status), 6000);
      loadJobs();
    }) : value(j.status[0].toUpperCase() + j.status.slice(1)), open && j.status === 'on' ? 'Running. ' + last : last);
  });
  return [el('form', { class: 'form fields', onsubmit: submit }, at, t, off, el('button', { type: 'submit', class: 'main all', text: 'Schedule' })), ...list];
}

const keyOf = e => e.dataset.key || e.getAttribute('aria-label') || e.textContent;
function render() {
  const body = $('#body'), at = body.contains(document.activeElement) ? document.activeElement : null;
  if (holding || sliding || (at && (at.tagName === 'SELECT' || (at.tagName === 'INPUT' && at.type !== 'range')))) return;
  const same = at && [...body.querySelectorAll(at.tagName)].filter(e => keyOf(e) === keyOf(at)).indexOf(at);
  if (!S && tab !== 'history') {
    body.replaceChildren(stale ? failed('The car could not be read. Try again in a moment.', load) : note('Reading the car…'));
    return;
  }
  body.replaceChildren(...PAGES[tab]().filter(Boolean));
  if (at) { const e = [...body.querySelectorAll(at.tagName)].filter(x => keyOf(x) === keyOf(at))[same]; if (e) e.focus({ preventScroll: true }); }
}
function header() {
  if (!S) { $('#status').textContent = stale ? 'No reading' : 'Loading'; return; }
  const ch = S.charge || {};
  $('#name').textContent = S.name || 'Model X';
  const state = { online: 'Awake', asleep: 'Asleep', offline: 'Offline' }[S.online_state] || 'State unknown';
  const d = new Date((S.data_at || 0) * 1000), today = d.toDateString() === new Date().toDateString();
  const t = d.toLocaleString([], { hour: 'numeric', minute: '2-digit', ...(today ? {} : { day: 'numeric', month: 'short' }) });
  $('#status').textContent = S.error ? S.error : (stale ? 'Could not refresh' : state) + (S.data_at ? ' · as of ' + t : ' · reading time unknown');
  $('#miles').textContent = known(ch.battery_range) ? Math.round(ch.battery_range) : '–';
  $('#batt').textContent = ch.battery_level ?? '–';
  $('#meter').style.transform = 'scaleX(' + (ch.battery_level || 0) / 100 + ')';
  const limit = ch.charge_limit_soc ? 'limit ' + ch.charge_limit_soc + '%' : '';
  $('#chargeline').textContent = (ch.charging_state === 'Charging'
    ? ['Charging', ch.charger_power && ch.charger_power + ' kW', ch.minutes_to_full_charge && hmin(ch.minutes_to_full_charge) + ' left', limit]
    : [ch.charging_state && chargeText(ch.charging_state), limit]).filter(Boolean).join(' · ');
}
let loads = 0;
async function load() {
  const mine = ++loads, r = await api('/api/summary');
  if (mine !== loads || Object.keys(pending).length) return;
  stale = !r.ok;
  if (r.ok) { S = r.j; loadedAt = Date.now(); } else toast(r.j.error || 'Could not read the car', 6000);
  header(); kick();
  if (tab !== 'history') render();
}
async function loadJobs() {
  const r = await api('/api/schedules');
  if (!r.ok || JSON.stringify(r.j) === JSON.stringify(jobs)) return;
  jobs = r.j;
  if (tab === 'climate') render();
}
let loadingMore = false;
async function loadMore() {
  if (loadingMore) return;
  loadingMore = true;
  const [r, tr, sr] = await Promise.all([api('/api/history'), api('/api/telemetry'), api('/api/series')]);
  loadingMore = false; moreAt = Date.now(); moreFailed = !tr.ok;
  if (tr.ok) {
    more = r.ok ? r.j : { charging: [], charging_error: 'Paid charging did not load. Refresh to try again.' };
    tel = { ...tr.j, series: sr.ok ? sr.j : [] };
  } else if (tel) toast('History could not be refreshed', 6000);
  if (tab === 'history') render();
}

const tabs = [...$('#tabs').children];
function select(b) {
  tab = b.dataset.tab; anim = null; goal = VIEW[tab];
  for (const x of tabs) { x.setAttribute('aria-selected', String(x === b)); x.tabIndex = x === b ? 0 : -1; }
  $('#body').setAttribute('aria-labelledby', b.id);
  const fixed = tab === 'climate';
  view.classList.toggle('fixed', fixed);
  view.setAttribute('role', fixed ? 'img' : 'slider');
  view.setAttribute('aria-label', fixed ? 'The cabin seen through the roof' : 'Turn the car');
  view.tabIndex = fixed ? -1 : 0;
  for (const a of ['aria-valuenow', 'aria-valuetext']) if (fixed) view.removeAttribute(a);
  history.replaceState(null, '', '#' + tab);
  $('#tabs').scrollTo({ left: b.offsetLeft - ($('#tabs').clientWidth - b.offsetWidth) / 2 });
  const top = $('.panel').offsetTop;
  if (scrollY > top && innerWidth < 900) scrollTo(0, top); else if (innerWidth >= 900) scrollTo(0, 0);
  render(); kick();
  if (tab === 'climate') loadJobs();
  if (tab === 'history' && tel && Date.now() - moreAt > 300000) loadMore();
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { b.focus({ preventScroll: true }); select(b); } });
$('#tabs').addEventListener('keydown', e => {
  const i = tabs.indexOf(e.target), to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (i < 0 || to === undefined) return;
  e.preventDefault();
  const b = tabs[(to + tabs.length) % tabs.length];
  b.focus({ preventScroll: true }); select(b);
});
$('#signout').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST', cache: 'no-store', headers: { 'X-tesHal': '1' } });
  location.reload();
});
$('#refresh').addEventListener('click', async e => {
  const b = e.currentTarget;
  b.setAttribute('aria-disabled', 'true'); toast('Refreshing…', 30000);
  await Promise.all([load(), tab === 'history' && loadMore()]);
  b.removeAttribute('aria-disabled');
  if (!stale) toast('Up to date', 1500);
});
$('#wake').addEventListener('click', wake);
for (const n of ['pointerup', 'pointercancel']) addEventListener(n, () => { sliding = false; });
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - loadedAt > 120000) load(); });

/* Charts are drawn at the page width, so a rotated phone needs them drawn again. */
let resizeTimer;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (tab === 'history' && tel && $('#body').clientWidth !== CH.w) render(); }, 200);
});

setInterval(gateTick, 1000);
setInterval(() => { if (tab === 'climate' && !document.hidden) loadJobs(); }, 20000);
select($('#tabs [data-tab="' + (VIEW[location.hash.slice(1)] !== undefined ? location.hash.slice(1) : 'overview') + '"]'));
api('/api/meta').then(m => { armedUntil = Date.now() + (m.j.armed || 0) * 1000; if (tab === 'controls') render(); });
load().then(() => {
  if (navigator.connection && navigator.connection.saveData) return;
  /* The angles the tabs turn through, then a coarse ring. The rest loads when the car is first dragged. */
  preload([...Array.from({ length: 23 }, (_, i) => turn(i + 4)), ...Array.from({ length: 12 }, (_, i) => turn(i * 6)), 'xray']);
});
