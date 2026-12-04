'use strict';
/*
 * Khavora, Phase 1 local build.
 * One Node server, no dependencies, JSON file state.
 * Three front ends served from public:
 *   /         customer web app
 *   /rider    student rider app
 *   /admin    the Check Centre (Sam only)
 * Money in this build is modelled only. No real payment moves.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '3200', 10);
const STATE_FILE = process.env.KHAVORA_STATE_FILE || path.join(__dirname, 'data', 'state.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const RADIUS_KM = 3;
const DELIVERY_TOTAL = 50;          // own delivery mode: full delivery charge
const CUSTOMER_DELIVERY_HALF = 25;  // own delivery mode: customer pays half
const FIRST_ORDER_DISCOUNT = 30;
const ADMIN_PIN = process.env.KHAVORA_ADMIN_PIN || '1234';

/* ---------------- small helpers ---------------- */
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function newId(prefix) { return prefix + crypto.randomBytes(5).toString('hex'); }
function newToken() { return crypto.randomBytes(24).toString('hex'); }
function nowMs() { return Date.now(); }
function monthKey() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}
function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function validLatLng(lat, lng) {
  return typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) &&
    Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}
function cleanMobile(v) {
  const m = String(v || '').replace(/\D/g, '');
  return m.length >= 10 ? m.slice(-10) : '';
}
function money(n) { return Math.round(Number(n) || 0); }

/* ---------------- seed data ---------------- */
function desiMenu() {
  // The real Desi And Delicious menu, carried over from the live Desi app.
  // Prices on Khavora are shown GST inclusive, the price seen is the price paid.
  const rows = [
    ['masala-dosa', 'Masala Dosa', 'South Indian', 120, true],
    ['idli-sambar', 'Idli Sambar (4 pc)', 'South Indian', 80, true],
    ['medu-vada', 'Medu Vada', 'South Indian', 70, true],
    ['onion-uttapam', 'Onion Uttapam', 'South Indian', 110, true],
    ['desi-ghee-thali', 'Desi Ghee Thali', 'Evening Thali', 199, true],
    ['deluxe-thali', 'Deluxe Thali', 'Evening Thali', 249, true],
    ['paneer-thali', 'Paneer Thali', 'Evening Thali', 229, true],
    ['veg-biryani', 'Veg Biryani', 'All Day', 149, true],
    ['dal-tadka', 'Dal Tadka', 'All Day', 130, true],
    ['jeera-rice', 'Jeera Rice', 'All Day', 110, true],
    ['gulab-jamun', 'Gulab Jamun (2 pc)', 'All Day', 50, true],
    ['butter-roti', 'Butter Roti', 'Breads', 15, true],
    ['masala-chaas', 'Masala Chaas', 'Drinks', 40, true],
    ['tea', 'Tea', 'Drinks', 25, true],
    ['coffee', 'Coffee', 'Drinks', 30, true]
  ];
  return rows.map(r => ({ id: r[0], name: r[1], category: r[2], price: r[3], veg: r[4], on: true, img: '/images/dish-' + r[0] + '.jpg' }));
}
function seedState() {
  const restaurants = [
    {
      id: 'rest-desi', name: 'Desi And Delicious', tagline: '100 percent pure veg, multi cuisine',
      area: 'Campus Food Street', lat: 31.2553, lng: 75.7039, image: '/images/rest-desi.jpg',
      cuisines: ['South Indian', 'North Indian', 'Thali'], pureVeg: true,
      costForTwo: 300, baseMinutes: 25, status: 'pending',
      ownerName: 'Shinu', ownerPhone: '7508141971', fssai: 'Licence copy held by Sam',
      gstin: 'Given at onboarding', deliveryMode: 'own',
      ratingAvg: 0, ratingCount: 0, appliedAt: nowMs(), note: 'First restaurant on the platform. Seeded from the live Desi And Delicious app.',
      menu: desiMenu()
    },
    {
      id: 'rest-sharma', name: 'Sharma Vaishno Dhaba', tagline: 'Ghar jaisa khana, din bhar',
      area: 'Near Campus Main Gate', lat: 31.2492, lng: 75.6988, image: '/images/rest-sharma.jpg',
      cuisines: ['North Indian', 'Chinese'], pureVeg: true,
      costForTwo: 400, baseMinutes: 30, status: 'live',
      ownerName: 'Demo owner', ownerPhone: '9812345670', fssai: 'Licence copy held by Sam',
      gstin: 'Given at onboarding', deliveryMode: 'own',
      ratingAvg: 4.3, ratingCount: 132, appliedAt: nowMs(), note: 'Demo listing so the rating rule can be seen working.',
      menu: [
        { id: 'sh-dal-makhani', img: '/images/dish-sh-dal-makhani.jpg', name: 'Dal Makhani', category: 'Main Course', price: 180, veg: true, on: true },
        { id: 'sh-shahi-paneer', img: '/images/dish-sh-shahi-paneer.jpg', name: 'Shahi Paneer', category: 'Main Course', price: 220, veg: true, on: true },
        { id: 'sh-veg-noodles', img: '/images/dish-sh-veg-noodles.jpg', name: 'Veg Hakka Noodles', category: 'Chinese', price: 150, veg: true, on: true },
        { id: 'sh-manchurian', img: '/images/dish-sh-manchurian.jpg', name: 'Veg Manchurian', category: 'Chinese', price: 160, veg: true, on: true },
        { id: 'sh-butter-naan', img: '/images/dish-sh-butter-naan.jpg', name: 'Butter Naan', category: 'Breads', price: 40, veg: true, on: true },
        { id: 'sh-lassi', img: '/images/dish-sh-lassi.jpg', name: 'Sweet Lassi', category: 'Drinks', price: 60, veg: true, on: true }
      ]
    },
    {
      id: 'rest-campus-rolls', name: 'Campus Rolls And More', tagline: 'Rolls, momos and quick bites',
      area: 'Campus Market', lat: 31.2612, lng: 75.7112, image: '/images/rest-campus-rolls.jpg',
      cuisines: ['Fast Food', 'Rolls', 'Momos'], pureVeg: false,
      costForTwo: 250, baseMinutes: 18, status: 'live',
      ownerName: 'Demo owner', ownerPhone: '9812345671', fssai: 'Licence copy held by Sam',
      gstin: 'Given at onboarding', deliveryMode: 'own',
      ratingAvg: 4.6, ratingCount: 18, appliedAt: nowMs(), note: 'Demo listing with few ratings, so it carries the New tag.',
      menu: [
        { id: 'cr-paneer-roll', img: '/images/dish-cr-paneer-roll.jpg', name: 'Paneer Tikka Roll', category: 'Rolls', price: 130, veg: true, on: true },
        { id: 'cr-chicken-roll', img: '/images/dish-cr-chicken-roll.jpg', name: 'Chicken Roll', category: 'Rolls', price: 160, veg: false, on: true },
        { id: 'cr-veg-momos', img: '/images/dish-cr-veg-momos.jpg', name: 'Veg Steam Momos (8 pc)', category: 'Momos', price: 110, veg: true, on: true },
        { id: 'cr-chicken-momos', img: '/images/dish-cr-chicken-momos.jpg', name: 'Chicken Momos (8 pc)', category: 'Momos', price: 150, veg: false, on: true },
        { id: 'cr-cold-drink', img: '/images/dish-cr-cold-drink.jpg', name: 'Cold Drink (250 ml)', category: 'Drinks', price: 30, veg: true, on: true }
      ]
    }
  ];
  return {
    restaurants,
    customers: [],        // { id, mobile, name, addresses: [], discountUsed: false }
    riders: [],           // { id, name, mobile, studentId, college, photo, createdAt }
    orders: [],           // see placeOrder for the shape
    ledger: [],           // rider settlement entries
    sessions: {},         // token -> { kind, id }
    nextOrderNum: 1001,
    settings: {
      pool: { on: true, cap: 1000, monthlyCap: 1000, spentTotal: 0, spentMonth: 0, monthKey: monthKey() },
      subscription: { enabled: false, amount: 1000, graceDays: 7, note: 'Future option. While this stays off, restaurants join, list and take orders fully free.' }
    }
  };
}

