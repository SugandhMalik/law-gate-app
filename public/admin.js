'use strict';
let atoken = localStorage.getItem('kha_token') || '';
const $ = id => document.getElementById(id);
function msg(html, cls) { $('amsg').innerHTML = html ? '<div class="' + (cls || 'toast') + '">' + html + '</div>' : ''; }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
async function api(path, opts) {
  opts = opts || {};
  const headers = { 'Content-Type': 'application/json' };
  if (atoken) headers['Authorization'] = 'Bearer ' + atoken;
  const res = await fetch(path, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
$('aLoginBtn').addEventListener('click', async () => {
  try {
    const d = await api('/api/admin/login', { method: 'POST', body: { pin: $('aPin').value } });
    atoken = d.token; localStorage.setItem('kha_token', atoken);
    showMain();
  } catch (e) { msg(e.message, 'err'); }
});
$('aLogout').addEventListener('click', () => { atoken = ''; localStorage.removeItem('kha_token'); location.reload(); });
function showMain() {
  $('aLoginCard').classList.add('hidden');
  $('aMain').classList.remove('hidden');
  $('aLogout').classList.remove('hidden');
  loadDash(); loadApprovals(); loadRests(); loadOrders(); loadPool(); loadSubs(); loadRiders();
}
document.querySelectorAll('[data-atab]').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('[data-atab]').forEach(x => x.classList.toggle('on', x === b));
  const map = { dash: 'aDash', approvals: 'aApprovals', rests: 'aRests', orders: 'aOrders', pool: 'aPool', subs: 'aSubs', riders: 'aRiders' };
  for (const [k, v] of Object.entries(map)) $(v).classList.toggle('hidden', k !== b.dataset.atab);
  if (b.dataset.atab === 'dash') loadDash();
  if (b.dataset.atab === 'orders') loadOrders();
  if (b.dataset.atab === 'riders') loadRiders();
}));

/* ---------- dashboard ---------- */
async function loadDash() {
  try {
    const d = await api('/api/admin/overview');
    $('aDash').innerHTML = '<div class="grid">' +
      stat(d.restaurantsLive, 'Restaurants live') + stat(d.restaurantsPending, 'Waiting for approval') +
      stat(d.restaurantsPaused, 'Restaurants paused') + stat(d.ordersToday, 'Orders today') +
      stat('Rs ' + d.foodSalesToday, 'Food sales today') + stat(d.ridersRegistered, 'Student riders signed up') +
      stat(d.customersTotal, 'Customers') + stat('Rs ' + d.pool.spentMonth, 'Discount pool spent this month') +
      stat('Rs ' + Math.max(0, d.pool.remaining), 'Discount pool remaining') +
      stat(d.subscription.enabled ? 'On' : 'Off', 'Restaurant subscription, future option') +
      '</div>' +
      '<div class="card"><h3>How money works in this phase</h3><p class="note">Customers pay online and the platform holds the money in the model. For restaurant delivery, the held money is released to the restaurant on delivery. For student delivery partners, the partner pays the shop from his own pocket, and on the customer code confirmation his settlement of the order amount plus the delivery charge becomes payable here. Restaurants pay no subscription in this phase.</p></div>';
  } catch (e) { msg(e.message, 'err'); }
}
function stat(num, lbl) { return '<div class="stat"><div class="num">' + num + '</div><div class="lbl">' + lbl + '</div></div>'; }

