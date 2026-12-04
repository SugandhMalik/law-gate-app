'use strict';
const POINTS = [
  { label: 'Hostel Block', lat: 31.2536, lng: 75.7021 },
  { label: 'Campus Food Street', lat: 31.2558, lng: 75.7046 },
  { label: 'Campus Main Gate', lat: 31.2589, lng: 75.7089 },
  { label: 'Bus Stand', lat: 31.2243, lng: 75.7708 }
];
let token = localStorage.getItem('khr_token') || '';
let rider = JSON.parse(localStorage.getItem('khr_rider') || 'null');
let rloc = POINTS[0];
let photoData = '';
let camStream = null;
let seenAt = new Map();
let passedLocal = new Set();
let requestsTimer = null;
let clipState = {}; // orderId -> { data, durationSec, uploaded }

const $ = id => document.getElementById(id);
function msg(html, cls) { $('rmsg').innerHTML = html ? '<div class="' + (cls || 'toast') + '">' + html + '</div>' : ''; }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
async function api(path, opts) {
  opts = opts || {};
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const res = await fetch(path, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

/* ---------- camera for the enrolment photo ---------- */
async function startCam(videoEl) {
  if (camStream) { videoEl.srcObject = camStream; return camStream; }
  camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
  videoEl.srcObject = camStream;
  return camStream;
}
$('rgCamBtn').addEventListener('click', async () => {
  try {
    await startCam($('rgVideo'));
    $('rgVideo').classList.remove('hidden');
    $('rgSnapBtn').classList.remove('hidden');
  } catch (e) { msg('The camera could not be opened. Please allow camera access and try again.', 'err'); }
});
$('rgSnapBtn').addEventListener('click', () => {
  const v = $('rgVideo');
  const canvas = document.createElement('canvas');
  canvas.width = 320; canvas.height = 320;
  const ctx = canvas.getContext('2d');
  const side = Math.min(v.videoWidth, v.videoHeight);
  ctx.drawImage(v, (v.videoWidth - side) / 2, (v.videoHeight - side) / 2, side, side, 0, 0, 320, 320);
  photoData = canvas.toDataURL('image/jpeg', 0.72);
  $('rgPhoto').src = photoData;
  $('rgPhoto').classList.remove('hidden');
  msg('Face photo captured. You can now sign up.', 'okbox');
});
$('rgBtn').addEventListener('click', async () => {
  try {
    const d = await api('/api/rider/register', { method: 'POST', body: { name: $('rgName').value, mobile: $('rgMobile').value, studentId: $('rgSid').value, college: $('rgCollege').value, photo: photoData } });
    setSession(d);
    msg('Welcome, ' + esc(d.rider.name) + '. Your rider account is ready.', 'okbox');
  } catch (e) { msg(e.message, 'err'); }
});
$('lgBtn').addEventListener('click', async () => {
  try {
    const d = await api('/api/rider/login', { method: 'POST', body: { mobile: $('lgMobile').value } });
    setSession(d);
  } catch (e) { msg(e.message, 'err'); }
});
function setSession(d) {
  token = d.token; rider = d.rider;
  localStorage.setItem('khr_token', token);
  localStorage.setItem('khr_rider', JSON.stringify(rider));
  showMain();
}
$('logoutBtn').addEventListener('click', () => {
  token = ''; rider = null;
  localStorage.removeItem('khr_token'); localStorage.removeItem('khr_rider');
  location.reload();
});
function showMain() {
  $('authView').classList.add('hidden');
  $('mainView').classList.remove('hidden');
  $('logoutBtn').classList.remove('hidden');
  $('helloLine').textContent = 'Hello, ' + (rider ? rider.name : '');
  loadRequests();
  if (requestsTimer) clearInterval(requestsTimer);
  requestsTimer = setInterval(() => {
    if (!$('reqView').classList.contains('hidden')) loadRequests(true);
    if (!$('mineView').classList.contains('hidden')) loadMine();
  }, 5000);
}

/* ---------- tabs ---------- */
function tab(which) {
  for (const btn of ['tabReq', 'tabMine', 'tabEarn']) $(btn).classList.toggle('on', btn === which);
  $('reqView').classList.toggle('hidden', which !== 'tabReq');
  $('mineView').classList.toggle('hidden', which !== 'tabMine');
  $('earnView').classList.toggle('hidden', which !== 'tabEarn');
  if (which === 'tabMine') loadMine();
  if (which === 'tabEarn') loadEarnings();
  if (which === 'tabReq') loadRequests();
}
$('tabReq').addEventListener('click', () => tab('tabReq'));
$('tabMine').addEventListener('click', () => tab('tabMine'));
$('tabEarn').addEventListener('click', () => tab('tabEarn'));
$('riderLoc').innerHTML = POINTS.map((p, i) => '<option value="' + i + '">' + esc(p.label) + '</option>').join('');
$('riderLoc').addEventListener('change', () => { rloc = POINTS[Number($('riderLoc').value)]; loadRequests(); });

/* ---------- open requests ---------- */
async function loadRequests(quiet) {
  try {
    const d = await api('/api/rider/requests?lat=' + rloc.lat + '&lng=' + rloc.lng);
    const now = Date.now();
    for (const r of d.requests) if (!seenAt.has(r.id)) seenAt.set(r.id, now);
    const visible = d.requests.filter(r => !passedLocal.has(r.id));
    if (!visible.length) {
      $('reqView').innerHTML = '<div class="card center"><h3>No open requests right now</h3><p class="note">New food requests near your point will appear here with a 60 second window to accept.</p></div>';
      return;
    }
    $('reqView').innerHTML = visible.map(r => requestCard(r)).join('');
    wireRequestButtons();
  } catch (e) { if (!quiet) msg(e.message, 'err'); }
}
function requestCard(r) {
  const counter = r.myCounter
    ? '<div class="okbox">Your counter offer of Rs ' + r.myCounter.charge + ' is with the customer. It closes in <span class="countdown" data-exp="' + r.myCounter.expiresAt + '"></span> seconds.</div>'
    : '<div class="flex mt"><span class="small" style="font-weight:700">Ask for more:</span>' +
      '<button class="chip" data-counter="5" data-order="' + r.id + '">Plus Rs 5</button>' +
      '<button class="chip" data-counter="10" data-order="' + r.id + '">Plus Rs 10</button></div>' +
      '<p class="note mt">A counter offer goes to the customer. If he accepts it, only you get this order, at that charge. Counter offers close in 30 seconds.</p>';
  return '<div class="card">' +
    '<div class="flex-between"><h3>' + esc(r.shopName) + '</h3><span class="tag tag-blue">' + r.itemsCount + ' items</span></div>' +
    '<div class="meta">' + esc(r.shopArea) + ' · ' + r.distanceToShopKm + ' km from you</div>' +
    '<div class="meta">Drop at: <strong>' + esc(r.dropArea) + '</strong> · trip of about ' + r.tripKm + ' km</div>' +
    '<div class="meta">Order value at the shop: <strong>Rs ' + r.orderValue + '</strong>, paid by you at the counter</div>' +
    '<div class="mt"><div class="small" style="font-weight:700">Delivery charge for you</div><div class="big-charge">Rs ' + r.deliveryCharge + '</div></div>' +
    '<p class="note">Accept within <span class="countdown" data-window="' + r.id + '">60</span> seconds, or this request moves on.</p>' +
    counter +
    '<div class="flex mt"><button class="btn btn-green" data-accept="' + r.id + '" style="flex:1">Accept this request</button>' +
    '<button class="btn btn-ghost" data-pass="' + r.id + '" style="flex:1">Pass</button></div></div>';
}
function wireRequestButtons() {
  document.querySelectorAll('[data-accept]').forEach(b => b.addEventListener('click', async () => {
    try {
      await api('/api/rider/orders/' + b.dataset.accept + '/accept', { method: 'POST', body: {} });
      msg('Request accepted. It is locked to you now. Go to My deliveries for the pickup steps.', 'okbox');
      tab('tabMine');
    } catch (e) { msg(e.message, 'err'); loadRequests(); }
  }));
  document.querySelectorAll('[data-pass]').forEach(b => b.addEventListener('click', async () => {
    passedLocal.add(b.dataset.pass);
    try { await api('/api/rider/orders/' + b.dataset.pass + '/pass', { method: 'POST', body: {} }); } catch (e) { /* the card hides either way */ }
    loadRequests();
  }));
  document.querySelectorAll('[data-counter]').forEach(b => b.addEventListener('click', async () => {
    try {
      const d = await api('/api/rider/orders/' + b.dataset.order + '/counter', { method: 'POST', body: { extra: Number(b.dataset.counter) } });
      msg('Counter offer of Rs ' + d.counter.charge + ' sent to the customer. It closes in 30 seconds.', 'okbox');
      loadRequests();
    } catch (e) { msg(e.message, 'err'); }
  }));
}
/* countdown ticker for accept windows and counter expiry */
setInterval(() => {
  document.querySelectorAll('[data-window]').forEach(el => {
    const id = el.dataset.window;
    const start = seenAt.get(id);
    if (!start) return;
    const left = 60 - Math.floor((Date.now() - start) / 1000);
    el.textContent = Math.max(0, left);
    if (left <= 0 && !passedLocal.has(id)) {
      passedLocal.add(id);
      api('/api/rider/orders/' + id + '/pass', { method: 'POST', body: {} }).catch(() => {});
      loadRequests(true);
    }
  });
  document.querySelectorAll('[data-exp]').forEach(el => {
    el.textContent = Math.max(0, Math.ceil((Number(el.dataset.exp) - Date.now()) / 1000));
  });
}, 250);

/* ---------- my deliveries ---------- */
async function loadMine() {
  try {
    const d = await api('/api/rider/mine');
    if (!d.orders.length) { $('mineView').innerHTML = '<div class="card center"><h3>No deliveries yet</h3><p class="note">Orders you accept will appear here.</p></div>'; return; }
    $('mineView').innerHTML = d.orders.map(o => mineCard(o)).join('');
    wireMineButtons();
  } catch (e) { msg(e.message, 'err'); }
}
function mineCard(o) {
  let html = '<div class="card"><div class="flex-between"><h3>' + o.num + ' · ' + esc(o.shopName) + '</h3><span class="tag tag-blue">' + esc(o.stage) + '</span></div>' +
    '<div class="meta">' + esc(o.shopArea) + ' to ' + esc(o.dropArea || o.dropText) + '</div>' +
    o.items.map(i => '<div class="bill-row"><span>' + esc(i.name) + ' × ' + i.qty + '</span><span>Rs ' + i.lineTotal + '</span></div>').join('') +
    '<div class="bill-row"><span>Order value</span><span>Rs ' + o.orderValue + '</span></div>' +
    '<div class="bill-row"><span>Your delivery charge</span><span>Rs ' + o.deliveryCharge + '</span></div>';
  if (o.stage === 'Rider accepted') {
    const status = o.clipStatus || 'none';
    if (status === 'approved') {
      html += '<div class="okbox"><strong>Live verification approved by the Check Centre.</strong> You can confirm the amount you paid and pick up now.</div>';
    } else if (status === 'pending') {
      html += '<div class="warn-box"><strong>Your live clip is with the Check Centre.</strong> A person there checks it against your enrolment photo. Pickup opens as soon as it is approved. This page refreshes on its own.</div>';
    } else {
      if (status === 'rejected') {
        html += '<div class="warn-box"><strong>The Check Centre did not approve your last clip.</strong> Please record a fresh live clip of 3 to 4 seconds, facing the camera in good light.</div>';
      } else {
        html += '<div class="warn-box"><strong>Pickup is locked by live verification.</strong> Record a fresh live clip of 3 to 4 seconds here at the shop. The Check Centre then checks it, and only after approval can you pick up.</div>';
      }
      html += '<video id="clipVideo-' + o.id + '" class="cam hidden" autoplay playsinline muted></video>' +
        '<video id="clipPrev-' + o.id + '" class="cam hidden" controls playsinline></video>' +
        '<div class="flex mt"><button class="btn btn-ghost btn-small" data-clip-cam="' + o.id + '">Start camera</button>' +
        '<button class="btn btn-small hidden" data-clip-rec="' + o.id + '" style="width:auto">Record live clip</button>' +
        '<span class="countdown" id="clipTime-' + o.id + '"></span></div>' +
        '<p class="note mt" id="clipNote-' + o.id + '">No clip recorded yet for this order.</p>';
    }
    html += '<div class="field"><label>Amount you paid at the shop, in rupees</label><input type="number" id="paid-' + o.id + '" value="' + o.orderValue + '" min="1"></div>' +
      '<button class="btn btn-green" data-pickup="' + o.id + '"' + (status === 'approved' ? '' : ' disabled') + '>Confirm amount and mark picked up</button>' +
      '<button class="btn btn-danger mt" data-drop="' + o.id + '">Drop this request</button>';
  }
  if (o.stage === 'Picked up') {
    html += '<p class="note">Amount paid by you at the shop: Rs ' + o.amountPaidByRider + '. On delivery, ask the customer for the delivery code shown on his screen and enter it here.</p>' +
      '<div class="loc-live"><strong>Live location.</strong> <span id="locState-' + o.id + '">' + (shareTimers[o.id] ? 'Your live location is being shared with the customer until delivery.' : 'Your location is not being shared right now.') + '</span>' +
      '<div class="flex mt"><button class="btn btn-small" data-shareloc="' + o.id + '" style="width:auto">' + (shareTimers[o.id] ? 'Stop sharing my live location' : 'Start sharing my live location') + '</button></div></div>' +
      '<div class="field"><label>Delivery code from the customer</label><input type="tel" maxlength="4" id="code-' + o.id + '" placeholder="4 digit code"></div>' +
      '<button class="btn btn-green" data-deliver="' + o.id + '">Enter code and complete delivery</button>';
  }
  if (o.stage === 'Delivered') {
    html += '<div class="okbox">Delivered. Your settlement of Rs ' + ((o.amountPaidByRider || 0) + o.deliveryCharge) + ' is now payable. See My earnings.</div>';
  }
  html += '</div>';
  return html;
}
const shareTimers = {};
async function pushLocation(orderId) {
  const send = (lat, lng) => api('/api/rider/orders/' + orderId + '/location', { method: 'POST', body: { lat, lng } }).catch(() => {});
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      pos => send(pos.coords.latitude, pos.coords.longitude),
      () => send(rloc.lat, rloc.lng),
      { timeout: 6000 }
    );
  } else {
    await send(rloc.lat, rloc.lng);
  }
}
function toggleShareLoc(orderId, btn) {
  const stateEl = $('locState-' + orderId);
  if (shareTimers[orderId]) {
    clearInterval(shareTimers[orderId]);
    delete shareTimers[orderId];
    if (stateEl) stateEl.textContent = 'Your location is not being shared right now.';
    if (btn) btn.textContent = 'Start sharing my live location';
    return;
  }
  pushLocation(orderId);
  shareTimers[orderId] = setInterval(() => pushLocation(orderId), 8000);
  if (stateEl) stateEl.textContent = 'Your live location is being shared with the customer until delivery.';
  if (btn) btn.textContent = 'Stop sharing my live location';
}
let recorder = null, recordChunks = [], recordStart = 0, recordOrderId = null, recordTimer = null;
function wireMineButtons() {
  document.querySelectorAll('[data-clip-cam]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.clipCam;
    try {
      await startCam($('clipVideo-' + id));
      $('clipVideo-' + id).classList.remove('hidden');
      document.querySelector('[data-clip-rec="' + id + '"]').classList.remove('hidden');
    } catch (e) { msg('The camera could not be opened. Please allow camera access and try again.', 'err'); }
  }));
  document.querySelectorAll('[data-clip-rec]').forEach(b => b.addEventListener('click', () => toggleRecord(b.dataset.clipRec)));
  document.querySelectorAll('[data-pickup]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.pickup;
    try {
      await api('/api/rider/orders/' + id + '/pickup', { method: 'POST', body: { amountPaid: Number($('paid-' + id).value) } });
      msg('Picked up. Deliver the food and enter the customer code to complete.', 'okbox');
      loadMine();
    } catch (e) { msg(e.message, 'err'); }
  }));
  document.querySelectorAll('[data-deliver]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.deliver;
    try {
      await api('/api/rider/orders/' + id + '/deliver', { method: 'POST', body: { code: $('code-' + id).value } });
      msg('Delivery complete. Your settlement is now payable.', 'okbox');
      loadMine();
    } catch (e) { msg(e.message, 'err'); }
  }));
  document.querySelectorAll('[data-shareloc]').forEach(b => b.addEventListener('click', () => toggleShareLoc(b.dataset.shareloc, b)));
  document.querySelectorAll('[data-drop]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.drop;
    try {
      await api('/api/rider/orders/' + id + '/drop', { method: 'POST', body: {} });
      seenAt.delete(id); passedLocal.delete(id);
      msg('Request dropped. It has gone back to the open list.', 'okbox');
      loadMine();
    } catch (e) { msg(e.message, 'err'); }
  }));
}
async function toggleRecord(orderId) {
  if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
  const video = $('clipVideo-' + orderId);
  if (!camStream) { msg('Start the camera first.', 'err'); return; }
  const mime = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  recorder = new MediaRecorder(camStream, mime ? { mimeType: mime, videoBitsPerSecond: 400000 } : { videoBitsPerSecond: 400000 });
  recordChunks = [];
  recordOrderId = orderId;
  recorder.ondataavailable = e => { if (e.data.size) recordChunks.push(e.data); };
  recorder.onstop = async () => {
    clearInterval(recordTimer);
    const dur = (Date.now() - recordStart) / 1000;
    const blob = new Blob(recordChunks, { type: recorder.mimeType || 'video/webm' });
    const btn = document.querySelector('[data-clip-rec="' + recordOrderId + '"]');
    if (btn) btn.textContent = 'Record live clip';
    $('clipTime-' + recordOrderId).textContent = '';
    if (dur < 2.8) {
      $('clipNote-' + recordOrderId).textContent = 'That clip was too short. Please record a full clip of 3 to 4 seconds.';
      return;
    }
    const dataUrl = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
    const prev = $('clipPrev-' + recordOrderId);
    prev.src = dataUrl; prev.classList.remove('hidden');
    try {
      await api('/api/rider/orders/' + recordOrderId + '/clip', { method: 'POST', body: { clip: dataUrl, durationSec: Math.round(dur * 10) / 10 } });
      clipState[recordOrderId] = { uploaded: true };
      msg('Live clip sent. The Check Centre will check it, and pickup opens once it is approved.', 'okbox');
      loadMine();
    } catch (e) { msg(e.message, 'err'); }
  };
  recorder.start(250);
  recordStart = Date.now();
  const btn = document.querySelector('[data-clip-rec="' + orderId + '"]');
  if (btn) btn.textContent = 'Recording, tap to stop after 3 seconds';
  recordTimer = setInterval(() => {
    const el = (Date.now() - recordStart) / 1000;
    $('clipTime-' + orderId).textContent = el.toFixed(1) + ' s';
    if (el >= 4) recorder.stop();
  }, 100);
}