/* ---------------- state load and save ---------------- */
let state = null;
function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.restaurants) && parsed.settings) { state = parsed; return; }
  } catch (e) { /* first run or unreadable file: seed fresh */ }
  state = seedState();
  saveStateNow();
}
let saveTimer = null;
function saveState() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveStateNow(); }, 250);
}
function saveStateNow() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, STATE_FILE);
  } catch (e) { console.error('state save failed', e.message); }
}
function poolRefresh() {
  const p = state.settings.pool;
  const mk = monthKey();
  if (p.monthKey !== mk) { p.monthKey = mk; p.spentMonth = 0; }
}
function findRestaurant(id) { return state.restaurants.find(r => r.id === id) || null; }
function findCustomerByMobile(mobile) { return state.customers.find(c => c.mobile === mobile) || null; }
function findCustomer(id) { return state.customers.find(c => c.id === id) || null; }
function findRider(id) { return state.riders.find(r => r.id === id) || null; }
function findOrder(id) { return state.orders.find(o => o.id === id) || null; }

/* ---------------- auth ---------------- */
function authFrom(req) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token || !state.sessions[token]) return null;
  return state.sessions[token];
}
function makeSession(kind, id) {
  const token = newToken();
  state.sessions[token] = { kind, id };
  saveState();
  return token;
}

/* ---------------- listing rule (spec section 2A) ---------------- */
function restaurantCard(r, lat, lng) {
  const dist = haversineKm(lat, lng, r.lat, r.lng);
  const rated = r.ratingCount >= 50;
  return {
    id: r.id, name: r.name, tagline: r.tagline, area: r.area,
    cuisines: r.cuisines, pureVeg: r.pureVeg, costForTwo: r.costForTwo,
    distanceKm: Math.round(dist * 10) / 10,
    deliveryMinutes: r.baseMinutes + Math.round(dist * 6),
    image: r.image || null,
    showRating: rated, ratingAvg: rated ? r.ratingAvg : null,
    ratingCount: r.ratingCount, isNew: !rated,
    deliveryBadge: 'Delivery Rs ' + CUSTOMER_DELIVERY_HALF + ' for you'
  };
}
function sortDefault(cards) {
  const rated = cards.filter(c => c.showRating);
  const fresh = cards.filter(c => !c.showRating);
  rated.sort((a, b) => (b.ratingAvg - a.ratingAvg) || (b.ratingCount - a.ratingCount) || (a.distanceKm - b.distanceKm));
  fresh.sort((a, b) => a.distanceKm - b.distanceKm);
  return rated.concat(fresh);
}
function suggestedRiderCharge(distanceKm, restaurantId) {
  // Learned first: once a restaurant has 3 or more completed student partner
  // deliveries, the suggestion is the average charge riders actually accepted
  // on that route, rounded to the nearest Rs 5. Until then a distance based
  // figure stands in.
  if (restaurantId) {
    const past = state.orders.filter(o => o.type === 'rider' && o.restaurantId === restaurantId && o.stage === 'Delivered');
    if (past.length >= 3) {
      const avg = past.reduce((s, o) => s + o.deliveryTotal, 0) / past.length;
      const rounded = Math.round(avg / 5) * 5;
      return { charge: Math.min(300, Math.max(10, rounded)), learnedFrom: past.length };
    }
  }
  const raw = 30 + distanceKm * 10;
  const rounded = Math.round(raw / 5) * 5;
  return { charge: Math.min(150, Math.max(30, rounded)), learnedFrom: 0 };
}

/* ---------------- discount ---------------- */
function discountEligibility(customer) {
  poolRefresh();
  const p = state.settings.pool;
  if (!p.on) return { ok: false, reason: 'The first order offer is switched off right now.' };
  if (customer.discountUsed) return { ok: false, reason: 'The first order offer is already used on this number.' };
  const prior = state.orders.filter(o => o.customerMobile === customer.mobile && o.stage !== 'Cancelled' && o.stage !== 'Declined');
  if (prior.length > 0) return { ok: false, reason: 'The first order offer is only for the very first order.' };
  if (p.spentTotal + FIRST_ORDER_DISCOUNT > p.cap) return { ok: false, reason: 'The first order offer pool is finished.' };
  if (p.spentMonth + FIRST_ORDER_DISCOUNT > p.monthlyCap) return { ok: false, reason: 'The first order offer pool for this month is finished.' };
  return { ok: true };
}
function applyDiscount(customer) {
  const p = state.settings.pool;
  p.spentTotal += FIRST_ORDER_DISCOUNT;
  p.spentMonth += FIRST_ORDER_DISCOUNT;
  customer.discountUsed = true;
}
function returnDiscount(customer) {
  const p = state.settings.pool;
  p.spentTotal = Math.max(0, p.spentTotal - FIRST_ORDER_DISCOUNT);
  p.spentMonth = Math.max(0, p.spentMonth - FIRST_ORDER_DISCOUNT);
  if (customer) customer.discountUsed = false;
}

