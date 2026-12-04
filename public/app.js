'use strict';
const POINTS = [
  { label: 'Hostel Block', lat: 31.2536, lng: 75.7021 },
  { label: 'Campus Food Street', lat: 31.2558, lng: 75.7046 },
  { label: 'Campus Main Gate', lat: 31.2589, lng: 75.7089 },
  { label: 'Bus Stand', lat: 31.2243, lng: 75.7708 }
];
let token = localStorage.getItem('kh_token') || '';
let me = null;
let loc = JSON.parse(localStorage.getItem('kh_loc') || 'null') || POINTS[0];
let cards = [];
let cart = { restaurantId: null, items: {} };
let currentRest = null;
let activeCuisine = '';
let vegOnly = false;
let ordersTimer = null;

const $ = id => document.getElementById(id);
function msg(html, cls) { $('msg').innerHTML = html ? '<div class="' + (cls || 'toast') + '">' + html + '</div>' : ''; }
async function api(path, opts) {
  opts = opts || {};
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const res = await fetch(path, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function cartCount() { return Object.values(cart.items).reduce((s, q) => s + q, 0); }
function cartTotal() {
  if (!currentRest) return 0;
  return Object.entries(cart.items).reduce((s, [id, q]) => {
    const d = currentRest.menu.find(m => m.id === id);
    return s + (d ? d.price * q : 0);
  }, 0);
}
function show(view) {
  for (const v of ['homeView', 'restView', 'cartView', 'ordersView', 'profileView', 'settingView']) $(v).classList.toggle('hidden', v !== view);
  window.scrollTo(0, 0);
  if (view !== 'ordersView' && ordersTimer) { clearInterval(ordersTimer); ordersTimer = null; }
  const navFor = { homeView: 'menu', restView: 'menu', cartView: 'menu', ordersView: 'profile', profileView: 'profile', settingView: 'setting' };
  document.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === navFor[view]));
}

/* ---------- bottom navigation ---------- */
document.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => {
  const target = b.dataset.nav;
  if (target === 'location') {
    show('homeView');
    const card = $('locCard');
    if (card) { card.scrollIntoView({ behavior: 'smooth' }); card.style.outline = '2px solid var(--blue)'; setTimeout(() => { card.style.outline = ''; }, 1600); }
    document.querySelectorAll('[data-nav]').forEach(x => x.classList.toggle('on', x.dataset.nav === 'location'));
  } else if (target === 'menu') {
    loadHome();
  } else if (target === 'profile') {
    renderProfile();
  } else if (target === 'setting') {
    renderSettings();
  }
}));
function renderProfile() {
  show('profileView');
  if (!token || !me) {
    $('profileView').innerHTML = '<div class="card center"><h3>Your profile</h3><p class="note">You are not logged in yet. Log in with your mobile number to see your addresses and offers.</p><button class="btn mt" id="pfLoginBtn">Log in</button></div>';
    $('pfLoginBtn').addEventListener('click', () => { show('homeView'); $('loginCard').classList.remove('hidden'); window.scrollTo(0, 0); });
    return;
  }
  const c = me.customer;
  const addrs = (c.addresses || []).map(a => '<div class="bill-row"><span>' + esc(a.label) + '</span><span>' + esc(a.text) + '</span></div>').join('');
  $('profileView').innerHTML = '<div class="card"><h3>' + esc(c.name) + '</h3>' +
    '<div class="meta">Mobile: ' + esc(c.mobile) + '</div>' +
    '<p class="note mt">First order offer: ' + (me.discount && me.discount.ok ? 'Rs 30 off is ready for your first order.' : esc(me.discount ? me.discount.reason : 'Not available right now.')) + '</p></div>' +
    '<div class="card"><h3>Saved addresses</h3>' + (addrs || '<p class="note">No saved address yet. Your first order address can be saved at checkout.</p>') + '</div>' +
    '<div class="card"><button class="btn" id="pfOrdersBtn">See my orders</button>' +
    '<button class="btn btn-danger mt" id="pfLogoutBtn">Log out</button></div>';
  $('pfOrdersBtn').addEventListener('click', loadOrders);
  $('pfLogoutBtn').addEventListener('click', () => {
    token = ''; localStorage.removeItem('kh_token'); me = null;
    $('loginBtn').textContent = 'Log in';
    msg('You are logged out.', 'okbox');
    loadHome();
  });
}
function renderSettings() {
  show('settingView');
  $('settingView').innerHTML = '<div class="card"><h3>Setting</h3>' +
    '<div class="field"><label>Your delivery point</label><select id="setLocSel">' +
    POINTS.map((p, i) => '<option value="' + i + '"' + (p.label === loc.label ? ' selected' : '') + '>' + esc(p.label) + '</option>').join('') +
    '</select></div>' +
    '<p class="note">Restaurants within 3 km of this point are shown to you.</p></div>' +
    '<div class="card"><h3>More in the app</h3>' +
    '<p class="note"><a href="/rider">Become a student delivery partner</a></p>' +
    '<p class="note mt"><a href="/join">Join as a restaurant</a>. Joining and listing are free.</p>' +
    '<p class="note mt"><a href="/admin">Check Centre</a>, for Sam only.</p></div>' +
    '<div class="card"><h3>How it works</h3><p class="note">You order from a restaurant near you and pay online. The platform holds your money and releases it only after delivery is confirmed. With a student delivery partner, you set the delivery charge, it is split between you and the restaurant, and the partner gets the full amount after delivering with your code.</p></div>';
  $('setLocSel').addEventListener('change', () => {
    loc = POINTS[Number($('setLocSel').value)];
    localStorage.setItem('kh_loc', JSON.stringify(loc));
    $('locSelect').value = $('setLocSel').value;
    $('locLine').textContent = 'Deliver to: ' + loc.label;
    msg('Your delivery point is now ' + esc(loc.label) + '.', 'okbox');
  });
}

