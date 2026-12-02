/* ================== SUPABASE ================== */
// Llaves del proyecto (la llave "publishable" es pública, es seguro tenerla aquí).
// Si existe config.js, se usan las de config.js.
window.SUPABASE_URL = window.SUPABASE_URL || 'https://mukimenqwivpmzowufkh.supabase.co';
window.SUPABASE_ANON_KEY = window.SUPABASE_ANON_KEY || 'sb_publishable_Y_JZfTTJsWbGZHJ2izCI2A_RbpSzHTB';
// Muestra un aviso rojo arriba de la página cuando algo falla con la base de datos
function showError(msg) {
  let b = document.getElementById('dbError');
  if (!b) {
    b = document.createElement('div'); b.id = 'dbError';
    b.style.cssText = 'background:#3a1d1d;color:#ffb4b4;border:1px solid #e05d5d;padding:14px 18px;margin:16px auto;max-width:960px;border-radius:12px;font-size:.95rem;line-height:1.5';
    document.body.prepend(b);
  }
  b.innerHTML = '⚠ <b>No se pudo conectar con la base de datos.</b><br>' + msg;
}
if (typeof supabase === 'undefined') showError('No cargó la librería de Supabase (revisa tu conexión a internet).');
if (!window.SUPABASE_URL || window.SUPABASE_URL.includes('TU-PROYECTO')) showError('Falta el archivo <b>config.js</b> o no tiene tus llaves. Debe estar en la misma carpeta que index.html.');
const sb = supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
let isAdmin = false;
const LOGIN_DOMAIN = window.LOGIN_DOMAIN || 'barberia.app';

// Estado en memoria (se llena desde Supabase)
let db = {
  name: 'Barbería', step: 30, months: 2, week: {},
  services: [], days: {}, blocked: {}, taken: new Set(), appts: []
};

async function loadAll() {
  const [st, sv, dy, bl, tk] = await Promise.all([
    sb.from('settings').select('*').eq('id', 1).single(),
    sb.from('services').select('*').order('id'),
    sb.from('day_overrides').select('*'),
    sb.from('blocked_slots').select('*'),
    sb.from('taken_slots').select('*'),
  ]);
  const err = [st, sv, dy, bl, tk].find(r => r.error);
  if (err) {
    console.error(err.error);
    const m = err.error.message || String(err.error);
    showError(/relation|does not exist|schema cache|not find/i.test(m)
      ? 'Las tablas no existen. Corre el archivo <b>supabase.sql</b> en Supabase → SQL Editor → Run.<br><small>' + esc(m) + '</small>'
      : esc(m));
    return;
  }
  document.getElementById('dbError')?.remove();
  Object.assign(db, { name: st.data.name, step: st.data.step, months: st.data.months, week: st.data.week });
  db.services = sv.data.map(s => ({ ...s, price: Number(s.price) }));
  db.days = {}; dy.data.forEach(d => db.days[d.date] = { open: d.open, start: d.start, end: d.end });
  db.blocked = {}; bl.data.forEach(b => (db.blocked[b.date] ||= []).push(b.time));
  db.taken = new Set(tk.data.map(t => t.date + '|' + t.time));
  if (isAdmin) await loadAppts();
}
async function loadAppts() {
  const { data, error } = await sb.from('appointments').select('*').order('date').order('time');
  if (error) { console.error(error); return; }
  db.appts = data.map(a => ({ ...a, svcName: a.svc_name, price: Number(a.price) }));
}
// Muestra el error de Supabase y devuelve true si hubo error
function fail(r, msg = 'No se pudo guardar') { if (r.error) { console.error(r.error); toast(msg + ': ' + r.error.message); return true; } return false; }

// Tiempo real: cualquier cambio en la base de datos refresca la pantalla
let rt;
function refreshSoon() {
  clearTimeout(rt);
  rt = setTimeout(async () => {
    await loadAll(); applyBrand();
    adminView.classList.contains('hidden') ? renderClient() : renderAdmin();
  }, 250);
}
sb.channel('barberia')
  .on('postgres_changes', { event: '*', schema: 'public' }, refreshSoon)
  .subscribe();