/* ---------------- order views ---------------- */
function orderForCustomer(o) {
  return {
    id: o.id, num: o.num, type: o.type, restaurantId: o.restaurantId, restaurantName: o.restaurantName,
    items: o.items, foodTotal: o.foodTotal, deliveryCustomer: o.deliveryCustomer,
    deliveryRestaurant: o.deliveryRestaurant, deliveryTotal: o.deliveryTotal,
    discount: o.discount, grandTotal: o.grandTotal, paymentMethod: o.paymentMethod,
    paymentState: o.paymentState, stage: o.stage, createdAt: o.createdAt,
    addressText: o.address.text, addressArea: o.address.area,
    dropLat: o.address.lat, dropLng: o.address.lng,
    riderName: o.riderName || null, deliveryCode: o.deliveryCode,
    riderLat: o.stage === 'Picked up' ? (o.riderLat != null ? o.riderLat : null) : null,
    riderLng: o.stage === 'Picked up' ? (o.riderLng != null ? o.riderLng : null) : null,
    riderLocAt: o.stage === 'Picked up' ? (o.riderLocAt || null) : null,
    canCancel: canCustomerCancel(o),
    counters: (o.counters || []).filter(c => counterState(c) === 'pending').map(c => ({
      id: c.id, riderName: c.riderName, charge: c.charge, extra: c.extra, expiresAt: c.expiresAt
    }))
  };
}
function canCustomerCancel(o) {
  if (o.type === 'rider') return o.stage === 'Looking for a rider';
  return o.stage === 'Placed';
}
function counterState(c) {
  if (c.state !== 'pending') return c.state;
  return Date.now() > c.expiresAt ? 'expired' : 'pending';
}
function pushStage(o, stage) {
  o.stage = stage;
  o.stageHistory.push({ stage, at: nowMs() });
}