/* ---------- location ---------- */
function initLoc() {
  $('locSelect').innerHTML = POINTS.map((p, i) => '<option value="' + i + '">' + esc(p.label) + '</option>').join('');
  const idx = POINTS.findIndex(p => p.label === loc.label);
  $('locSelect').value = idx >= 0 ? idx : 0;
  $('locLine').textContent = 'Deliver to: ' + loc.label;
  $('locSelect').addEventListener('change', () => {
    loc = POINTS[Number($('locSelect').value)];
    localStorage.setItem('kh_loc', JSON.stringify(loc));
    $('locLine').textContent = 'Deliver to: ' + loc.label;
    loadHome();
  });
  $('geoBtn').addEventListener('click', () => {
    if (!navigator.geolocation) return msg('This browser cannot share your location. Please choose a point instead.', 'err');
    navigator.geolocation.getCurrentPosition(pos => {
      loc = { label: 'My current location', lat: pos.coords.latitude, lng: pos.coords.longitude };
      localStorage.setItem('kh_loc', JSON.stringify(loc));
      $('locLine').textContent = 'Deliver to: My current location';
      loadHome();
    }, () => msg('Location was not shared. Please choose a point instead.', 'err'));
  });
}

/* ---------- login ---------- */
async function refreshMe() {
  if (!token) { me = null; $('loginBtn').textContent = 'Log in'; return; }
  try {
    const d = await api('/api/customer/me');
    me = d;
    $('loginBtn').textContent = d.customer.name.split(' ')[0];
  } catch (e) { token = ''; localStorage.removeItem('kh_token'); me = null; }
}
$('loginBtn').addEventListener('click', () => {
  if (token) { msg('You are logged in as ' + esc(me ? me.customer.name : '') + ' on ' + esc(me ? me.customer.mobile : '') + '.'); return; }
  $('loginCard').classList.toggle('hidden');
});
$('liSend').addEventListener('click', async () => {
  try {
    const d = await api('/api/customer/login', { method: 'POST', body: { mobile: $('liMobile').value, name: $('liName').value } });
    $('otpBox').classList.remove('hidden');
    $('otpNote').textContent = d.note + ' Your code is ' + d.demoOtp + '.';
  } catch (e) { msg(e.message, 'err'); }
});
$('liVerify').addEventListener('click', async () => {
  try {
    const d = await api('/api/customer/verify', { method: 'POST', body: { mobile: $('liMobile').value, otp: $('liOtp').value } });
    token = d.token; localStorage.setItem('kh_token', token);
    $('loginCard').classList.add('hidden');
    await refreshMe();
    msg('Welcome, ' + esc(d.customer.name) + '. You are logged in.', 'okbox');
  } catch (e) { msg(e.message, 'err'); }
});