/* ---------- earnings ---------- */
async function loadEarnings() {
  try {
    const d = await api('/api/rider/ledger');
    if (!d.entries.length) { $('earnView').innerHTML = '<div class="card center"><h3>No earnings yet</h3><p class="note">Your settlements will appear here after your first delivery.</p></div>'; return; }
    const sum = s => d.entries.filter(e => e.state === s).reduce((a, e) => a + e.totalPayable, 0);
    $('earnView').innerHTML = '<div class="grid">' +
      '<div class="stat"><div class="num">Rs ' + sum('pending') + '</div><div class="lbl">Pending, delivery not confirmed yet</div></div>' +
      '<div class="stat"><div class="num">Rs ' + sum('payable') + '</div><div class="lbl">Payable to you</div></div>' +
      '<div class="stat"><div class="num">Rs ' + sum('settled') + '</div><div class="lbl">Settled</div></div></div>' +
      d.entries.map(e => '<div class="card"><div class="flex-between"><strong>' + e.orderNum + '</strong><span class="tag ' + (e.state === 'settled' ? '' : e.state === 'payable' ? 'tag-blue' : 'tag-grey') + '">' + e.state + '</span></div>' +
        '<div class="bill-row"><span>Amount you paid at the shop</span><span>Rs ' + e.amountFronted + '</span></div>' +
        '<div class="bill-row"><span>Delivery charge</span><span>Rs ' + e.deliveryCharge + '</span></div>' +
        '<div class="bill-row total"><span>Total</span><span>Rs ' + e.totalPayable + '</span></div></div>').join('');
  } catch (e) { msg(e.message, 'err'); }
}

/* ---------- boot ---------- */
if (token && rider) showMain();