/* ---------------- customer api ---------------- */
function customerLogin(req, res, body) {
  const mobile = cleanMobile(body.mobile);
  const name = String(body.name || '').trim();
  if (mobile.length !== 10) return sendJson(res, 400, { error: 'Please enter a 10 digit mobile number.' });
  let customer = findCustomerByMobile(mobile);
  if (!customer) {
    customer = { id: newId('cust'), mobile, name: name || 'Guest', addresses: [], discountUsed: false };
    state.customers.push(customer);
  } else if (name) customer.name = name;
  const otp = String(1000 + Math.floor(Math.random() * 9000));
  customer.pendingOtp = otp;
  saveState();
  return sendJson(res, 200, { ok: true, demoOtp: otp, note: 'Demo mode. The code is shown here until the WhatsApp OTP service is connected.' });
}
function customerVerify(req, res, body) {
  const mobile = cleanMobile(body.mobile);
  const customer = findCustomerByMobile(mobile);
  if (!customer) return sendJson(res, 400, { error: 'No login was started for this number.' });
  if (String(body.otp || '') !== String(customer.pendingOtp || '')) return sendJson(res, 400, { error: 'That code does not match. Please try again.' });
  customer.pendingOtp = null;
  const token = makeSession('customer', customer.id);
  saveState();
  return sendJson(res, 200, { ok: true, token, customer: { id: customer.id, mobile: customer.mobile, name: customer.name } });
}
function listRestaurants(req, res, url) {
  const lat = parseFloat(url.searchParams.get('lat'));
  const lng = parseFloat(url.searchParams.get('lng'));
  if (!validLatLng(lat, lng)) return sendJson(res, 400, { error: 'Please set your location first.' });
  const cards = state.restaurants.filter(r => r.status === 'live')
    .map(r => restaurantCard(r, lat, lng))
    .filter(c => c.distanceKm <= RADIUS_KM);
  return sendJson(res, 200, { restaurants: sortDefault(cards) });
}
function restaurantDetail(req, res, url, id) {
  const r = findRestaurant(id);
  if (!r || r.status !== 'live') return sendJson(res, 404, { error: 'This restaurant is not live right now.' });
  const lat = parseFloat(url.searchParams.get('lat'));
  const lng = parseFloat(url.searchParams.get('lng'));
  const out = {
    id: r.id, name: r.name, tagline: r.tagline, area: r.area, cuisines: r.cuisines,
    image: r.image || null,
    pureVeg: r.pureVeg, costForTwo: r.costForTwo, fssai: r.fssai,
    ratingAvg: r.ratingCount >= 50 ? r.ratingAvg : null, ratingCount: r.ratingCount,
    isNew: r.ratingCount < 50, deliveryMode: r.deliveryMode,
    menu: r.menu.filter(m => m.on)
  };
  if (validLatLng(lat, lng)) {
    const d = haversineKm(lat, lng, r.lat, r.lng);
    out.distanceKm = Math.round(d * 10) / 10;
    out.deliveryMinutes = r.baseMinutes + Math.round(d * 6);
    const sug = suggestedRiderCharge(d, r.id);
    out.suggestedRiderCharge = sug.charge;
    out.suggestionLearnedFrom = sug.learnedFrom;
  }
  return sendJson(res, 200, out);
}
function placeOrder(req, res, body, customer) {
  const r = findRestaurant(String(body.restaurantId || ''));
  if (!r || r.status !== 'live') return sendJson(res, 400, { error: 'This restaurant is not taking orders right now.' });
  const addr = body.address || {};
  const lat = Number(addr.lat), lng = Number(addr.lng);
  if (!validLatLng(lat, lng) || !String(addr.text || '').trim()) {
    return sendJson(res, 400, { error: 'Please give a full delivery address with its location point.' });
  }
  const dist = haversineKm(lat, lng, r.lat, r.lng);
  if (dist > RADIUS_KM) return sendJson(res, 400, { error: 'This restaurant is more than 3 km away, so it cannot deliver to this address.' });
  const lines = [];
  let foodTotal = 0;
  for (const it of (body.items || [])) {
    const dish = r.menu.find(m => m.id === it.id && m.on);
    const qty = Math.max(0, Math.min(20, parseInt(it.qty, 10) || 0));
    if (!dish || qty === 0) continue;
    lines.push({ dishId: dish.id, name: dish.name, price: dish.price, qty, lineTotal: dish.price * qty });
    foodTotal += dish.price * qty;
  }
  if (!lines.length || foodTotal <= 0) return sendJson(res, 400, { error: 'Your cart is empty.' });
  const type = body.deliveryType === 'rider' ? 'rider' : 'own';
  let deliveryCustomer, deliveryRestaurant, deliveryTotal, paymentMethod;
  if (type === 'rider') {
    const charge = parseInt(body.riderCharge, 10);
    if (!charge || charge < 10 || charge > 300) return sendJson(res, 400, { error: 'Please set a delivery charge between Rs 10 and Rs 300.' });
    deliveryTotal = charge; deliveryCustomer = Math.ceil(charge / 2); deliveryRestaurant = charge - deliveryCustomer;
    paymentMethod = 'online';
  } else {
    deliveryCustomer = CUSTOMER_DELIVERY_HALF; deliveryRestaurant = DELIVERY_TOTAL - CUSTOMER_DELIVERY_HALF; deliveryTotal = DELIVERY_TOTAL;
    paymentMethod = body.paymentMethod === 'cod' ? 'cod' : 'online';
  }
  let discount = 0;
  const elig = discountEligibility(customer);
  if (elig.ok) { discount = FIRST_ORDER_DISCOUNT; applyDiscount(customer); }
  const order = {
    id: newId('ord'), num: 'KH' + (state.nextOrderNum++), type,
    restaurantId: r.id, restaurantName: r.name, restaurantArea: r.area,
    restaurantLat: r.lat, restaurantLng: r.lng,
    items: lines, foodTotal, deliveryCustomer, deliveryRestaurant, deliveryTotal,
    discount, grandTotal: foodTotal + deliveryCustomer - discount,
    paymentMethod,
    paymentState: paymentMethod === 'online' ? 'Paid, held by platform' : 'Cash on delivery',
    stage: type === 'rider' ? 'Looking for a rider' : 'Placed',
    stageHistory: [{ stage: type === 'rider' ? 'Looking for a rider' : 'Placed', at: nowMs() }],
    customerId: customer.id, customerMobile: customer.mobile, customerName: customer.name,
    address: { label: String(addr.label || 'Home'), text: String(addr.text).trim(), area: String(addr.area || ''), lat, lng },
    riderId: null, riderName: null, passedBy: [], counters: [],
    amountPaidByRider: null, clip: null,
    deliveryCode: String(1000 + Math.floor(Math.random() * 9000)),
    createdAt: nowMs(), deliveredAt: null
  };
  state.orders.push(order);
  saveState();
  return sendJson(res, 200, { ok: true, order: orderForCustomer(order) });
}
function customerCancel(req, res, order) {
  if (!canCustomerCancel(order)) {
    if (order.type === 'rider') return sendJson(res, 400, { error: 'A delivery partner has accepted this request, so cancellation and refund are now closed.' });
    return sendJson(res, 400, { error: 'The restaurant has started on this order, so cancellation is now closed.' });
  }
  if (order.discount > 0) returnDiscount(findCustomer(order.customerId));
  if (order.paymentMethod === 'online') order.paymentState = 'Refunded on cancellation';
  pushStage(order, 'Cancelled');
  saveState();
  return sendJson(res, 200, { ok: true, order: orderForCustomer(order) });
}
function customerConfirmDelivery(req, res, order) {
  if (order.type !== 'own') return sendJson(res, 400, { error: 'For rider deliveries, please give the delivery code to your delivery partner. He enters it to complete the delivery.' });
  if (order.stage !== 'Picked up' && order.stage !== 'On the way') return sendJson(res, 400, { error: 'This order is not out for delivery yet.' });
  pushStage(order, 'Delivered');
  order.deliveredAt = nowMs();
  if (order.paymentMethod === 'online') order.paymentState = 'Released to restaurant';
  saveState();
  return sendJson(res, 200, { ok: true, order: orderForCustomer(order) });
}
function customerIncrease(req, res, order) {
  // While the request is still open, the customer can raise the offered
  // delivery charge by Rs 5 at a time. The split is recomputed on the new
  // total and only the change in the customer half is added to his bill.
  if (order.type !== 'rider' || order.stage !== 'Looking for a rider') {
    return sendJson(res, 400, { error: 'This request already has a delivery partner, so the charge can no longer be raised.' });
  }
  const newTotal = Math.min(300, order.deliveryTotal + 5);
  if (newTotal === order.deliveryTotal) return sendJson(res, 400, { error: 'The delivery charge is already at the highest allowed, Rs 300.' });
  const newCustomer = Math.ceil(newTotal / 2);
  order.grandTotal += newCustomer - order.deliveryCustomer;
  order.deliveryCustomer = newCustomer;
  order.deliveryRestaurant = newTotal - newCustomer;
  order.deliveryTotal = newTotal;
  saveState();
  return sendJson(res, 200, { ok: true, order: orderForCustomer(order) });
}
function customerCounterAnswer(req, res, order, body) {
  const c = (order.counters || []).find(x => x.id === body.counterId);
  if (!c) return sendJson(res, 404, { error: 'That counter offer is no longer there.' });
  if (counterState(c) !== 'pending') return sendJson(res, 400, { error: 'That counter offer has expired.' });
  if (order.stage !== 'Looking for a rider') return sendJson(res, 400, { error: 'This request already has a delivery partner.' });
  if (body.accept) {
    const rider = findRider(c.riderId);
    order.riderId = c.riderId;
    order.riderName = rider ? rider.name : c.riderName;
    const newTotal = c.charge;
    const newCustomer = Math.ceil(newTotal / 2);
    const extra = newCustomer - order.deliveryCustomer;
    order.deliveryCustomer = newCustomer;
    order.deliveryRestaurant = newTotal - newCustomer;
    order.deliveryTotal = newTotal;
    order.grandTotal += extra;
    c.state = 'accepted';
    for (const other of order.counters) if (other.id !== c.id && other.state === 'pending') other.state = 'closed';
    pushStage(order, 'Rider accepted');
  } else {
    c.state = 'declined';
  }
  saveState();
  return sendJson(res, 200, { ok: true, order: orderForCustomer(order) });
}