/* ---------- home and listing ---------- */
async function loadHome() {
  show('homeView');
  if (!$('restList').innerHTML) $('restList').innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>';
  try {
    const d = await api('/api/restaurants?lat=' + loc.lat + '&lng=' + loc.lng);
    cards = d.restaurants;
    renderCuisines();
    renderList();
  } catch (e) { msg(e.message, 'err'); }
}
function renderCuisines() {
  const set = new Set();
  cards.forEach(c => c.cuisines.forEach(x => set.add(x)));
  $('cuisineChips').innerHTML = Array.from(set).map(c =>
    '<button class="chip' + (activeCuisine === c ? ' on' : '') + '" data-cuisine="' + esc(c) + '">' + esc(c) + '</button>').join('');
  document.querySelectorAll('[data-cuisine]').forEach(b => b.addEventListener('click', () => {
    activeCuisine = activeCuisine === b.dataset.cuisine ? '' : b.dataset.cuisine;
    renderCuisines(); renderList();
  }));
}
function renderList() {
  const q = $('searchBox').value.trim().toLowerCase();
  const sort = $('sortSel').value;
  let list = cards.slice();
  let filtered = false;
  if (q) { list = list.filter(c => c.name.toLowerCase().includes(q) || c.cuisines.join(' ').toLowerCase().includes(q)); filtered = true; }
  if (vegOnly) { list = list.filter(c => c.pureVeg); filtered = true; }
  if (activeCuisine) { list = list.filter(c => c.cuisines.includes(activeCuisine)); filtered = true; }
  if (sort === 'rating') list.sort((a, b) => (b.ratingAvg || 0) - (a.ratingAvg || 0));
  else if (sort === 'costLow') list.sort((a, b) => a.costForTwo - b.costForTwo);
  else if (sort === 'costHigh') list.sort((a, b) => b.costForTwo - a.costForTwo);
  else if (sort === 'time') list.sort((a, b) => a.deliveryMinutes - b.deliveryMinutes);
  else if (filtered) list.sort((a, b) => a.distanceKm - b.distanceKm);
  if (!list.length) {
    $('restList').innerHTML = '<div class="card center"><h3>No restaurant within 3 km</h3><p class="note">Nothing is open near this point right now. Try another location point above.</p></div>';
    return;
  }
  $('restList').innerHTML = list.map(c =>
    '<div class="rest-card" data-rest="' + c.id + '">' +
    (c.image ? '<img class="rest-hero" src="' + esc(c.image) + '" alt="' + esc(c.name) + '" loading="lazy">' : '') +
    '<div class="rest-body"><div class="rest-head"><div class="rest-name">' + esc(c.name) + ' ' + (c.isNew ? '<span class="tag">New</span>' : '') + '</div>' +
    (c.showRating ? '<span class="rating-pill">' + c.ratingAvg + ' (' + c.ratingCount + ')</span>' : '') + '</div>' +
    '<div class="meta">' + esc(c.tagline) + '</div>' +
    '<div class="meta">' + esc(c.cuisines.join(', ')) + (c.pureVeg ? ' · Pure veg' : '') + '</div>' +
    '<div class="meta">' + c.distanceKm + ' km away · about ' + c.deliveryMinutes + ' min · Rs ' + c.costForTwo + ' for two</div>' +
    '<div class="badge-line"><span class="split-badge">' + esc(c.deliveryBadge) + '. The restaurant pays the other half.</span></div>' +
    '</div></div>').join('');
  document.querySelectorAll('[data-rest]').forEach(el => el.addEventListener('click', () => openRestaurant(el.dataset.rest)));
}
$('searchBox').addEventListener('input', renderList);
$('sortSel').addEventListener('change', renderList);
$('vegChip').addEventListener('click', () => { vegOnly = !vegOnly; $('vegChip').classList.toggle('on', vegOnly); renderList(); });
$('ordersBtn').addEventListener('click', loadOrders);