/* ================== UTILIDADES DE FECHA ================== */
const money = n => 'RD$ ' + Number(n).toLocaleString('es-DO');
const DN = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const DNL = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MN = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MNL = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const dt = s => new Date(s + 'T00:00');
const pretty = s => { const d = dt(s); return DN[d.getDay()] + ' ' + d.getDate() + ' ' + MN[d.getMonth()]; };
const longDate = s => { const d = dt(s); return DNL[d.getDay()] + ' ' + d.getDate() + ' de ' + MNL[d.getMonth()]; };
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const toT = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const fmt12 = t => { let [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + ':' + String(m).padStart(2, '0') + ' ' + ap; };
const todayIso = () => iso(new Date());
function maxDate() { const d = new Date(); d.setMonth(d.getMonth() + Number(db.months)); return iso(d); }

/* ================== DISPONIBILIDAD ================== */
// Horario de una fecha: el cambio específico manda; si no, el horario semanal
function daySchedule(date) {
  return db.days[date] || db.week[dt(date).getDay()] || { open: false, start: '09:00', end: '19:00' };
}
function isDayOpen(date) { return !!daySchedule(date).open; }
function allSlots(date) {
  const s = daySchedule(date), r = [];
  if (!s.open) return r;
  for (let m = toMin(s.start); m < toMin(s.end); m += Number(db.step)) r.push(toT(m));
  return r;
}
const isBooked = (date, time) => db.taken.has(date + '|' + time);
const isBlocked = (date, time) => (db.blocked[date] || []).includes(time);
const isPast = (date, time) => new Date(date + 'T' + time) < new Date();
function freeSlots(date) {
  return allSlots(date).filter(t => !isBooked(date, t) && !isBlocked(date, t) && !isPast(date, t));
}
// 'g' = disponible, 'y' = pocas horas, 'r' = lleno/cerrado
function dayStatus(date) {
  const total = allSlots(date).length, free = freeSlots(date).length;
  if (!total || !free) return 'r';
  return free / total <= 0.3 ? 'y' : 'g';
}
// Próximos días abiertos para la tira rápida
function nextOpenDays(n = 10) {
  const out = [], d = new Date(); d.setHours(0, 0, 0, 0);
  const lim = maxDate();
  while (out.length < n && iso(d) <= lim) {
    if (isDayOpen(iso(d))) out.push(iso(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

/* ================== CLIENTE ================== */
let sel = { svc: null, day: null, time: null };

function renderServices() {
  svcList.innerHTML = db.services.map(s => `
    <button class="svc ${sel.svc === s.id ? 'sel' : ''}" onclick="pickSvc(${s.id})">
      <h3>${esc(s.name)}</h3><div class="meta">⏱ ${s.dur} min</div><div class="price">${money(s.price)}</div>
    </button>`).join('') || '<p class="empty">No hay servicios disponibles.</p>';
}
function renderDays() {
  const days = nextOpenDays();
  if (!sel.day) sel.day = days.find(d => freeSlots(d).length) || days[0];
  // si el día elegido en el calendario no está en la tira, se agrega al inicio
  if (sel.day && !days.includes(sel.day)) days.unshift(sel.day);
  dayList.innerHTML = days.map(d => {
    const x = dt(d);
    return `<button class="day ${sel.day === d ? 'sel' : ''}" onclick="pickDay('${d}')">
      <small>${DN[x.getDay()]}</small><strong>${x.getDate()}</strong><small>${MN[x.getMonth()]}</small>
      <i class="dot ${dayStatus(d)}"></i></button>`;
  }).join('') || '<p class="empty">No hay días disponibles.</p>';
  if (sel.day) {
    const f = freeSlots(sel.day).length;
    dayLabel.innerHTML = `<b style="color:var(--gold2)">${longDate(sel.day)}</b> · ${f ? f + ' horas disponibles' : 'sin horas disponibles'}`;
  }
}
function renderSlots() {
  if (!sel.day || !isDayOpen(sel.day)) { slotList.innerHTML = '<p class="empty">Ese día la barbería está cerrada. Elige otro día.</p>'; return; }
  slotList.innerHTML = allSlots(sel.day).map(t => {
    const off = isBooked(sel.day, t) || isBlocked(sel.day, t) || isPast(sel.day, t);
    return `<button class="slot ${sel.time === t ? 'sel' : ''}" ${off ? 'disabled' : ''} onclick="pickTime('${t}')">${fmt12(t)}</button>`;
  }).join('');
  if (!slotList.querySelector('.slot:not(:disabled)'))
    slotList.innerHTML = '<p class="empty">No quedan horas disponibles este día. Prueba otro día.</p>';
}
function renderSummary() {
  const s = db.services.find(x => x.id === sel.svc);
  if (s && sel.day && sel.time) { sumText.textContent = `${s.name} · ${pretty(sel.day)} · ${fmt12(sel.time)}`; sumPrice.textContent = money(s.price); }
  else { sumText.textContent = 'Selecciona servicio, día y hora'; sumPrice.textContent = s ? money(s.price) : '—'; }
  bookBtn.disabled = !(s && sel.day && sel.time && cName.value.trim() && cPhone.value.trim());
}
function pickSvc(id) { sel.svc = id; renderServices(); renderSummary(); }
function pickDay(d) { sel.day = d; sel.time = null; renderDays(); renderSlots(); renderSummary(); }
function pickTime(t) { sel.time = t; renderSlots(); renderSummary(); }
cName.oninput = cPhone.oninput = renderSummary;

bookBtn.onclick = async () => {
  const s = db.services.find(x => x.id === sel.svc);
  const name = cName.value.trim(), phone = cPhone.value.trim(), day = sel.day, time = sel.time;
  bookBtn.disabled = true; bookBtn.textContent = 'Reservando...';
  const r = await sb.from('appointments').insert({ date: day, time, name, phone, service_id: s.id, svc_name: s.name, price: s.price });
  bookBtn.textContent = 'Confirmar cita';
  if (r.error) {
    console.error(r.error);
    toast(r.error.code === '23505' ? 'Esa hora acaba de ser tomada. Elige otra.' : 'No se pudo reservar: ' + r.error.message);
    sel.time = null; await loadAll(); renderDays(); renderSlots(); renderSummary(); return;
  }
  db.taken.add(day + '|' + time);
  okText.innerHTML = `<b>${esc(name)}</b>, te esperamos el <b>${longDate(day)}</b> a las <b>${fmt12(time)}</b> para tu <b>${esc(s.name)}</b> (${money(s.price)}).`;
  openModal('okModal');
  sel.time = null; cName.value = ''; cPhone.value = '';
  renderDays(); renderSlots(); renderSummary();
};

/* ================== CALENDARIO ================== */
let calMode = 'client', calMonth = new Date();
function openCal(mode) {
  calMode = mode;
  const cur = mode === 'client' ? sel.day : adminDay;
  calMonth = cur ? dt(cur) : new Date();
  calMonth.setDate(1);
  renderCal(); openModal('calModal');
}
function renderCal() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  calTitle.textContent = MNL[m] + ' ' + y;
  const first = new Date(y, m, 1), days = new Date(y, m + 1, 0).getDate();
  const offset = (first.getDay() + 6) % 7; // semana empieza en lunes
  const today = todayIso(), lim = maxDate(), cur = calMode === 'client' ? sel.day : adminDay;
  let html = '';
  for (let i = 0; i < offset; i++) html += '<span class="cd blank"></span>';
  for (let d = 1; d <= days; d++) {
    const date = iso(new Date(y, m, d));
    const past = date < today, tooFar = calMode === 'client' && date > lim;
    const st = dayStatus(date);
    const disabled = past || tooFar || (calMode === 'client' && st === 'r');
    html += `<button class="cd ${date === cur ? 'sel' : ''} ${date === today ? 'today' : ''}" ${disabled ? 'disabled' : ''} onclick="calPick('${date}')">
      ${d}${past || tooFar ? '' : `<i class="dot ${st}"></i>`}</button>`;
  }
  calGrid.innerHTML = html;
  const now = new Date(); now.setDate(1); now.setHours(0, 0, 0, 0);
  calPrev.disabled = calMonth <= now;
  calNext.disabled = calMode === 'client' && iso(new Date(y, m + 1, 1)) > lim;
}
calPrev.onclick = () => { calMonth.setMonth(calMonth.getMonth() - 1); renderCal(); };
calNext.onclick = () => { calMonth.setMonth(calMonth.getMonth() + 1); renderCal(); };
function calPick(date) {
  closeModal('calModal');
  if (calMode === 'client') pickDay(date);
  else { adminDay = date; renderAvail(); }
}

/* ================== ADMIN ================== */
let adminDay = null;
adminBtn.onclick = () => {
  if (!adminView.classList.contains('hidden')) { showClient(); return; }
  if (isAdmin) { showAdmin(); return; }
  pinIn.value = ''; openModal('pinModal'); setTimeout(() => emailIn.focus(), 50);
};
pinOk.onclick = async () => {
  pinOk.disabled = true;
  // El barbero escribe solo su usuario; Supabase necesita un correo, así que se completa aquí
  const user = emailIn.value.trim().toLowerCase().replace(/\s+/g, '');
  const email = user.includes('@') ? user : user + '@' + LOGIN_DOMAIN;
  const r = await sb.auth.signInWithPassword({ email, password: pinIn.value });
  pinOk.disabled = false;
  if (r.error) { toast('Usuario o contraseña incorrectos'); return; }
  isAdmin = true; closeModal('pinModal'); await loadAll(); showAdmin();
};
pinIn.onkeydown = e => { if (e.key === 'Enter') pinOk.click(); };
logoutBtn.onclick = async () => { await sb.auth.signOut(); isAdmin = false; db.appts = []; showClient(); toast('Sesión cerrada'); };

function showAdmin() { clientView.classList.add('hidden'); adminView.classList.remove('hidden'); adminBtn.textContent = '← Volver a reservas'; renderAdmin(); }
function showClient() { adminView.classList.add('hidden'); clientView.classList.remove('hidden'); adminBtn.textContent = 'Administrador'; renderClient(); }

document.querySelectorAll('.tab').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.remove('on')); b.classList.add('on');
  document.querySelectorAll('#adminView .card').forEach(c =>
    c.classList.toggle('hidden', !c.id.startsWith('tab-' + b.dataset.tab)));
});

function renderAdmin() { renderAppts(); renderSvcAdmin(); renderWeek(); renderAvail(); renderSettings(); }

function renderAppts() {
  const list = [...db.appts].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  apptBody.innerHTML = list.map(a => `<tr>
    <td>${pretty(a.date)}</td><td><span class="badge">${fmt12(a.time)}</span></td><td>${esc(a.name)}</td>
    <td><a style="color:var(--gold2)" href="https://wa.me/${a.phone.replace(/\D/g, '')}" target="_blank">${esc(a.phone)}</a></td>
    <td>${esc(a.svcName)}</td><td>${money(a.price)}</td>
    <td><button class="btn-sm danger" onclick="cancelAppt(${a.id})">Cancelar</button></td></tr>`).join('')
    || '<tr><td colspan="7" class="empty">Aún no hay citas agendadas.</td></tr>';
}
async function cancelAppt(id) {
  if (!confirmAction('¿Cancelar esta cita?')) return;
  if (fail(await sb.from('appointments').delete().eq('id', id))) return;
  await loadAll(); renderAppts(); renderAvail(); toast('Cita cancelada');
}

function renderSvcAdmin() {
  svcBody.innerHTML = db.services.map(s => `<tr>
    <td><input class="in" value="${esc(s.name)}" onchange="updSvc(${s.id},'name',this.value)"></td>
    <td><input class="in" type="number" min="0" value="${s.price}" onchange="updSvc(${s.id},'price',this.value)"></td>
    <td><input class="in" type="number" min="5" value="${s.dur}" onchange="updSvc(${s.id},'dur',this.value)"></td>
    <td><button class="btn-sm danger" onclick="delSvc(${s.id})">Eliminar</button></td></tr>`).join('');
}
async function updSvc(id, k, v) { if (fail(await sb.from('services').update({ [k]: k === 'name' ? v.trim() : Number(v) }).eq('id', id))) return; toast('Servicio actualizado'); }
async function delSvc(id) { if (!confirmAction('¿Eliminar este servicio?')) return; if (fail(await sb.from('services').delete().eq('id', id))) return; await loadAll(); renderSvcAdmin(); toast('Servicio eliminado'); }
addSvc.onclick = async () => {
  const n = nsName.value.trim(), p = Number(nsPrice.value), d = Number(nsDur.value) || 30;
  if (!n || !p) { toast('Escribe nombre y precio'); return; }
  if (fail(await sb.from('services').insert({ name: n, price: p, dur: d }))) return;
  await loadAll(); nsName.value = ''; nsPrice.value = ''; renderSvcAdmin(); toast('Servicio agregado');
};

/* --- Horario semanal --- */
function renderWeek() {
  const order = [1, 2, 3, 4, 5, 6, 0];
  weekBody.innerHTML = order.map(i => {
    const w = db.week[i];
    return `<tr><td>${DNL[i]}</td>
      <td><label class="sw" style="margin:0"><input type="checkbox" id="wo${i}" ${w.open ? 'checked' : ''}></label></td>
      <td><input class="in" type="time" id="ws${i}" value="${w.start}"></td>
      <td><input class="in" type="time" id="we${i}" value="${w.end}"></td></tr>`;
  }).join('');
}
saveWeek.onclick = async () => {
  const week = {};
  for (let i = 0; i < 7; i++) {
    const s = document.getElementById('ws' + i).value, e = document.getElementById('we' + i).value;
    if (toMin(s) >= toMin(e)) { toast(DNL[i] + ': la hora de cierre debe ser después de la apertura'); return; }
    week[i] = { open: document.getElementById('wo' + i).checked, start: s, end: e };
  }
  if (fail(await sb.from('settings').update({ week }).eq('id', 1))) return;
  db.week = week; renderAvail(); toast('Horario semanal guardado');
};

/* --- Día específico --- */
function renderAvail() {
  if (!adminDay || adminDay < todayIso()) adminDay = todayIso();
  const s = daySchedule(adminDay), custom = !!db.days[adminDay];
  admDayTitle.textContent = longDate(adminDay) + (custom ? ' · horario personalizado' : '');
  admOpen.checked = !!s.open; admStart.value = s.start; admEnd.value = s.end;
  admResetDay.style.display = custom ? '' : 'none';
  const slots = allSlots(adminDay);
  adminSlots.innerHTML = !slots.length
    ? '<p class="empty">Este día está cerrado. Marca "Abierto este día" y guarda para abrirlo.</p>'
    : slots.map(t => {
      if (isBooked(adminDay, t)) {
        const a = db.appts.find(x => x.date === adminDay && x.time === t);
        return `<button class="tog booked" title="${esc(a.name)}">${fmt12(t)}<br>${esc(a.name.split(' ')[0])}</button>`;
      }
      const off = isBlocked(adminDay, t);
      return `<button class="tog ${off ? 'off' : 'on'}" onclick="toggleSlot('${t}')">${fmt12(t)}<br>${off ? 'No disp.' : 'Disponible'}</button>`;
    }).join('');
}
admSaveDay.onclick = async () => {
  if (admOpen.checked && toMin(admStart.value) >= toMin(admEnd.value)) { toast('La hora de cierre debe ser después de la apertura'); return; }
  if (fail(await sb.from('day_overrides').upsert({ date: adminDay, open: admOpen.checked, start: admStart.value, end: admEnd.value }))) return;
  await loadAll(); renderAvail(); toast('Día guardado');
};
admResetDay.onclick = async () => { if (fail(await sb.from('day_overrides').delete().eq('date', adminDay))) return; await loadAll(); renderAvail(); toast('Este día usa el horario semanal'); };
async function toggleSlot(t) {
  const r = isBlocked(adminDay, t)
    ? await sb.from('blocked_slots').delete().eq('date', adminDay).eq('time', t)
    : await sb.from('blocked_slots').insert({ date: adminDay, time: t });
  if (fail(r)) return;
  await loadAll(); renderAvail();
}

/* --- Ajustes --- */
function renderSettings() { setName.value = db.name; setStep.value = db.step; setMonths.value = db.months; }
saveSet.onclick = async () => {
  const v = { name: setName.value.trim() || 'Barbería', step: Number(setStep.value), months: Number(setMonths.value) };
  if (fail(await sb.from('settings').update(v).eq('id', 1))) return;
  Object.assign(db, v); applyBrand(); renderAvail(); toast('Ajustes guardados');
};

/* ================== UTILIDADES ================== */
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function openModal(id) { document.getElementById(id).classList.add('show'); }
function closeModal(id) { document.getElementById(id).classList.remove('show'); }
function confirmAction(m) { try { return confirm(m); } catch { return true; } }
const toast_ = document.getElementById('toast');
let tt; function toast(m) { toast_.textContent = m; toast_.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => toast_.classList.remove('show'), 2400); }
function applyBrand() {
  const parts = db.name.split(' ');
  brand.innerHTML = '✂ <span>' + esc(parts[0]) + '</span> ' + esc(parts.slice(1).join(' '));
  document.title = db.name + ' · Reserva tu cita';
  foot.textContent = '© ' + new Date().getFullYear() + ' ' + db.name;
}
function renderClient() { renderServices(); renderDays(); renderSlots(); renderSummary(); }

// cerrar modales tocando afuera
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) m.classList.remove('show'); }));

// Arranque: si el barbero ya tenía sesión abierta, se mantiene
(async () => {
  const { data } = await sb.auth.getSession();
  isAdmin = !!data.session;
  await loadAll(); applyBrand(); renderClient();
})();