/* ---------- approvals and restaurants ---------- */
let allRests = [];
async function loadApprovals() { await loadRestsData(); renderApprovals(); }
async function loadRests() { await loadRestsData(); renderRests(); }
async function loadRestsData() {
  const d = await api('/api/admin/restaurants');
  allRests = d.restaurants;
}
function restDetail(r) {
  return '<div class="meta">Owner: ' + esc(r.ownerName || '') + ' · ' + esc(r.ownerPhone || '') + '</div>' +
    '<div class="meta">Area: ' + esc(r.area) + ' · Point: ' + r.lat + ', ' + r.lng + '</div>' +
    '<div class="meta">Cuisines: ' + esc((r.cuisines || []).join(', ')) + (r.pureVeg ? ' · Pure veg' : '') + ' · Rs ' + r.costForTwo + ' for two</div>' +
    '<div class="meta">FSSAI: ' + esc(r.fssai || 'Not given') + ' · GSTIN: ' + esc(r.gstin || 'Not given') + '</div>' +
    '<div class="meta">Menu items: ' + (r.menu ? r.menu.length : 0) + ' · Ratings: ' + r.ratingCount + (r.ratingCount >= 50 ? ' · Average ' + r.ratingAvg : ' · Rating hidden until 50') + '</div>' +
    '<div class="meta">Delivery mode: ' + (r.deliveryMode === 'own' ? 'Own delivery person' : 'Platform riders') + ' · Subscription: free, the subscription is switched off</div>' +
    (r.note ? '<div class="meta">Note: ' + esc(r.note) + '</div>' : '');
}
function renderApprovals() {
  const pending = allRests.filter(r => r.status === 'pending');
  $('aApprovals').innerHTML = '<h3 class="mt">Waiting for your check</h3>' +
    (pending.length ? '' : '<div class="card"><p class="note">No restaurant is waiting right now.</p></div>') +
    pending.map(r => '<div class="card"><div class="flex-between"><h3>' + esc(r.name) + '</h3><span class="tag tag-blue">Pending</span></div>' +
      '<div class="meta">' + esc(r.tagline || '') + '</div>' + restDetail(r) +
      '<p class="note mt">Checklist: licence copy seen, menu prices include GST, photos checked, location pin correct.</p>' +
      '<div class="field"><label>Note for this restaurant</label><input type="text" id="note-' + r.id + '" placeholder="Approval note or correction needed"></div>' +
      '<div class="flex mt"><button class="btn btn-green btn-small" data-approve="' + r.id + '">Approve and push live</button>' +
      '<button class="btn btn-ghost btn-small" data-sendback="' + r.id + '">Send back with note</button>' +
      '<button class="btn btn-danger btn-small" data-reject="' + r.id + '">Reject</button></div></div>').join('');
  wireRestActions('aApprovals');
}
function renderRests() {
  $('aRests').innerHTML = '<h3 class="mt">All restaurants</h3>' + allRests.map(r =>
    '<div class="card"><div class="flex-between"><h3>' + esc(r.name) + '</h3><span class="tag ' + (r.status === 'live' ? '' : r.status === 'pending' ? 'tag-blue' : 'tag-grey') + '">' + esc(r.status) + '</span></div>' +
    restDetail(r) +
    '<div class="flex mt">' +
    (r.status === 'live' ? '<button class="btn btn-ghost btn-small" data-pause="' + r.id + '">Pause listing</button>' : '') +
    (r.status === 'paused' || r.status === 'rejected' ? '<button class="btn btn-green btn-small" data-activate="' + r.id + '">Make live</button>' : '') +
    '</div></div>').join('');
  wireRestActions('aRests');
}
function wireRestActions(rootId) {
  const root = $(rootId);
  root.querySelectorAll('[data-approve]').forEach(b => b.addEventListener('click', () => restAction(b.dataset.approve, 'approve')));
  root.querySelectorAll('[data-reject]').forEach(b => b.addEventListener('click', () => restAction(b.dataset.reject, 'reject')));
  root.querySelectorAll('[data-sendback]').forEach(b => b.addEventListener('click', () => restAction(b.dataset.sendback, 'sendback')));
  root.querySelectorAll('[data-pause]').forEach(b => b.addEventListener('click', () => restAction(b.dataset.pause, 'pause')));
  root.querySelectorAll('[data-activate]').forEach(b => b.addEventListener('click', () => restAction(b.dataset.activate, 'activate')));
}
async function restAction(id, action) {
  try {
    const noteEl = $('note-' + id);
    await api('/api/admin/restaurants/' + id + '/' + action, { method: 'POST', body: { note: noteEl ? noteEl.value : '' } });
    msg('Done. The restaurant list is updated.', 'okbox');
    loadApprovals(); loadRests(); loadDash();
  } catch (e) { msg(e.message, 'err'); }
}