/* ---------- restaurant page ---------- */
async function openRestaurant(id) {
  try {
    const d = await api('/api/restaurants/' + id + '?lat=' + loc.lat + '&lng=' + loc.lng);
    if (cart.restaurantId && cart.restaurantId !== id && cartCount() > 0) {
      if (!confirm('Your cart has items from another restaurant. Start a fresh cart here?')) return;
      cart = { restaurantId: id, items: {} };
    }
    if (cart.restaurantId !== id) cart = { restaurantId: id, items: cart.restaurantId === id ? cart.items : {} };
    currentRest = d;
    renderRestaurant();
    show('restView');
  } catch (e) { msg(e.message, 'err'); }
}
function renderRestaurant() {
  const r = currentRest;
  const cats = [];
  r.menu.forEach(m => { if (!cats.includes(m.category)) cats.push(m.category); });
  let html = '<button class="btn btn-ghost btn-small" id="backBtn">Back to restaurants</button>' +
    (r.image ? '<img class="rest-hero" style="border-radius:16px;margin-top:12px" src="' + esc(r.image) + '" alt="' + esc(r.name) + '">' : '') +
    '<div class="card"><div class="rest-head"><div class="rest-name" style="font-size:20px">' + esc(r.name) + ' ' + (r.isNew ? '<span class="tag">New</span>' : '') + '</div>' +
    (r.ratingAvg ? '<span class="rating-pill">' + r.ratingAvg + ' (' + r.ratingCount + ')</span>' : '') + '</div>' +
    '<div class="meta">' + esc(r.tagline) + '</div><div class="meta">' + esc(r.area) + '</div>' +
    '<div class="meta">' + esc(r.cuisines.join(', ')) + (r.pureVeg ? ' · Pure veg' : '') + ' · ' + r.distanceKm + ' km · about ' + r.deliveryMinutes + ' min</div>' +
    '<div class="meta">FSSAI licence: ' + esc(r.fssai) + '</div>' +
    '<p class="note mt"><strong>Prices include GST.</strong> The price you see is the price you pay.</p>' +
    '<div class="badge-line"><span class="split-badge">Delivery Rs 50. You pay Rs 25. The restaurant pays Rs 25.</span></div>' +
    '<p class="note mt">You can also choose a student delivery partner at checkout and set your own delivery charge.</p>' +
    (r.suggestionLearnedFrom ? '<p class="note mt">The delivery charge suggestion at checkout is learned from ' + r.suggestionLearnedFrom + ' completed partner deliveries from this restaurant.</p>' : '') +
    '</div>';
  for (const cat of cats) {
    html += '<div class="menu-cat">' + esc(cat) + '</div>';
    for (const m of r.menu.filter(x => x.category === cat)) {
      const q = cart.items[m.id] || 0;
      html += '<div class="dish"><div class="dish-info"><div class="nm"><span class="veg-mark' + (m.veg ? '' : ' nonveg') + '"></span>' + esc(m.name) + '</div><div class="pr">Rs ' + m.price + '</div></div>' +
        (m.img ? '<img class="dish-img" src="' + esc(m.img) + '" alt="' + esc(m.name) + '" loading="lazy">' : '') +
        '<div class="stepper"><button data-dec="' + m.id + '">−</button><span class="qty">' + q + '</span><button data-inc="' + m.id + '">+</button></div></div>';
    }
  }
  $('restView').innerHTML = html;
  $('backBtn').addEventListener('click', loadHome);
  document.querySelectorAll('[data-inc]').forEach(b => b.addEventListener('click', () => { cart.items[b.dataset.inc] = (cart.items[b.dataset.inc] || 0) + 1; renderRestaurant(); updateCartBar(); }));
  document.querySelectorAll('[data-dec]').forEach(b => b.addEventListener('click', () => { const id = b.dataset.dec; cart.items[id] = Math.max(0, (cart.items[id] || 0) - 1); if (!cart.items[id]) delete cart.items[id]; renderRestaurant(); updateCartBar(); }));
  updateCartBar();
}
function updateCartBar() {
  const n = cartCount();
  $('cartBar').style.display = n > 0 && currentRest ? 'block' : 'none';
  if (n > 0) $('cartBarText').textContent = n + ' item' + (n > 1 ? 's' : '') + ' · Rs ' + cartTotal();
}
$('cartBarBtn').addEventListener('click', renderCart);

