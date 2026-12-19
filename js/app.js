import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, doc, onSnapshot, setDoc, deleteDoc, runTransaction, getDoc, updateDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const STATUS = ['Pending', 'In progress', 'Waiting for parts', 'Completed', 'Delivered'];
const CHECKS = ['Spare wheel', 'Jack and wheel spanner', 'Radio / Audio', 'Floor mats', 'Documents in vehicle', 'Valuables removed', 'Warning lights on', 'Scratches / dents'];
const FUELS = ['E', '1/4', '1/2', '3/4', 'F'];
const SHOP = {
  name: 'DriveTech Lanka (Pvt) Ltd',
  address: '33/4 Rathnapura Road, Poruwadhanda.',
  phones: ['070 473 5000 (Dasun - AC / Electric)', '070 473 5001 (Hirushan - Mechanical)']
};

const $ = id => document.getElementById(id);
const app = $('app'), modal = $('modal');
let fb, auth, db, unsubs = [];
let isAdmin = false, rawJobs = [], comm = {};
let jobs = [], view = 'list', filter = 'All', q = '', per = 'month';

/* ---------- helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return isFinite(n) ? n : 0 };
const money = n => 'Rs. ' + num(n).toLocaleString('en-LK', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const pad = n => String(n).padStart(2, '0');
const todayISO = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) };
const nowTime = () => { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()) };
const sc = s => 's-' + String(s).replace(/ /g, '-');
const partsTotal = j => (j.parts || []).reduce((a, p) => a + (p.qty === '' || p.qty == null ? 1 : num(p.qty)) * num(p.price), 0);
const labourTotal = j => (j.labour || []).reduce((a, p) => a + num(p.amount), 0);
const estTotal = j => partsTotal(j) + labourTotal(j);
// commission is paid on the labour (service charge) only
const commissionAmt = j => {
  const c = j.commission || {};
  if (c.pay !== 'Yes') return 0;
  return c.mode === 'Manual' ? num(c.manual) : labourTotal(j) * (c.pct === '' || c.pct == null ? 40 : num(c.pct)) / 100;
};
const fmtJobNo = n => 'J' + String(n).padStart(4, '0');

function toast(t) {
  const d = document.createElement('div');
  d.className = 'toast'; d.textContent = t;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 2600);
}
function confirmBox(text, yesLabel, yes) {
  modal.hidden = false;
  modal.innerHTML = `<div class="dialog"><p>${esc(text)}</p><div class="actions" style="position:static;background:none;padding:0"><button class="btn del" id="y">${esc(yesLabel)}</button><button class="btn alt" id="n">Cancel</button></div></div>`;
  $('n').onclick = () => { modal.hidden = true; modal.innerHTML = '' };
  $('y').onclick = () => { modal.hidden = true; modal.innerHTML = ''; yes() };
}

/* ---------- auth ---------- */
function start() {
  try {
    fb = initializeApp(firebaseConfig);
    auth = getAuth(fb);
    db = getFirestore(fb);
  } catch (e) {
    $('login').hidden = false;
    showLoginErr('App is not configured yet.');
    return;
  }
  onAuthStateChanged(auth, async user => {
    if (user) {
      // an admin has a document in the admins collection, named by the login email (lower case)
      try { isAdmin = (await getDoc(doc(db, 'admins', String(user.email || '').toLowerCase()))).exists() } catch (e) { isAdmin = false }
      document.querySelector('nav button[data-v="reports"]').hidden = !isAdmin;
      view = 'list'; filter = 'All'; q = '';
      document.querySelectorAll('nav button[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === 'list'));
      $('login').hidden = true; $('shell').hidden = false;
      listen();
    } else {
      unsubs.forEach(u => u()); unsubs = [];
      jobs = []; rawJobs = []; comm = {}; isAdmin = false;
      $('shell').hidden = true; $('login').hidden = false;
    }
  });
}
function showLoginErr(t) { const e = $('loginErr'); e.textContent = t; e.hidden = false }

$('eye').onclick = () => {
  const p = $('pw'), show = p.type === 'password';
  p.type = show ? 'text' : 'password';
  $('eyeOn').hidden = show; $('eyeOff').hidden = !show;
  $('eye').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
};
$('loginForm').onsubmit = async e => {
  e.preventDefault();
  $('loginErr').hidden = true;
  try {
    await signInWithEmailAndPassword(auth, $('em').value.trim(), $('pw').value);
    $('pw').value = '';
  } catch (err) {
    const c = err && err.code || '';
    showLoginErr(/invalid|wrong|user-not-found|credential/.test(c) ? 'Email or password is wrong.' : /too-many/.test(c) ? 'Too many attempts. Try again in a few minutes.' : 'Could not sign in. Check your connection.');
  }
};
$('out').onclick = () => signOut(auth);

function rebuild() {
  jobs = rawJobs.map(x => comm[x.no] ? { ...x, commission: comm[x.no] } : x);
  if (view === 'list' && !app.querySelector('fieldset')) renderList();
  else if (view === 'reports') renderReports();
}
function listen() {
  unsubs.forEach(u => u()); unsubs = []; comm = {};
  app.innerHTML = '<div class="msg">Loading...</div>';
  unsubs.push(onSnapshot(collection(db, 'jobs'), snap => {
    rawJobs = snap.docs.map(d => d.data());
    rebuild();
  }, () => { app.innerHTML = '<div class="msg">Could not load the job cards. Check your connection and reload.</div>' }));
  // commission figures live in their own collection that only admins can read
  if (isAdmin) unsubs.push(onSnapshot(collection(db, 'commissions'), snap => {
    comm = {}; snap.docs.forEach(d => { comm[d.id] = d.data() });
    rebuild();
  }, () => { }));
}

/* ---------- job list ---------- */
function renderList() {
  const counts = { All: jobs.length };
  STATUS.forEach(s => counts[s] = jobs.filter(j => j.status === s).length);
  const open = jobs.filter(j => j.status !== 'Delivered').length;
  const ql = q.trim().toLowerCase();
  const list = jobs.filter(j => (filter === 'All' || j.status === filter) &&
    (!ql || [j.no, j.vehicle?.no, j.vehicle?.make, j.customer?.name, j.customer?.phone].join(' ').toLowerCase().includes(ql)));
  list.sort((a, b) => String(b.no).localeCompare(String(a.no)));
  let h = '<div class="stats">' + ['All', ...STATUS].map(s => `<button class="stat ${filter === s ? 'on' : ''}" data-f="${esc(s)}"><b>${counts[s]}</b><span>${s === 'All' ? 'All jobs' : s}</span></button>`).join('') + '</div>';
  h += `<div class="bar"><input id="q" placeholder="Search vehicle no, customer name, phone, job no" value="${esc(q)}"><button class="btn acc" id="new">+ New job card</button></div>`;
  if (!list.length) h += '<div class="empty">' + (jobs.length ? 'No jobs match.' : 'No job cards yet. Press "New job card" to start.') + '</div>';
  list.forEach(j => {
    h += `<div class="card job" data-no="${esc(j.no)}"><span class="no">${esc(j.no)}</span><span class="veh">${esc(j.vehicle?.no || '-')} <span>${esc(j.vehicle?.make || '')}</span></span><span class="pill ${sc(j.status)}">${esc(j.status)}</span>
    <span class="sub">${esc(j.customer?.name || '')}${j.customer?.phone ? ' &middot; ' + esc(j.customer.phone) : ''} &middot; ${esc(j.date || '')}${j.mechanic ? ' &middot; ' + esc(j.mechanic) : ''}</span></div>`;
  });
  h += `<p style="color:var(--mute);font-size:13px">${open} job(s) still open (not yet delivered).</p>`;
  app.innerHTML = h;
  app.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; renderList() });
  const qi = $('q');
  qi.oninput = () => { q = qi.value; const p = qi.selectionStart; renderList(); const n = $('q'); n.focus(); n.setSelectionRange(p, p) };
  $('new').onclick = () => openForm(null);
  app.querySelectorAll('.job').forEach(c => c.onclick = () => openForm(jobs.find(j => j.no === c.dataset.no)));
}