/* ---------- orders ---------- */
const NEXT_STAGE = { 'Placed': 'Accepted', 'Accepted': 'Preparing', 'Preparing': 'Ready', 'Ready': 'Picked up', 'Picked up': 'On the way', 'On the way': 'Delivered' };
async function loadOrders() {
  try {
    const d = await api('/api/admin/orders');
    if (!d.orders.length) { $('aOrders').innerHTML = '<div class="card"><p class="note">No orders yet.</p></div>'; return; }
    $('aOrders').innerHTML = '<h3 class="mt">All orders</h3>' + d.orders.map(o =>
      '<div class="card"><div class="flex-between"><h3>' + o.num + ' · ' + esc(o.restaurantName) + '</h3><span class="tag ' + (o.type === 'rider' ? 'tag-blue' : 'tag-grey') + '">' + (o.type === 'rider' ? 'Student partner' : 'Restaurant delivery') + '</span></div>' +
      '<div class="meta">Stage: <strong>' + esc(o.stage) + '</strong> · Customer: ' + esc(o.customerName) + ' (' + esc(o.customerMobile) + ') · Drop: ' + esc(o.addressArea) + '</div>' +
      o.items.map(i => '<div class="bill-row"><span>' + esc(i.name) + ' × ' + i.qty + '</span><span>Rs ' + i.lineTotal + '</span></div>').join('') +
      '<div class="bill-row"><span>Food total</span><span>Rs ' + o.foodTotal + '</span></div>' +
      '<div class="bill-row"><span>Delivery paid by customer</span><span>Rs ' + o.deliveryCustomer + '</span></div>' +
      (o.discount ? '<div class="bill-row"><span>First order offer</span><span>Rs 30 off</span></div>' : '') +
      '<div class="bill-row total"><span>Customer total</span><span>Rs ' + o.grandTotal + '</span></div>' +
      '<div class="meta">Payment: ' + (o.paymentMethod === 'online' ? 'Online' : 'Cash on delivery') + ' · State: ' + esc(o.paymentState) + '</div>' +
      (o.riderName ? '<div class="meta">Delivery partner: ' + esc(o.riderName) + (o.amountPaidByRider ? ' · Paid at shop: Rs ' + o.amountPaidByRider : '') + '</div>' : '') +
      (o.hasClip ? '<div class="mt"><div class="meta">Live verification clip: <strong>' + esc(o.clipStatus || 'pending') + '</strong></div><button class="btn btn-ghost btn-small" data-clip="' + o.id + '">View live verification clip</button>' +
        (o.clipStatus === 'pending' && o.stage === 'Rider accepted' ? ' <button class="btn btn-green btn-small" data-clip-approve="' + o.id + '">Approve clip, open pickup</button> <button class="btn btn-danger btn-small" data-clip-reject="' + o.id + '">Reject clip</button>' : '') +
        '<div id="clipbox-' + o.id + '"></div></div>' : '') +
      (o.type === 'own' && NEXT_STAGE[o.stage] ? '<div class="flex mt"><button class="btn btn-small" data-advance="' + o.id + '" data-stage="' + NEXT_STAGE[o.stage] + '" style="width:auto">Move to ' + NEXT_STAGE[o.stage] + '</button>' +
        (o.stage === 'Placed' ? '<button class="btn btn-danger btn-small" data-decline="' + o.id + '">Decline order</button>' : '') + '</div>' : '') +
      '</div>').join('');
    $('aOrders').querySelectorAll('[data-advance]').forEach(b => b.addEventListener('click', async () => {
      try { await api('/api/admin/orders/' + b.dataset.advance + '/advance', { method: 'POST', body: { stage: b.dataset.stage } }); loadOrders(); loadDash(); }
      catch (e) { msg(e.message, 'err'); }
    }));
    $('aOrders').querySelectorAll('[data-decline]').forEach(b => b.addEventListener('click', async () => {
      try { await api('/api/admin/orders/' + b.dataset.decline + '/advance', { method: 'POST', body: { stage: 'Declined' } }); loadOrders(); }
      catch (e) { msg(e.message, 'err'); }
    }));
    $('aOrders').querySelectorAll('[data-clip-approve]').forEach(b => b.addEventListener('click', async () => {
      try { await api('/api/admin/orders/' + b.dataset.clipApprove + '/clip-review', { method: 'POST', body: { decision: 'approved' } }); msg('Clip approved. Pickup is open for the delivery partner.', 'okbox'); loadOrders(); }
      catch (e) { msg(e.message, 'err'); }
    }));
    $('aOrders').querySelectorAll('[data-clip-reject]').forEach(b => b.addEventListener('click', async () => {
      try { await api('/api/admin/orders/' + b.dataset.clipReject + '/clip-review', { method: 'POST', body: { decision: 'rejected' } }); msg('Clip rejected. The delivery partner must record a fresh clip.', 'okbox'); loadOrders(); }
      catch (e) { msg(e.message, 'err'); }
    }));
    $('aOrders').querySelectorAll('[data-clip]').forEach(b => b.addEventListener('click', async () => {
      try {
        const d = await api('/api/admin/orders/' + b.dataset.clip + '/clip');
        $('clipbox-' + b.dataset.clip).innerHTML = '<video class="cam mt" controls playsinline src="' + d.clip + '"></video><p class="note">Live verification clip recorded by ' + esc(d.riderName || 'the delivery partner') + ' before pickup. In this phase the Check Centre team matches it with the enrolment photo by eye. Automatic face matching is a later step.</p>';
      } catch (e) { msg(e.message, 'err'); }
    }));
  } catch (e) { msg(e.message, 'err'); }
}