/* ---------- cart and checkout ---------- */
function renderCart() {
  if (!currentRest || cartCount() === 0) { msg('Your cart is empty.', 'err'); return; }
  const r = currentRest;
  const food = cartTotal();
  const saved = (me && me.customer.addresses) || [];
  let html = '<button class="btn btn-ghost btn-small" id="backToRest">Back to menu</button><div class="card"><h3>Your cart</h3>';
  for (const [id, q] of Object.entries(cart.items)) {
    const d = r.menu.find(m => m.id === id);
    if (!d) continue;
    html += '<div class="bill-row"><span>' + esc(d.name) + ' × ' + q + '</span><span>Rs ' + (d.price * q) + '</span></div>';
  }
  html += '</div><div class="card"><h3>Delivery address</h3>';
  if (saved.length) {
    html += '<div class="field"><label>Saved addresses</label><select id="addrSel">' +
      saved.map((a, i) => '<option value="' + i + '">' + esc(a.label) + ': ' + esc(a.text) + '</option>').join('') +
      '<option value="new">Add a new address</option></select></div>';
  }
  html += '<div id="addrForm">' +
    '<div class="field"><label>Full address</label><textarea id="addrText" rows="2" placeholder="Room, block, street, landmark"></textarea></div>' +
    '<div class="field"><label>Area point</label><select id="addrPoint">' + POINTS.map((p, i) => '<option value="' + i + '">' + esc(p.label) + '</option>').join('') + '</select></div>' +
    '<div class="field"><label>Area name</label><input id="addrArea" type="text" placeholder="Example: Hostel Block"></div>' +
    '<label class="small"><input type="checkbox" id="addrSave" checked> Save this address</label></div>';
  html += '</div><div class="card"><h3>How should this reach you?</h3>' +
    '<div class="field"><label><input type="radio" name="dtype" value="own" checked> Restaurant delivery. Delivery Rs 50, you pay Rs 25 and the restaurant pays Rs 25.</label></div>' +
    '<div class="field"><label><input type="radio" name="dtype" value="rider"> Student delivery partner. You set the delivery charge. The charge is split between you and the restaurant, and the delivery partner gets the full amount. Your request goes to student delivery partners near the restaurant, and the first one who accepts takes it.</label></div>' +
    '<div id="riderBox" class="hidden">' +
    '<div class="field"><label>Your delivery charge, in rupees</label><input id="riderCharge" type="number" min="10" max="300" value="' + (r.suggestedRiderCharge || 40) + '"></div>' +
    '<p class="note">For this trip, a delivery charge of about Rs ' + (r.suggestedRiderCharge || 40) + ' is common. This is guidance only. The charge is fully your decision, and a higher charge is more likely to be accepted quickly.</p>' +
    '<div class="rule-box"><strong>Please read this before you pay.</strong> You can cancel this request and get your money back only until a delivery partner accepts it. The moment a delivery partner accepts, no money comes back if you cancel. If a delivery partner accepts and later drops the request himself, your request goes back to the open list and the cancel option returns.</div>' +
    '<p class="note">The delivery partner pays the restaurant from his own pocket and gets the order amount plus the full delivery charge after you confirm delivery with your code.</p></div>' +
    '<div id="ownBox"><p class="note">Payment for restaurant delivery can be online now, or cash when the food reaches you.</p></div>' +
    '</div>';
  html += '<div class="card"><h3>Bill</h3><div id="billBox"></div>' +
    '<div class="field"><label>Payment</label><select id="paySel"><option value="online">Pay online now (test mode, no real money moves)</option><option value="cod" id="codOpt">Cash on delivery</option></select></div>' +
    '<p class="note">When you pay online, the platform holds your money. It is released only after your delivery is confirmed.</p>' +
    '<button class="btn btn-green mt" id="placeBtn">Place order</button></div>';
  $('cartView').innerHTML = html;
  show('cartView');
  $('cartBar').style.display = 'none';
  $('backToRest').addEventListener('click', () => { show('restView'); updateCartBar(); });
  const addrSel = $('addrSel');
  if (addrSel) {
    if (addrSel.value !== 'new') $('addrForm').classList.add('hidden');
    addrSel.addEventListener('change', () => { $('addrForm').classList.toggle('hidden', addrSel.value !== 'new'); });
  }
  document.querySelectorAll('[name="dtype"]').forEach(radio => radio.addEventListener('change', syncDeliveryType));
  $('paySel').addEventListener('change', renderBill);
  $('riderCharge').addEventListener('input', renderBill);
  $('placeBtn').addEventListener('click', placeOrder);
  syncDeliveryType();
}
function deliveryType() { const el = document.querySelector('[name="dtype"]:checked'); return el ? el.value : 'own'; }
function syncDeliveryType() {
  const t = deliveryType();
  $('riderBox').classList.toggle('hidden', t !== 'rider');
  $('ownBox').classList.toggle('hidden', t === 'rider');
  if (t === 'rider') { $('paySel').value = 'online'; $('codOpt').disabled = true; } else { $('codOpt').disabled = false; }
  renderBill();
}
function discountNow() {
  return me && me.discount && me.discount.ok ? 30 : 0;
}
function renderBill() {
  const food = cartTotal();
  const t = deliveryType();
  const disc = discountNow();
  let rows = '<div class="bill-row"><span>Food total</span><span>Rs ' + food + '</span></div>';
  let total;
  if (t === 'rider') {
    const ch = Math.max(0, parseInt($('riderCharge').value, 10) || 0);
    const custHalf = Math.ceil(ch / 2);
    const restHalf = ch - custHalf;
    rows += '<div class="bill-row"><span>Delivery, your share of Rs ' + ch + '</span><span>Rs ' + custHalf + '</span></div>';
    rows += '<p class="note mt">Delivery Rs ' + ch + ': you pay Rs ' + custHalf + ', the restaurant pays Rs ' + restHalf + ', the rider gets Rs ' + ch + '.</p>';
    total = food + custHalf;
  } else {
    rows += '<div class="bill-row"><span>Delivery, your half of Rs 50</span><span>Rs 25</span></div>';
    total = food + 25;
  }
  if (disc) { rows += '<div class="bill-row"><span>First order offer</span><span>Rs 30 off</span></div>'; total -= disc; }
  rows += '<div class="bill-row total"><span>To pay</span><span>Rs ' + total + '</span></div>';
  if (disc) rows += '<p class="note mt">The first order offer of Rs 30 is applied from the platform pool.</p>';
  $('billBox').innerHTML = rows;
}
async function placeOrder() {
  if (!token) { $('loginCard').classList.remove('hidden'); window.scrollTo(0, 0); msg('Please log in first so we can place your order.', 'err'); return; }
  let address;
  const addrSel = $('addrSel');
  if (addrSel && addrSel.value !== 'new') {
    const a = me.customer.addresses[Number(addrSel.value)];
    address = { label: a.label, text: a.text, area: a.area, lat: a.lat, lng: a.lng };
  } else {
    const pt = POINTS[Number($('addrPoint').value)];
    address = { label: 'Home', text: $('addrText').value, area: $('addrArea').value || pt.label, lat: pt.lat, lng: pt.lng };
    if ($('addrSave').checked) {
      try { await api('/api/customer/addresses', { method: 'POST', body: { address } }); await refreshMe(); } catch (e) { /* saving is optional */ }
    }
  }
  const t = deliveryType();
  try {
    const d = await api('/api/orders', {
      method: 'POST',
      body: {
        restaurantId: currentRest.id,
        items: Object.entries(cart.items).map(([id, qty]) => ({ id, qty })),
        address, deliveryType: t,
        riderCharge: t === 'rider' ? parseInt($('riderCharge').value, 10) : undefined,
        paymentMethod: $('paySel').value
      }
    });
    cart = { restaurantId: null, items: {} };
    await refreshMe();
    msg('Order placed. Your order number is ' + d.order.num + '.', 'okbox');
    loadOrders(d.order.id);
  } catch (e) { msg(e.message, 'err'); }
}