/* ---------------- rider api ---------------- */
function riderRegister(req, res, body) {
  const name = String(body.name || '').trim();
  const mobile = cleanMobile(body.mobile);
  const studentId = String(body.studentId || '').trim();
  const college = String(body.college || '').trim();
  const photo = String(body.photo || '');
  if (name.length < 3) return sendJson(res, 400, { error: 'Please enter your full name.' });
  if (mobile.length !== 10) return sendJson(res, 400, { error: 'Please enter a 10 digit mobile number.' });
  if (!studentId && !college) return sendJson(res, 400, { error: 'Please enter your student ID or your college name.' });
  if (!photo.startsWith('data:image/') || photo.length > 700000) {
    return sendJson(res, 400, { error: 'Please capture your enrolment face photo with the camera.' });
  }
  let rider = state.riders.find(r => r.mobile === mobile);
  if (rider) {
    rider.name = name; rider.studentId = studentId; rider.college = college; rider.photo = photo;
  } else {
    rider = { id: newId('rider'), name, mobile, studentId, college, photo, createdAt: nowMs() };
    state.riders.push(rider);
  }
  const token = makeSession('rider', rider.id);
  saveState();
  return sendJson(res, 200, { ok: true, token, rider: { id: rider.id, name: rider.name, mobile: rider.mobile } });
}
function riderLogin(req, res, body) {
  const mobile = cleanMobile(body.mobile);
  const rider = state.riders.find(r => r.mobile === mobile);
  if (!rider) return sendJson(res, 404, { error: 'No rider account found for this number. Please sign up first.' });
  const token = makeSession('rider', rider.id);
  return sendJson(res, 200, { ok: true, token, rider: { id: rider.id, name: rider.name, mobile: rider.mobile } });
}
function requestCardForRider(o, rider, lat, lng) {
  const shopDist = haversineKm(lat, lng, o.restaurantLat, o.restaurantLng);
  const tripDist = haversineKm(o.restaurantLat, o.restaurantLng, o.address.lat, o.address.lng);
  const myCounter = (o.counters || []).find(c => c.riderId === rider.id && counterState(c) === 'pending');
  return {
    id: o.id, num: o.num, shopName: o.restaurantName, shopArea: o.restaurantArea,
    dropArea: o.address.area || o.address.text, itemsCount: o.items.reduce((s, i) => s + i.qty, 0),
    orderValue: o.foodTotal, deliveryCharge: o.deliveryTotal,
    distanceToShopKm: Math.round(shopDist * 10) / 10,
    tripKm: Math.round(tripDist * 10) / 10,
    acceptWindowSeconds: 60,
    myCounter: myCounter ? { id: myCounter.id, charge: myCounter.charge, expiresAt: myCounter.expiresAt } : null,
    createdAt: o.createdAt
  };
}
function riderRequests(req, res, url, rider) {
  const lat = parseFloat(url.searchParams.get('lat'));
  const lng = parseFloat(url.searchParams.get('lng'));
  if (!validLatLng(lat, lng)) return sendJson(res, 400, { error: 'Please set your location first.' });
  const list = state.orders
    .filter(o => o.type === 'rider' && o.stage === 'Looking for a rider' && !o.passedBy.includes(rider.id))
    .filter(o => haversineKm(lat, lng, o.restaurantLat, o.restaurantLng) <= RADIUS_KM)
    .map(o => requestCardForRider(o, rider, lat, lng));
  return sendJson(res, 200, { requests: list });
}
function riderOrderView(o, rider) {
  return {
    id: o.id, num: o.num, shopName: o.restaurantName, shopArea: o.restaurantArea,
    dropArea: o.address.area || '', dropText: o.address.text,
    customerName: o.customerName, items: o.items, orderValue: o.foodTotal,
    deliveryCharge: o.deliveryTotal, stage: o.stage,
    hasClip: !!o.clip, clipStatus: o.clip ? (o.clip.status || 'pending') : 'none',
    amountPaidByRider: o.amountPaidByRider,
    paymentState: o.paymentState, createdAt: o.createdAt
  };
}
function riderAccept(req, res, order, rider) {
  if (order.stage !== 'Looking for a rider') return sendJson(res, 400, { error: 'Another delivery partner accepted this request first.' });
  if (order.passedBy.includes(rider.id)) return sendJson(res, 400, { error: 'You passed on this request, so it is no longer open to you.' });
  order.riderId = rider.id;
  order.riderName = rider.name;
  for (const c of order.counters) if (c.state === 'pending') c.state = 'closed';
  pushStage(order, 'Rider accepted');
  saveState();
  return sendJson(res, 200, { ok: true, order: riderOrderView(order, rider) });
}
function riderPass(req, res, order, rider) {
  if (!order.passedBy.includes(rider.id)) order.passedBy.push(rider.id);
  saveState();
  return sendJson(res, 200, { ok: true });
}
function riderCounter(req, res, order, rider, body) {
  if (order.stage !== 'Looking for a rider') return sendJson(res, 400, { error: 'This request is no longer open.' });
  const extra = parseInt(body.extra, 10);
  if (extra !== 5 && extra !== 10) return sendJson(res, 400, { error: 'Counter offers are plus Rs 5 or plus Rs 10.' });
  const existing = (order.counters || []).find(c => c.riderId === rider.id && counterState(c) === 'pending');
  if (existing) return sendJson(res, 400, { error: 'Your earlier counter offer is still waiting for the customer.' });
  const c = {
    id: newId('ctr'), riderId: rider.id, riderName: rider.name,
    charge: order.deliveryTotal + extra, extra,
    createdAt: nowMs(), expiresAt: nowMs() + 30000, state: 'pending'
  };
  order.counters.push(c);
  saveState();
  return sendJson(res, 200, { ok: true, counter: { id: c.id, charge: c.charge, expiresAt: c.expiresAt } });
}
function riderClip(req, res, order, rider, body) {
  if (order.riderId !== rider.id || order.stage !== 'Rider accepted') {
    return sendJson(res, 400, { error: 'You can record the live verification only for your accepted request, before pickup.' });
  }
  if (order.clip && order.clip.status === 'approved') {
    return sendJson(res, 400, { error: 'Your live verification for this order is already approved by the Check Centre.' });
  }
  const clip = String(body.clip || '');
  if (!clip.startsWith('data:video/') || clip.length > 12000000) {
    return sendJson(res, 400, { error: 'The live verification clip was not received. Please record it again.' });
  }
  order.clip = { data: clip, at: nowMs(), durationSec: Number(body.durationSec) || null, status: 'pending', reviewedAt: null };
  saveState();
  return sendJson(res, 200, { ok: true, clipStatus: 'pending' });
}
function riderLocation(req, res, order, rider, body) {
  if (order.riderId !== rider.id) return sendJson(res, 400, { error: 'This request belongs to another delivery partner.' });
  if (order.stage !== 'Picked up') return sendJson(res, 400, { error: 'Live location is shared only after pickup.' });
  const lat = Number(body.lat), lng = Number(body.lng);
  if (!validLatLng(lat, lng)) return sendJson(res, 400, { error: 'That location point is not valid.' });
  order.riderLat = lat; order.riderLng = lng; order.riderLocAt = nowMs();
  saveState();
  return sendJson(res, 200, { ok: true });
}
function riderPickup(req, res, order, rider, body) {
  if (order.riderId !== rider.id) return sendJson(res, 400, { error: 'This request belongs to another delivery partner.' });
  if (order.stage !== 'Rider accepted') return sendJson(res, 400, { error: 'This request is not waiting for pickup.' });
  if (!order.clip) return sendJson(res, 400, { error: 'Pickup is locked until you record the live verification clip for this order.' });
  if (order.clip.status === 'rejected') return sendJson(res, 400, { error: 'The Check Centre did not approve your last clip. Please record a fresh live clip and wait for approval.' });
  if (order.clip.status !== 'approved') return sendJson(res, 400, { error: 'Pickup opens once the Check Centre approves your live verification clip. It is still being checked.' });
  const paid = money(body.amountPaid);
  if (!paid || paid <= 0) return sendJson(res, 400, { error: 'Please confirm the amount you paid at the restaurant.' });
  order.amountPaidByRider = paid;
  pushStage(order, 'Picked up');
  state.ledger.push({
    id: newId('led'), riderId: rider.id, riderName: rider.name, orderId: order.id, orderNum: order.num,
    amountFronted: paid, deliveryCharge: order.deliveryTotal,
    totalPayable: paid + order.deliveryTotal, state: 'pending', createdAt: nowMs(), settledAt: null
  });
  saveState();
  return sendJson(res, 200, { ok: true, order: riderOrderView(order, rider) });
}
function riderDeliver(req, res, order, rider, body) {
  if (order.riderId !== rider.id) return sendJson(res, 400, { error: 'This request belongs to another delivery partner.' });
  if (order.stage !== 'Picked up') return sendJson(res, 400, { error: 'Please complete the pickup first.' });
  if (String(body.code || '').trim() !== order.deliveryCode) {
    return sendJson(res, 400, { error: 'That delivery code does not match. Please check the code with the customer.' });
  }
  pushStage(order, 'Delivered');
  order.deliveredAt = nowMs();
  order.paymentState = 'Released for rider settlement';
  const entry = state.ledger.find(l => l.orderId === order.id && l.riderId === rider.id && l.state === 'pending');
  if (entry) entry.state = 'payable';
  saveState();
  return sendJson(res, 200, { ok: true, order: riderOrderView(order, rider) });
}
function riderDrop(req, res, order, rider) {
  if (order.riderId !== rider.id) return sendJson(res, 400, { error: 'This request belongs to another delivery partner.' });
  if (order.stage !== 'Rider accepted') return sendJson(res, 400, { error: 'This request can no longer be dropped.' });
  order.riderId = null; order.riderName = null; order.clip = null;
  order.passedBy = [];
  for (const c of order.counters) if (c.state === 'pending') c.state = 'closed';
  pushStage(order, 'Looking for a rider');
  saveState();
  return sendJson(res, 200, { ok: true });
}