/* ---------- discount pool ---------- */
async function loadPool() {
  try {
    const d = await api('/api/admin/pool');
    const p = d.pool;
    $('aPool').innerHTML = '<div class="card"><h3>First order discount pool</h3>' +
      '<p class="note">Every new customer gets Rs 30 off the first order, once per mobile number, drawn from this pool. When the pool ends, the offer stops by itself.</p>' +
      '<div class="field"><label>Offer switch</label><label class="switch"><input type="checkbox" id="poolOn" ' + (p.on ? 'checked' : '') + '><span class="slider"></span></label> <span class="small">' + (p.on ? 'On' : 'Off') + '</span></div>' +
      '<div class="field"><label>Total pool cap, in rupees</label><input type="number" id="poolCap" value="' + p.cap + '"></div>' +
      '<div class="field"><label>Monthly cap, in rupees</label><input type="number" id="poolMonth" value="' + p.monthlyCap + '"></div>' +
      '<p class="note">Spent in total: Rs ' + p.spentTotal + '. Spent this month: Rs ' + p.spentMonth + '. Remaining this month: Rs ' + Math.max(0, Math.min(p.cap - p.spentTotal, p.monthlyCap - p.spentMonth)) + '.</p>' +
      '<button class="btn btn-small" id="poolSave" style="width:auto">Save pool settings</button></div>';
    $('poolSave').addEventListener('click', async () => {
      try {
        await api('/api/admin/pool', { method: 'POST', body: { on: $('poolOn').checked, cap: Number($('poolCap').value), monthlyCap: Number($('poolMonth').value) } });
        msg('Pool settings saved.', 'okbox'); loadPool(); loadDash();
      } catch (e) { msg(e.message, 'err'); }
    });
  } catch (e) { msg(e.message, 'err'); }
}