/* ---------- orders and tracking ---------- */
const OWN_STEPS = ['Placed', 'Accepted', 'Preparing', 'Ready', 'Picked up', 'On the way', 'Delivered'];
const RIDER_STEPS = ['Request sent', 'Looking for a rider', 'Rider accepted', 'Picked up', 'Delivered'];
async function loadOrders(focusId) {
  if (!token) { $('loginCard').classList.remove('hidden'); window.scrollTo(0, 0); msg('Please log in to see your orders.', 'err'); return; }
  show('ordersView');
  const render = async () => {
    try {
      const d = await api('/api/orders/mine');
      if (!d.orders.length) { $('ordersView').innerHTML = '<div class="card center"><h3>No orders yet</h3><p class="note">Your orders will appear here.</p></div>'; return; }
      $('ordersView').innerHTML = d.orders.map(o => orderHtml(o)).join('');
      wireOrderButtons(d.orders);
    } catch (e) { msg(e.message, 'err'); }
  };
  await render();
  if (ordersTimer) clearInterval(ordersTimer);
  ordersTimer = setInterval(render, 5000);
}
function stepsHtml(o) {
  if (o.stage === 'Cancelled') return '<p class="note"><span class="tag tag-red">Cancelled</span> This order was cancelled.</p>';
  if (o.stage === 'Declined') return '<p class="note"><span class="tag tag-red">Declined</span> The restaurant could not take this order.</p>';
  const steps = o.type === 'rider' ? RIDER_STEPS : OWN_STEPS;
  const current = o.type === 'rider'
    ? (o.stage === 'Looking for a rider' ? 1 : o.stage === 'Rider accepted' ? 2 : o.stage === 'Picked up' ? 3 : o.stage === 'Delivered' ? 4 : 1)
    : OWN_STEPS.indexOf(o.stage);
  return '<ul class="steps">' + steps.map((s, i) =>
    '<li class="' + (i < current ? 'done' : i === current ? 'now' : '') + '">' + s + '</li>').join('') + '</ul>';
}
function orderHtml(o) {
  let html = '<div class="card"><div class="flex-between"><h3>Order ' + o.num + '</h3><span class="tag ' + (o.type === 'rider' ? 'tag-blue' : 'tag-grey') + '">' + (o.type === 'rider' ? 'Student delivery partner' : 'Restaurant delivery') + '</span></div>' +
    '<div class="meta">' + esc(o.restaurantName) + ' · ' + new Date(o.createdAt).toLocaleString() + '</div>' +
    o.items.map(i => '<div class="bill-row"><span>' + esc(i.name) + ' × ' + i.qty + '</span><span>Rs ' + i.lineTotal + '</span></div>').join('') +
    '<div class="bill-row"><span>Delivery</span><span>Rs ' + o.deliveryCustomer + '</span></div>' +
    (o.type === 'rider' ? '<p class="note">Delivery Rs ' + o.deliveryTotal + ': you pay Rs ' + o.deliveryCustomer + ', the restaurant pays Rs ' + o.deliveryRestaurant + ', the rider gets Rs ' + o.deliveryTotal + '.</p>' : '') +
    (o.discount ? '<div class="bill-row"><span>First order offer</span><span>Rs 30 off</span></div>' : '') +
    '<div class="bill-row total"><span>Paid total</span><span>Rs ' + o.grandTotal + '</span></div>' +
    '<p class="note">Payment: ' + (o.paymentMethod === 'online' ? 'Paid online' : 'Cash on delivery') + '. State: ' + esc(o.paymentState) + '.</p>' +
    '<p class="note">Deliver to: ' + esc(o.addressText) + (o.addressArea ? ' (' + esc(o.addressArea) + ')' : '') + '</p>' +
    stepsHtml(o);
  if (o.type === 'rider' && o.stage !== 'Delivered' && o.stage !== 'Cancelled') {
    if (o.stage === 'Looking for a rider') {
      html += '<p class="note">Your request is open to student delivery partners near the restaurant. The first one who accepts takes it.</p>' +
        '<div class="loc-live"><div class="small">Time waiting for a delivery partner</div><div class="wait-timer" data-waiting="' + o.createdAt + '">0:00</div>' +
        '<div class="warn-box hidden" data-suggest="' + o.id + '" data-created="' + o.createdAt + '"><strong>No delivery partner has accepted in this minute.</strong> Raising the delivery charge by Rs 5 often gets a faster acceptance. The new charge would be Rs ' + (o.deliveryTotal + 5) + ', split between you and the restaurant, and the partner gets the full Rs ' + (o.deliveryTotal + 5) + '.' +
        '<div class="flex mt"><button class="btn btn-green btn-small" data-increase="' + o.id + '">Raise my charge by Rs 5</button></div></div></div>';
      for (const c of o.counters) {
        html += '<div class="warn-box"><strong>Counter offer.</strong> ' + esc(c.riderName) + ' asks for a delivery charge of Rs ' + c.charge + ' instead of Rs ' + o.deliveryTotal + '. The charge is split between you and the restaurant, and the delivery partner gets the full Rs ' + c.charge + '. This offer closes in <span class="countdown" data-exp="' + c.expiresAt + '"></span> seconds. If you accept, only this delivery partner gets your order, at Rs ' + c.charge + '.' +
          '<div class="flex mt"><button class="btn btn-green btn-small" data-counter-accept="' + c.id + '" data-order="' + o.id + '">Accept at Rs ' + c.charge + '</button>' +
          '<button class="btn btn-ghost btn-small" data-counter-decline="' + c.id + '" data-order="' + o.id + '">Decline</button></div></div>';
      }
    }
    if (o.riderName) html += '<p class="note">Your delivery partner is <strong>' + esc(o.riderName) + '</strong>.</p>';
    if (o.stage === 'Picked up') {
      if (o.riderLat != null && o.riderLng != null) {
        const km = havKm(o.riderLat, o.riderLng, o.dropLat, o.dropLng);
        const age = o.riderLocAt ? Math.max(0, Math.round((Date.now() - o.riderLocAt) / 1000)) : null;
        html += '<div class="loc-live"><strong>Live location.</strong> Your delivery partner is about ' + km + ' km from your drop point' + (age != null ? ', updated ' + age + ' seconds ago' : '') + '. He is on the way with your food.</div>';
      } else {
        html += '<p class="note">Your delivery partner has picked up your order. His live location will appear here as soon as he starts sharing it.</p>';
      }
    }
    if (o.stage === 'Rider accepted' || o.stage === 'Picked up') {
      html += '<div class="code-box"><div class="small">Show this delivery code to your delivery partner</div><div class="code">' + o.deliveryCode + '</div><div class="small">He enters this code to complete your delivery.</div></div>';
    }
    if (o.canCancel) {
      html += '<div class="rule-box">You can still cancel and get your money back, because no delivery partner has accepted yet.</div>' +
        '<button class="btn btn-danger" data-cancel="' + o.id + '">Cancel and refund my money</button>';
    } else if (o.stage === 'Rider accepted' || o.stage === 'Picked up') {
      html += '<div class="warn-box">A delivery partner has accepted this request, so cancellation and refund are now closed.</div>';
    }
  }
  if (o.type === 'own' && (o.stage === 'Picked up' || o.stage === 'On the way')) {
    html += '<button class="btn btn-green" data-confirm="' + o.id + '">Confirm delivery</button>';
  }
  if (o.type === 'own' && o.canCancel) {
    html += '<button class="btn btn-danger mt" data-cancel="' + o.id + '">Cancel this order</button>';
  }
  html += '</div>';
  return html;
}
function havKm(lat1, lng1, lat2, lng2) {
  const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
}
const suggestSeen = {};
/* waiting timers and the one minute raise suggestion cycle */
setInterval(() => {
  document.querySelectorAll('[data-waiting]').forEach(el => {
    const secs = Math.max(0, Math.floor((Date.now() - Number(el.dataset.waiting)) / 1000));
    el.textContent = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
  });
  document.querySelectorAll('[data-suggest]').forEach(el => {
    const cycle = Math.floor((Date.now() - Number(el.dataset.created)) / 60000);
    const showIt = cycle >= 1 && cycle > (suggestSeen[el.dataset.suggest] || 0);
    el.classList.toggle('hidden', !showIt);
  });
}, 1000);
function wireOrderButtons(orders) {
  document.querySelectorAll('[data-increase]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.increase;
    suggestSeen[id] = Math.floor((Date.now() - Number(b.closest('[data-suggest]').dataset.created)) / 60000);
    try {
      const d = await api('/api/orders/' + id + '/increase', { method: 'POST', body: {} });
      msg('Your delivery charge is now Rs ' + d.order.deliveryTotal + '. Your share is Rs ' + d.order.deliveryCustomer + '.', 'okbox');
      loadOrders();
    } catch (e) { msg(e.message, 'err'); }
  }));
  document.querySelectorAll('[data-cancel]').forEach(b => b.addEventListener('click', async () => {
    try { await api('/api/orders/' + b.dataset.cancel + '/cancel', { method: 'POST', body: {} }); msg('Order cancelled. Your held money is released back.', 'okbox'); loadOrders(); }
    catch (e) { msg(e.message, 'err'); }
  }));
  document.querySelectorAll('[data-confirm]').forEach(b => b.addEventListener('click', async () => {
    try { await api('/api/orders/' + b.dataset.confirm + '/confirm-delivery', { method: 'POST', body: {} }); msg('Delivery confirmed. Thank you.', 'okbox'); loadOrders(); }
    catch (e) { msg(e.message, 'err'); }
  }));
  document.querySelectorAll('[data-counter-accept]').forEach(b => b.addEventListener('click', async () => {
    try { await api('/api/orders/' + b.dataset.order + '/counter', { method: 'POST', body: { counterId: b.dataset.counterAccept, accept: true } }); msg('Counter offer accepted. Your delivery partner is locked in.', 'okbox'); loadOrders(); }
    catch (e) { msg(e.message, 'err'); }
  }));
  document.querySelectorAll('[data-counter-decline]').forEach(b => b.addEventListener('click', async () => {
    try { await api('/api/orders/' + b.dataset.order + '/counter', { method: 'POST', body: { counterId: b.dataset.counterDecline, accept: false } }); loadOrders(); }
    catch (e) { msg(e.message, 'err'); }
  }));
  document.querySelectorAll('[data-exp]').forEach(el => {
    const tick = () => { el.textContent = Math.max(0, Math.ceil((Number(el.dataset.exp) - Date.now()) / 1000)); };
    tick(); setInterval(tick, 500);
  });
}

/* ---------- boot ---------- */
initLoc();
refreshMe().then(loadHome);