/* ---------------- admin api (the Check Centre) ---------------- */
function adminOverview(req, res) {
  poolRefresh();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const todays = state.orders.filter(o => o.createdAt >= today.getTime() && o.stage !== 'Cancelled' && o.stage !== 'Declined');
  const p = state.settings.pool;
  return sendJson(res, 200, {
    restaurantsLive: state.restaurants.filter(r => r.status === 'live').length,
    restaurantsPending: state.restaurants.filter(r => r.status === 'pending').length,
    restaurantsPaused: state.restaurants.filter(r => r.status === 'paused').length,
    ordersToday: todays.length,
    foodSalesToday: todays.reduce((s, o) => s + o.foodTotal, 0),
    ridersRegistered: state.riders.length,
    customersTotal: state.customers.length,
    pool: { on: p.on, cap: p.cap, monthlyCap: p.monthlyCap, spentTotal: p.spentTotal, spentMonth: p.spentMonth, remaining: Math.min(p.cap - p.spentTotal, p.monthlyCap - p.spentMonth) },
    subscription: state.settings.subscription,
    testMode: true
  });
}
function adminOrderView(o) {
  return {
    id: o.id, num: o.num, type: o.type, restaurantName: o.restaurantName, stage: o.stage,
    foodTotal: o.foodTotal, deliveryCustomer: o.deliveryCustomer, discount: o.discount,
    grandTotal: o.grandTotal, paymentMethod: o.paymentMethod, paymentState: o.paymentState,
    customerName: o.customerName, customerMobile: o.customerMobile,
    riderName: o.riderName, amountPaidByRider: o.amountPaidByRider,
    hasClip: !!o.clip, clipAt: o.clip ? o.clip.at : null,
    clipStatus: o.clip ? (o.clip.status || 'pending') : 'none',
    items: o.items, createdAt: o.createdAt, addressArea: o.address.area || o.address.text
  };
}
const OWN_FLOW = ['Placed', 'Accepted', 'Preparing', 'Ready', 'Picked up', 'On the way', 'Delivered'];
function adminAdvance(req, res, order, body) {
  if (order.type !== 'own') return sendJson(res, 400, { error: 'Rider requests move through the rider flow, not from here.' });
  const target = String(body.stage || '');
  if (target === 'Declined') {
    if (order.stage !== 'Placed') return sendJson(res, 400, { error: 'Only a new order can be declined.' });
    if (order.discount > 0) returnDiscount(findCustomer(order.customerId));
    if (order.paymentMethod === 'online') order.paymentState = 'Refunded after decline';
    pushStage(order, 'Declined');
  } else {
    const idx = OWN_FLOW.indexOf(order.stage);
    if (OWN_FLOW[idx + 1] !== target) return sendJson(res, 400, { error: 'That stage does not follow the current stage.' });
    pushStage(order, target);
    if (target === 'Delivered') {
      order.deliveredAt = nowMs();
      if (order.paymentMethod === 'online') order.paymentState = 'Released to restaurant';
    }
  }
  saveState();
  return sendJson(res, 200, { ok: true, order: adminOrderView(order) });
}