/* ---------- subscriptions, the future option ---------- */
async function loadSubs() {
  try {
    const d = await api('/api/admin/subscription');
    const s = d.subscription;
    $('aSubs').innerHTML = '<div class="card"><h3>Restaurant subscription <span class="tag tag-blue">Future option</span></h3>' +
      '<div class="warn-box"><strong>This module is switched off.</strong> Restaurants are not connecting yet, so joining, listing and ordering are fully free. Nothing anywhere in the platform is blocked by this setting. It is kept ready here for the day Sam decides to switch it on.</div>' +
      '<div class="field"><label>Subscription switch</label><label class="switch"><input type="checkbox" id="subOn" ' + (s.enabled ? 'checked' : '') + '><span class="slider"></span></label> <span class="small">' + (s.enabled ? 'On' : 'Off') + '</span></div>' +
      '<div class="field"><label>Plan amount per month, in rupees</label><input type="number" id="subAmt" value="' + s.amount + '"></div>' +
      '<div class="field"><label>Grace days after a due date</label><input type="number" id="subGrace" value="' + s.graceDays + '"></div>' +
      '<p class="note">' + esc(s.note || '') + ' Even if this switch is turned on here, this phase only records the setting. Charging and pausing listings for non payment are future steps and are not built yet.</p>' +
      '<button class="btn btn-small" id="subSave" style="width:auto">Save subscription settings</button></div>';
    $('subSave').addEventListener('click', async () => {
      try {
        await api('/api/admin/subscription', { method: 'POST', body: { enabled: $('subOn').checked, amount: Number($('subAmt').value), graceDays: Number($('subGrace').value) } });
        msg('Subscription settings saved. Nothing is blocked by them in this phase.', 'okbox'); loadSubs(); loadDash();
      } catch (e) { msg(e.message, 'err'); }
    });
  } catch (e) { msg(e.message, 'err'); }
}

/* ---------- riders and money ---------- */
async function loadRiders() {
  try {
    const riders = (await api('/api/admin/riders')).riders;
    const ledger = (await api('/api/admin/ledger')).entries;
    if (!riders.length) { $('aRiders').innerHTML = '<div class="card"><p class="note">No student riders have signed up yet.</p></div>'; return; }
    $('aRiders').innerHTML = '<h3 class="mt">Student riders and their settlements</h3><p class="note">Test mode. These are model amounts only, no real money moves in this phase.</p>' +
      riders.map(r => {
        const mine = ledger.filter(l => l.riderId === r.id);
        const totals = st => mine.filter(l => l.state === st).reduce((a, l) => a + l.totalPayable, 0);
        return '<div class="card"><div class="flex" style="align-items:flex-start"><img class="enrol" src="' + r.photo + '" alt="Enrolment photo of ' + esc(r.name) + '">' +
          '<div><h3>' + esc(r.name) + '</h3><div class="meta">' + esc(r.mobile) + ' · Student ID: ' + esc(r.studentId || 'Not given') + ' · ' + esc(r.college || '') + '</div>' +
          '<div class="meta">Pending Rs ' + totals('pending') + ' · Payable Rs ' + totals('payable') + ' · Settled Rs ' + totals('settled') + '</div></div></div>' +
          (mine.length ? '<table class="mt"><tr><th>Order</th><th>Paid at shop</th><th>Delivery charge</th><th>Total</th><th>State</th><th></th></tr>' +
            mine.map(l => '<tr><td>' + l.orderNum + '</td><td>Rs ' + l.amountFronted + '</td><td>Rs ' + l.deliveryCharge + '</td><td>Rs ' + l.totalPayable + '</td><td>' + l.state + '</td>' +
              '<td>' + (l.state === 'payable' ? '<button class="btn btn-green btn-small" data-settle="' + l.id + '">Mark settled</button>' : '') + '</td></tr>').join('') + '</table>'
            : '<p class="note mt">No deliveries yet.</p>') +
          '</div>';
      }).join('');
    $('aRiders').querySelectorAll('[data-settle]').forEach(b => b.addEventListener('click', async () => {
      try { await api('/api/admin/ledger/' + b.dataset.settle + '/settle', { method: 'POST', body: {} }); msg('Marked settled in the model ledger.', 'okbox'); loadRiders(); }
      catch (e) { msg(e.message, 'err'); }
    }));
  } catch (e) { msg(e.message, 'err'); }
}

if (atoken) showMain();