/* ---------- job form ---------- */
const inp = (id, label, val, type = 'text', extra = '') => `<div><label for="${id}">${label}</label><input id="${id}" type="${type}" value="${esc(val)}" ${extra}></div>`;
const X = '<button type="button" class="btn del sm rm" aria-label="Remove line">x</button>';
const rowComplaint = v => `<div class="r" style="grid-template-columns:1fr auto"><input class="c-t" placeholder="Complaint / work requested" value="${esc(v)}">${X}</div>`;
const rowFinding = (a = '', b = '') => `<div class="r" style="grid-template-columns:1fr 1fr auto"><input class="f-a" placeholder="Finding" value="${esc(a)}"><input class="f-b" placeholder="Action needed" value="${esc(b)}">${X}</div>`;
const rowPart = (p = {}) => `<div class="r" style="grid-template-columns:2fr 70px 110px auto"><input class="p-d" placeholder="Part description" value="${esc(p.desc || '')}"><input class="p-q" inputmode="decimal" placeholder="Qty" value="${esc(p.qty ?? '')}"><input class="p-p" inputmode="decimal" placeholder="Unit price" value="${esc(p.price ?? '')}">${X}</div>`;
const rowLabour = (p = {}) => `<div class="r" style="grid-template-columns:2fr 130px auto"><input class="l-d" placeholder="Work done" value="${esc(p.desc || '')}"><input class="l-a" inputmode="decimal" placeholder="Amount" value="${esc(p.amount ?? '')}">${X}</div>`;