/* ---------------- join page ---------------- */
function joinRestaurant(req, res, body) {
  const name = String(body.name || '').trim();
  const ownerPhone = cleanMobile(body.ownerPhone);
  const lat = Number(body.lat), lng = Number(body.lng);
  if (name.length < 3) return sendJson(res, 400, { error: 'Please enter the restaurant name.' });
  if (ownerPhone.length !== 10) return sendJson(res, 400, { error: 'Please enter a 10 digit owner mobile number.' });
  if (!validLatLng(lat, lng)) return sendJson(res, 400, { error: 'Please give the restaurant location point.' });
  const r = {
    id: newId('rest'), name, tagline: String(body.tagline || '').trim(),
    area: String(body.area || '').trim(), lat, lng,
    cuisines: String(body.cuisines || '').split(',').map(s => s.trim()).filter(Boolean),
    pureVeg: !!body.pureVeg, costForTwo: money(body.costForTwo) || 300, baseMinutes: 25,
    status: 'pending', ownerName: String(body.ownerName || '').trim(), ownerPhone,
    fssai: String(body.fssai || '').trim(), gstin: String(body.gstin || '').trim(),
    deliveryMode: 'own', ratingAvg: 0, ratingCount: 0, appliedAt: nowMs(),
    note: 'Applied from the join page. Menu to be added after approval.', menu: []
  };
  state.restaurants.push(r);
  saveState();
  return sendJson(res, 200, { ok: true, message: 'Your application is with the Check Centre. Your restaurant goes live only after Sam checks and approves it.' });
}

/* ---------------- http plumbing ---------------- */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > 30 * 1024 * 1024) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('Bad JSON')); }
    });
    req.on('error', reject);
  });
}
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };
function serveStatic(req, res, url) {
  let p = url.pathname;
  if (p === '/') p = '/index.html';
  if (p === '/rider') p = '/rider.html';
  if (p === '/admin') p = '/admin.html';
  if (p === '/join') p = '/join.html';
  const file = path.join(PUBLIC_DIR, path.normalize(p).replace(/^([/\\])+/, ''));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p.startsWith('/api/')) {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const seg = p.split('/').filter(Boolean); // api, ...
      // public endpoints
      if (p === '/api/customer/login') return customerLogin(req, res, body);
      if (p === '/api/customer/verify') return customerVerify(req, res, body);
      if (p === '/api/restaurants' && req.method === 'GET') return listRestaurants(req, res, url);
      if (seg[1] === 'restaurants' && seg[2] && req.method === 'GET') return restaurantDetail(req, res, url, seg[2]);
      if (p === '/api/rider/register') return riderRegister(req, res, body);
      if (p === '/api/rider/login') return riderLogin(req, res, body);
      if (p === '/api/admin/login') {
        if (String(body.pin || '') !== ADMIN_PIN) return sendJson(res, 401, { error: 'That PIN does not match.' });
        const token = makeSession('admin', 'sam');
        return sendJson(res, 200, { ok: true, token });
      }
      if (p === '/api/join') return joinRestaurant(req, res, body);
      // authed endpoints
      const sess = authFrom(req);
      if (!sess) return sendJson(res, 401, { error: 'Please log in again.' });
      if (sess.kind === 'customer') {
        const customer = findCustomer(sess.id);
        if (!customer) return sendJson(res, 401, { error: 'Please log in again.' });
        if (p === '/api/customer/me' && req.method === 'GET') {
          return sendJson(res, 200, {
            customer: { id: customer.id, mobile: customer.mobile, name: customer.name, addresses: customer.addresses },
            discount: discountEligibility(customer)
          });
        }
        if (p === '/api/customer/addresses' && req.method === 'POST') {
          const a = body.address || {};
          if (!String(a.text || '').trim() || !validLatLng(Number(a.lat), Number(a.lng))) {
            return sendJson(res, 400, { error: 'Please give the full address with its location point.' });
          }
          const saved = { id: newId('addr'), label: String(a.label || 'Home'), name: String(a.name || customer.name), phone: cleanMobile(a.phone) || customer.mobile, text: String(a.text).trim(), area: String(a.area || ''), lat: Number(a.lat), lng: Number(a.lng) };
          customer.addresses.push(saved);
          saveState();
          return sendJson(res, 200, { ok: true, address: saved });
        }
        if (p === '/api/orders' && req.method === 'POST') return placeOrder(req, res, body, customer);
        if (p === '/api/orders/mine' && req.method === 'GET') {
          const mine = state.orders.filter(o => o.customerId === customer.id).slice().reverse().map(orderForCustomer);
          return sendJson(res, 200, { orders: mine });
        }
        if (seg[1] === 'orders' && seg[2] && req.method === 'POST') {
          const order = findOrder(seg[2]);
          if (!order || order.customerId !== customer.id) return sendJson(res, 404, { error: 'Order not found.' });
          if (seg[3] === 'cancel') return customerCancel(req, res, order);
          if (seg[3] === 'confirm-delivery') return customerConfirmDelivery(req, res, order);
          if (seg[3] === 'counter') return customerCounterAnswer(req, res, order, body);
          if (seg[3] === 'increase') return customerIncrease(req, res, order);
        }
      }
      if (sess.kind === 'rider') {
        const rider = findRider(sess.id);
        if (!rider) return sendJson(res, 401, { error: 'Please log in again.' });
        if (p === '/api/rider/requests' && req.method === 'GET') return riderRequests(req, res, url, rider);
        if (p === '/api/rider/mine' && req.method === 'GET') {
          const mine = state.orders.filter(o => o.type === 'rider' && o.riderId === rider.id).slice().reverse().map(o => riderOrderView(o, rider));
          return sendJson(res, 200, { orders: mine });
        }
        if (p === '/api/rider/ledger' && req.method === 'GET') {
          const entries = state.ledger.filter(l => l.riderId === rider.id).slice().reverse();
          return sendJson(res, 200, { entries });
        }
        if (seg[1] === 'rider' && seg[2] === 'orders' && seg[3] && req.method === 'POST') {
          const order = findOrder(seg[3]);
          if (!order || order.type !== 'rider') return sendJson(res, 404, { error: 'Request not found.' });
          if (seg[4] === 'accept') return riderAccept(req, res, order, rider);
          if (seg[4] === 'pass') return riderPass(req, res, order, rider);
          if (seg[4] === 'counter') return riderCounter(req, res, order, rider, body);
          if (seg[4] === 'clip') return riderClip(req, res, order, rider, body);
          if (seg[4] === 'location') return riderLocation(req, res, order, rider, body);
          if (seg[4] === 'pickup') return riderPickup(req, res, order, rider, body);
          if (seg[4] === 'deliver') return riderDeliver(req, res, order, rider, body);
          if (seg[4] === 'drop') return riderDrop(req, res, order, rider);
        }
      }
      if (sess.kind === 'admin') {
        if (p === '/api/admin/overview' && req.method === 'GET') return adminOverview(req, res);
        if (p === '/api/admin/restaurants' && req.method === 'GET') return sendJson(res, 200, { restaurants: state.restaurants });
        if (seg[1] === 'admin' && seg[2] === 'restaurants' && seg[3] && req.method === 'POST') {
          const r = findRestaurant(seg[3]);
          if (!r) return sendJson(res, 404, { error: 'Restaurant not found.' });
          const action = seg[4];
          if (action === 'approve') r.status = 'live';
          else if (action === 'reject') r.status = 'rejected';
          else if (action === 'sendback') r.status = 'pending';
          else if (action === 'pause') r.status = 'paused';
          else if (action === 'activate') r.status = 'live';
          else return sendJson(res, 400, { error: 'Unknown action.' });
          if (body.note) r.note = String(body.note);
          saveState();
          return sendJson(res, 200, { ok: true, restaurant: r });
        }
        if (p === '/api/admin/orders' && req.method === 'GET') {
          return sendJson(res, 200, { orders: state.orders.slice().reverse().map(adminOrderView) });
        }
        if (seg[1] === 'admin' && seg[2] === 'orders' && seg[3] && req.method === 'POST' && seg[4] === 'advance') {
          const order = findOrder(seg[3]);
          if (!order) return sendJson(res, 404, { error: 'Order not found.' });
          return adminAdvance(req, res, order, body);
        }
        if (seg[1] === 'admin' && seg[2] === 'orders' && seg[3] && req.method === 'GET' && seg[4] === 'clip') {
          const order = findOrder(seg[3]);
          if (!order || !order.clip) return sendJson(res, 404, { error: 'No verification clip on this order.' });
          return sendJson(res, 200, { clip: order.clip.data, at: order.clip.at, riderName: order.riderName, clipStatus: order.clip.status || 'pending' });
        }
        if (seg[1] === 'admin' && seg[2] === 'orders' && seg[3] && req.method === 'POST' && seg[4] === 'clip-review') {
          const order = findOrder(seg[3]);
          if (!order || !order.clip) return sendJson(res, 404, { error: 'No verification clip on this order.' });
          const decision = String(body.decision || '');
          if (decision !== 'approved' && decision !== 'rejected') return sendJson(res, 400, { error: 'Decision must be approved or rejected.' });
          if (order.stage !== 'Rider accepted') return sendJson(res, 400, { error: 'This order has moved past the verification step.' });
          order.clip.status = decision;
          order.clip.reviewedAt = nowMs();
          saveState();
          return sendJson(res, 200, { ok: true, clipStatus: decision, order: adminOrderView(order) });
        }
        if (p === '/api/admin/pool' && req.method === 'GET') { poolRefresh(); return sendJson(res, 200, { pool: state.settings.pool }); }
        if (p === '/api/admin/pool' && req.method === 'POST') {
          const pool = state.settings.pool;
          if (typeof body.on === 'boolean') pool.on = body.on;
          if (body.cap !== undefined) pool.cap = Math.max(0, money(body.cap));
          if (body.monthlyCap !== undefined) pool.monthlyCap = Math.max(0, money(body.monthlyCap));
          saveState();
          return sendJson(res, 200, { ok: true, pool });
        }
        if (p === '/api/admin/subscription' && req.method === 'GET') return sendJson(res, 200, { subscription: state.settings.subscription });
        if (p === '/api/admin/subscription' && req.method === 'POST') {
          const s = state.settings.subscription;
          if (typeof body.enabled === 'boolean') s.enabled = body.enabled;
          if (body.amount !== undefined) s.amount = Math.max(0, money(body.amount));
          if (body.graceDays !== undefined) s.graceDays = Math.max(0, parseInt(body.graceDays, 10) || 0);
          saveState();
          return sendJson(res, 200, { ok: true, subscription: s, note: 'Saved for the future. In this phase the setting never blocks joining, listing or ordering.' });
        }
        if (p === '/api/admin/riders' && req.method === 'GET') return sendJson(res, 200, { riders: state.riders });
        if (p === '/api/admin/ledger' && req.method === 'GET') {
          const riderId = url.searchParams.get('riderId');
          const entries = state.ledger.filter(l => !riderId || l.riderId === riderId).slice().reverse();
          return sendJson(res, 200, { entries });
        }
        if (seg[1] === 'admin' && seg[2] === 'ledger' && seg[3] && req.method === 'POST' && seg[4] === 'settle') {
          const entry = state.ledger.find(l => l.id === seg[3]);
          if (!entry) return sendJson(res, 404, { error: 'Ledger entry not found.' });
          if (entry.state !== 'payable') return sendJson(res, 400, { error: 'Only a payable entry can be marked settled.' });
          entry.state = 'settled';
          entry.settledAt = nowMs();
          saveState();
          return sendJson(res, 200, { ok: true, entry });
        }
      }
      return sendJson(res, 404, { error: 'Not found.' });
    }
    return serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    return sendJson(res, 500, { error: 'Something went wrong on the server.' });
  }
}

loadState();
http.createServer(handle).listen(PORT, () => {
  console.log('Khavora Phase 1 running at http://localhost:' + PORT);
  console.log('Customer app  http://localhost:' + PORT + '/');
  console.log('Rider app     http://localhost:' + PORT + '/rider');
  console.log('Check Centre  http://localhost:' + PORT + '/admin');
});