function openForm(existing) {
  const isNew = !existing;
  const j = existing || { no: '(auto)', date: todayISO(), timeIn: nowTime(), status: 'Pending', customer: {}, vehicle: {}, complaints: [''], findings: [], parts: [], labour: [], checks: [] };
  const v = j.vehicle || {}, c = j.customer || {};
  let h = `<h2 style="font-size:30px;margin-bottom:10px">${isNew ? 'New job card' : 'Job card ' + esc(j.no)}</h2>`;
  h += `<fieldset><legend>Customer</legend><div class="grid">${inp('cn', 'Name', c.name)}${inp('cp', 'Phone / WhatsApp', c.phone, 'tel')}${inp('ca', 'Address', c.address)}</div></fieldset>`;
  h += `<fieldset><legend>Vehicle</legend><div class="grid">${inp('vn', 'Vehicle no', v.no, 'text', 'style="text-transform:uppercase"')}${inp('vm', 'Make / model', v.make)}${inp('vy', 'Year', v.year)}${inp('vc', 'Colour', v.colour)}${inp('vk', 'Mileage (km)', v.mileage, 'text', 'inputmode="numeric"')}
   <div><label for="vf">Fuel level</label><select id="vf">${FUELS.map(f => `<option ${v.fuel === f ? 'selected' : ''}>${f}</option>`).join('')}</select></div>${inp('vch', 'Chassis no', v.chassis)}${inp('ve', 'Engine no', v.engine)}</div></fieldset>`;
  h += `<fieldset><legend>Date and time in</legend><div class="grid">${inp('dt', 'Date', j.date, 'date')}${inp('tm', 'Time in', j.timeIn, 'time')}</div></fieldset>`;
  h += `<fieldset><legend>Customer complaint / requested work</legend><div class="rows" id="rc">${(j.complaints?.length ? j.complaints : ['']).map(rowComplaint).join('')}</div><button type="button" class="btn alt sm" data-add="rc">+ Add line</button></fieldset>`;
  h += `<fieldset><legend>Vehicle check at arrival</legend><div class="checks">${CHECKS.map((k, i) => `<label><input type="checkbox" class="chk" value="${i}" ${(j.checks || []).includes(i) ? 'checked' : ''}>${k}</label>`).join('')}</div><label for="dn">Damage notes</label><textarea id="dn" rows="2">${esc(j.damage || '')}</textarea></fieldset>`;
  h += `<fieldset><legend>Inspection findings (mechanic)</legend><div class="rows" id="rf">${(j.findings || []).map(f => rowFinding(f.a, f.b)).join('') || rowFinding()}</div><button type="button" class="btn alt sm" data-add="rf">+ Add line</button></fieldset>`;
  h += `<fieldset><legend>Parts</legend><div class="rows" id="rp">${(j.parts || []).map(rowPart).join('') || rowPart()}</div><button type="button" class="btn alt sm" data-add="rp">+ Add part</button></fieldset>`;
  h += `<fieldset><legend>Labour / service</legend><div class="rows" id="rl">${(j.labour || []).map(rowLabour).join('') || rowLabour()}</div><button type="button" class="btn alt sm" data-add="rl">+ Add work</button></fieldset>`;
  h += `<fieldset><legend>Estimate (quoted to customer)</legend><div class="total" id="tot">${money(estTotal(j))}</div><p class="note">Parts + labour. The final bill is made in the ERP.</p>
   <div class="grid"><div><label for="ap">Customer approved estimate</label><select id="ap"><option ${j.approved === 'No' ? 'selected' : ''}>No</option><option ${j.approved === 'Yes' ? 'selected' : ''}>Yes</option></select></div>${inp('inv', 'ERP invoice no (final bill)', j.erpInvoice)}</div></fieldset>`;
  const cm = j.commission || {};
  if (isAdmin) h += `<fieldset><legend>Mechanic commission</legend>
   <div class="grid"><div><label for="cmp">Pay commission on this job</label><select id="cmp"><option ${cm.pay !== 'Yes' ? 'selected' : ''}>No</option><option ${cm.pay === 'Yes' ? 'selected' : ''}>Yes</option></select></div>
   ${inp('cmr', 'Commission % of labour', cm.pct ?? 40, 'text', 'inputmode="decimal"')}
   <div><label for="cmm">Amount</label><select id="cmm"><option ${cm.mode !== 'Manual' ? 'selected' : ''}>Auto</option><option ${cm.mode === 'Manual' ? 'selected' : ''}>Manual</option></select></div>
   ${inp('cma', 'Manual amount (Rs.)', cm.manual ?? '', 'text', 'inputmode="decimal"')}</div>
   <div class="total" id="cmt">${money(commissionAmt(j))}</div><p class="note">Paid to the mechanic named under Job tracking. Auto = % of the labour total. Choose Manual to type any amount. This is not printed on the job card.</p></fieldset>`;
  h += `<fieldset><legend>Job tracking</legend><div class="grid">${inp('mc', 'Assigned to (mechanic)', j.mechanic)}${inp('ec', 'Estimated completion', j.estDone, 'datetime-local')}${inp('ws', 'Work started', j.started, 'datetime-local')}${inp('wf', 'Work finished', j.finished, 'datetime-local')}${inp('qc', 'Quality check by', j.qcBy)}
   <div><label for="td">Test drive done</label><select id="td"><option ${j.testDrive === 'No' ? 'selected' : ''}>No</option><option ${j.testDrive === 'Yes' ? 'selected' : ''}>Yes</option></select></div>
   <div><label for="st">Status</label><select id="st">${STATUS.map(s => `<option ${j.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>${inp('ns', 'Next service due (km / date)', j.nextService)}</div></fieldset>`;
  const lockedForStaff = !isNew && !isAdmin;
  h += `<div class="actions"><button class="btn acc" id="save">${lockedForStaff ? 'Save status' : 'Save'}</button><button class="btn alt" id="prt">Print...</button><button class="btn alt" id="back">Back</button>${isNew || !isAdmin ? '' : '<button class="btn del" id="del" style="margin-left:auto">Delete</button>'}</div>`;
  if (lockedForStaff) h = `<p class="note" style="text-align:left;margin-bottom:10px">You can change the status only. Ask the admin to edit other details.</p>` + h;
  app.innerHTML = h;
  if (lockedForStaff) {
    app.querySelectorAll('input,select,textarea').forEach(e => { if (e.id !== 'st') e.disabled = true });
    app.querySelectorAll('[data-add],.rm').forEach(e => e.hidden = true);
  }
  window.scrollTo(0, 0);

  const gen = { rc: () => rowComplaint(''), rf: () => rowFinding(), rp: () => rowPart(), rl: () => rowLabour() };
  app.querySelectorAll('[data-add]').forEach(b => b.onclick = () => $(b.dataset.add).insertAdjacentHTML('beforeend', gen[b.dataset.add]()));
  const upd = () => {
    const t = $('tot'); if (!t) return;
    const cur = read(j);
    t.textContent = money(estTotal(cur));
    if (!$('cmt')) return;
    $('cmt').textContent = money(commissionAmt(cur));
    const man = $('cmm').value === 'Manual', on = $('cmp').value === 'Yes';
    $('cma').disabled = !man; $('cmr').disabled = man; $('cmm').disabled = !on; $('cmt').style.opacity = on ? 1 : .4;
  };
  upd();
  app.onclick = e => {
    if (!e.target.classList.contains('rm')) return;
    const r = e.target.closest('.r');
    if (r.parentElement.children.length > 1) r.remove(); else r.querySelectorAll('input').forEach(i => i.value = '');
    upd();
  };
  app.oninput = upd;
  const leave = () => { app.onclick = null; app.oninput = null; go('list') };
  $('back').onclick = leave;
  $('save').onclick = () => save(read(j), isNew, leave);
  if (lockedForStaff) $('prt').disabled = false;
  $('prt').onclick = () => printDialog(read(j));
  const d = $('del');
  if (d) d.onclick = () => confirmBox('Delete job card ' + j.no + '? This cannot be undone.', 'Yes, delete', async () => {
    try { await deleteDoc(doc(db, 'jobs', j.no)); await deleteDoc(doc(db, 'commissions', j.no)) } catch (e) { toast('Delete failed'); return }
    leave();
  });
}
function read(j) {
  const g = id => $(id).value.trim();
  const rows = (sel, fn) => [...document.querySelectorAll(sel)].map(fn);
  return {
    no: j.no, date: g('dt'), timeIn: g('tm'), status: g('st'),
    customer: { name: g('cn'), phone: g('cp'), address: g('ca') },
    vehicle: { no: g('vn').toUpperCase(), make: g('vm'), year: g('vy'), colour: g('vc'), mileage: g('vk'), fuel: g('vf'), chassis: g('vch'), engine: g('ve') },
    complaints: rows('.c-t', e => e.value.trim()).filter(Boolean),
    checks: [...document.querySelectorAll('.chk')].filter(c => c.checked).map(c => +c.value), damage: g('dn'),
    findings: rows('#rf .r', r => ({ a: r.querySelector('.f-a').value.trim(), b: r.querySelector('.f-b').value.trim() })).filter(f => f.a || f.b),
    parts: rows('#rp .r', r => ({ desc: r.querySelector('.p-d').value.trim(), qty: r.querySelector('.p-q').value.trim(), price: r.querySelector('.p-p').value.trim() })).filter(p => p.desc || p.price),
    labour: rows('#rl .r', r => ({ desc: r.querySelector('.l-d').value.trim(), amount: r.querySelector('.l-a').value.trim() })).filter(p => p.desc || p.amount),
    ...($('cmp') ? { commission: { pay: g('cmp'), pct: g('cmr'), mode: g('cmm'), manual: g('cma') } } : {}),
    approved: g('ap'), erpInvoice: g('inv'), mechanic: g('mc'), estDone: g('ec'), started: g('ws'), finished: g('wf'), qcBy: g('qc'), testDrive: g('td'), nextService: g('ns')
  };
}
async function save(job, isNew, done) {
  if (!job.vehicle.no) { toast('Enter the vehicle number first'); return }
  const btn = $('save'); btn.disabled = true;
  const { commission, ...data } = job;   // commission is stored apart, readable by admins only
  try {
    if (!isNew && !isAdmin) {
      await updateDoc(doc(db, 'jobs', job.no), { status: data.status, updated: Date.now() });
    } else if (isNew) {
      // take the next job number inside a transaction so two phones never get the same one
      job.no = await runTransaction(db, async tx => {
        const ref = doc(db, 'meta', 'counter');
        const s = await tx.get(ref);
        let n = s.exists() ? (s.data().last || 0) : 0;
        const maxSeen = jobs.reduce((m, x) => Math.max(m, parseInt(String(x.no).replace(/\D/g, ''), 10) || 0), 0);
        n = Math.max(n, maxSeen) + 1;
        tx.set(ref, { last: n });
        tx.set(doc(db, 'jobs', fmtJobNo(n)), { ...data, no: fmtJobNo(n), updated: Date.now() });
        return fmtJobNo(n);
      });
      if (isAdmin && commission) await setDoc(doc(db, 'commissions', job.no), commission);
    } else {
      data.updated = Date.now();
      await setDoc(doc(db, 'jobs', job.no), data);
      if (commission) await setDoc(doc(db, 'commissions', job.no), commission);
    }
  } catch (e) { btn.disabled = false; toast('Could not save. Check your connection.'); return }
  toast('Saved ' + job.no);
  done();
}

/* ---------- print ---------- */
function cardHTML(j, hide) {
  const c = j.customer || {}, v = j.vehicle || {};
  const dt = s => s ? esc(String(s).replace('T', ' ')) : '';
  const kv = (a, b) => `<td class="k">${a}</td><td>${b}</td>`;
  const blank = (n, span = 1) => Array.from({ length: Math.max(0, n) }, () => `<tr><td class="blank" colspan="${span}">&nbsp;</td></tr>`).join('');
  let h = `<div class="jc"><div class="hd"><img src="assets/logo.png" alt=""><div>${esc(SHOP.address)}<br>${SHOP.phones.map(esc).join('<br>')}</div></div><h2>VEHICLE JOB CARD</h2>
  <table><tr>${kv('Job card no', esc(j.no))}${kv('Date', esc(j.date))}${kv('Time in', esc(j.timeIn))}</tr></table>`;
  let n = 1;
  if (!hide) h += `<h3>${n++}. CUSTOMER</h3><table><tr>${kv('Name', esc(c.name))}</tr><tr>${kv('Phone', esc(c.phone))}</tr><tr>${kv('Address', esc(c.address))}</tr></table>`;
  h += `<h3>${n++}. VEHICLE</h3><table><tr>${kv('Vehicle no', '<b>' + esc(v.no) + '</b>')}${kv('Make / model', esc(v.make))}</tr><tr>${kv('Year', esc(v.year))}${kv('Colour', esc(v.colour))}</tr><tr>${kv('Mileage (km)', esc(v.mileage))}${kv('Fuel level', esc(v.fuel))}</tr><tr>${kv('Chassis no', esc(v.chassis))}${kv('Engine no', esc(v.engine))}</tr></table>`;
  const cm = j.complaints?.length ? j.complaints : [];
  h += `<h3>${n++}. COMPLAINT / REQUESTED WORK</h3><table>${cm.map((t, i) => `<tr><td style="width:28px">${i + 1}</td><td>${esc(t)}</td></tr>`).join('')}${blank(3 - cm.length, 2)}</table>`;
  h += `<h3>${n++}. VEHICLE CHECK AT ARRIVAL</h3><table><tr><td>${CHECKS.map((k, i) => `${(j.checks || []).includes(i) ? '&#9745;' : '&#9744;'} ${k}`).join(' &nbsp; ')}</td></tr><tr><td><b>Damage notes:</b> ${esc(j.damage) || '&nbsp;'}</td></tr></table>`;
  h += `<h3>${n++}. INSPECTION FINDINGS (MECHANIC)</h3><table><tr><th>Finding</th><th>Action needed</th></tr>${(j.findings || []).map(f => `<tr><td>${esc(f.a)}</td><td>${esc(f.b)}</td></tr>`).join('')}${Array.from({ length: Math.max(0, 3 - (j.findings || []).length) }, () => '<tr><td class="blank"></td><td></td></tr>').join('')}</table>`;
  h += `<h3>${n++}. PARTS USED</h3><table><tr><th>Part</th><th style="width:50px">Qty</th></tr>${(j.parts || []).map(p => `<tr><td>${esc(p.desc)}</td><td>${esc(p.qty)}</td></tr>`).join('')}${Array.from({ length: Math.max(0, 4 - (j.parts || []).length) }, () => '<tr><td class="blank"></td><td></td></tr>').join('')}</table>`;
  h += `<h3>${n++}. WORK DONE</h3><table>${(j.labour || []).map(p => `<tr><td>${esc(p.desc)}</td></tr>`).join('')}${blank(3 - (j.labour || []).length)}</table>`;
  h += `<h3>${n++}. ESTIMATE</h3><table><tr>${kv('Estimated total', estTotal(j) ? '<b>' + money(estTotal(j)) + '</b>' : '&nbsp;')}${kv('Customer approved', esc(j.approved || ''))}</tr><tr>${kv('ERP invoice no', esc(j.erpInvoice) || '&nbsp;')}${kv('Status', esc(j.status))}</tr></table>`;
  h += `<h3>${n++}. JOB TRACKING</h3><table><tr>${kv('Mechanic', esc(j.mechanic) || '&nbsp;')}${kv('Est. completion', dt(j.estDone) || '&nbsp;')}</tr><tr>${kv('Work started', dt(j.started) || '&nbsp;')}${kv('Work finished', dt(j.finished) || '&nbsp;')}</tr><tr>${kv('Quality check by', esc(j.qcBy) || '&nbsp;')}${kv('Test drive done', esc(j.testDrive))}</tr><tr>${kv('Next service due', esc(j.nextService) || '&nbsp;')}<td colspan="2"></td></tr></table>`;
  h += `<div class="sign"><div>${hide ? 'Mechanic signature' : 'Customer signature'}</div><div>Service manager</div><div>Date delivered</div></div></div>`;
  return h;
}
function printDialog(j) {
  modal.hidden = false;
  modal.innerHTML = `<div class="sheet-wrap" style="max-width:820px;margin:0 auto"><div class="toolbar"><label><input type="checkbox" id="hc">Hide customer details (mechanic copy)</label>
    <button class="btn acc" id="go">Print</button><button class="btn alt" id="cl">Close</button></div><div class="sheet"><div id="pv"></div></div></div>`;
  const draw = () => { $('pv').innerHTML = cardHTML(j, $('hc').checked) };
  draw();
  $('hc').onchange = draw;
  $('cl').onclick = () => { modal.hidden = true; modal.innerHTML = '' };
  $('go').onclick = () => {
    $('printArea').innerHTML = cardHTML(j, $('hc').checked);
    const img = $('printArea').querySelector('img');
    const run = () => window.print();
    if (img && !img.complete) img.onload = run; else setTimeout(run, 50);
  };
}

/* ---------- reports ---------- */
function renderReports() {
  const t = todayISO(), mo = t.slice(0, 7);
  const set = jobs.filter(j => per === 'all' || (per === 'today' ? j.date === t : String(j.date).slice(0, 7) === mo));
  const veh = new Set(set.map(j => j.vehicle?.no)).size;
  const by = s => set.filter(j => j.status === s).length;
  const done = set.filter(j => j.status === 'Completed' || j.status === 'Delivered');
  const mech = {}; set.forEach(j => { const m = j.mechanic || '(unassigned)'; mech[m] = (mech[m] || 0) + 1 });
  const waiting = jobs.filter(j => j.status === 'Waiting for parts');
  let h = `<div class="bar"><select id="per" style="max-width:220px"><option value="today" ${per === 'today' ? 'selected' : ''}>Today</option><option value="month" ${per === 'month' ? 'selected' : ''}>This month</option><option value="all" ${per === 'all' ? 'selected' : ''}>All time</option></select></div>`;
  h += `<div class="stats"><div class="stat"><b>${set.length}</b><span>Job cards</span></div><div class="stat"><b>${veh}</b><span>Vehicles</span></div><div class="stat"><b>${done.length}</b><span>Completed / delivered</span></div><div class="stat"><b style="font-size:21px">${money(done.reduce((a, j) => a + estTotal(j), 0))}</b><span>Estimate value of finished jobs</span></div></div>`;
  h += `<div class="card"><h3>By status</h3><table class="rep">${STATUS.map(s => `<tr><td><span class="pill ${sc(s)}">${s}</span></td><td>${by(s)}</td></tr>`).join('')}</table></div>`;
  h += `<div class="card"><h3>By mechanic</h3><table class="rep">${Object.entries(mech).sort((a, b) => b[1] - a[1]).map(([m, n]) => `<tr><td>${esc(m)}</td><td>${n}</td></tr>`).join('') || '<tr><td>No data</td></tr>'}</table></div>`;
  h += `<div class="card"><h3>Waiting for parts now (${waiting.length})</h3><table class="rep">${waiting.map(j => `<tr><td>${esc(j.no)}</td><td>${esc(j.vehicle?.no)}</td><td>${esc(j.customer?.name || '')} ${esc(j.customer?.phone || '')}</td></tr>`).join('') || '<tr><td>None</td></tr>'}</table></div>`;
  h += `<p style="color:var(--mute);font-size:13px">Money figures are estimates from the job cards. Real sales and payments are in the ERP.</p>`;
  app.innerHTML = h;
  $('per').onchange = e => { per = e.target.value; renderReports() };
}

/* ---------- navigation ---------- */
function go(v) {
  view = v; modal.hidden = true;
  document.querySelectorAll('nav button[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  if (v === 'list') renderList(); else renderReports();
}
document.querySelectorAll('nav button[data-v]').forEach(b => b.onclick = () => { if (b.dataset.v === 'reports' && !isAdmin) return; app.onclick = null; app.oninput = null; go(b.dataset.v) });

start();
