/**
 * JustEat campus delivery app.
 * Fresh build. A customer orders from a listed campus shop, sets his own
 * delivery price, pays online and the platform holds the money. Student
 * riders nearby accept or counter. The rider buys the food with his own
 * money, sends a photo at pickup and at delivery, and gets the fronted
 * amount plus the full delivery charge back once the short safety window
 * after delivery passes with no customer issue raised.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3200;
const STATE_FILE = process.env.JUSTEAT_STATE_FILE || path.join(__dirname, 'data', 'state.json');
const ADMIN_PIN = process.env.JUSTEAT_ADMIN_PIN || '1234';
const MIN_CHARGE = 15;
const MAX_CHARGE = 300;
const WINDOW_SECONDS = parseInt(process.env.JUSTEAT_WINDOW_SECONDS || '60', 10);
const RELEASE_SECONDS = parseInt(process.env.JUSTEAT_RELEASE_SECONDS || '120', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');

/* Photos arrive as data URLs from the phone camera. Cap the stored string
   at about 700 KB of text, which is roughly a 500 KB photo. */
const MAX_PHOTO_CHARS = 700 * 1024;
function validPhoto(v) {
  return typeof v === 'string' && v.indexOf('data:image/') === 0 && v.length <= MAX_PHOTO_CHARS;
}

/* Campus calibration that turns real GPS coordinates into the app route
   space, so a rider position can be plotted along the shop to drop route
   on the styled map. */
const GEO = { latTop: 31.262, latBottom: 31.250, lngLeft: 75.698, lngRight: 75.712, xMax: 2.4, yMax: 1.0 };
/* Inverse of the calibration above: route space back to real GPS
   coordinates, so the client maps can plot shops and delivery points. */
function toLatLng(x, y) {
  return {
    lat: Math.round((GEO.latTop - (y / GEO.yMax) * (GEO.latTop - GEO.latBottom)) * 1e6) / 1e6,
    lng: Math.round((GEO.lngLeft + (x / GEO.xMax) * (GEO.lngRight - GEO.lngLeft)) * 1e6) / 1e6,
  };
}

/* Real GPS coordinates back into route space (the inverse mapping of
   fromLatLng below, used for map pin drops which arrive as lat and lng). */
function fromLatLng(lat, lng) {
  return {
    x: (lng - GEO.lngLeft) / (GEO.lngRight - GEO.lngLeft) * GEO.xMax,
    y: (GEO.latTop - lat) / (GEO.latTop - GEO.latBottom) * GEO.yMax,
  };
}

/* Real world distance in metres between two GPS positions. */
function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/* Where a delivery starts, in route space: the shop for a shop order,
   the Campus Main Gate for a main gate pickup. */
function pickupXY(order) {
  if (order.kind === 'gate') return pointByName('Campus Main Gate');
  return shopById(order.shopId);
}

/* Where a delivery ends, in route space. Map pin drops carry their own
   coordinates; every other drop resolves through the places list. */
function dropXY(order) {
  if (typeof order.dropLat === 'number' && typeof order.dropLng === 'number') {
    return fromLatLng(order.dropLat, order.dropLng);
  }
  return pointByName(order.dropPoint);
}

function dropLatLngOf(order) {
  if (typeof order.dropLat === 'number' && typeof order.dropLng === 'number') {
    return { lat: order.dropLat, lng: order.dropLng };
  }
  const p = pointByName(order.dropPoint);
  return p ? toLatLng(p.x, p.y) : { lat: 0, lng: 0 };
}

function routeProgress(order, lat, lng) {
  const from = pickupXY(order);
  const to = dropXY(order);
  if (!from || !to) return { progress: 0, remainingKm: 0 };
  const pos = fromLatLng(lat, lng);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len2 = dx * dx + dy * dy;
  let t = 1;
  if (len2 > 0) t = ((pos.x - from.x) * dx + (pos.y - from.y) * dy) / len2;
  t = Math.min(1, Math.max(0, t));
  return {
    progress: Math.round(t * 100) / 100,
    remainingKm: Math.round((1 - t) * distanceKm(from, to) * 100) / 100,
  };
}

/* ---------------- Seed data ---------------- */

const POINTS = [
  { name: 'Hostel Block', type: 'point', x: 0.0, y: 0.0 },
  { name: 'Campus Food Street', type: 'point', x: 0.6, y: 0.4 },
  { name: 'Campus Main Gate', type: 'point', x: 1.4, y: 0.2 },
  { name: 'Bus Stand', type: 'point', x: 2.2, y: 0.9 },
];

/* The deliver to places from Sam's design: hostels inside the campus in
   two columns (BH boys hostels, GH girls hostels), clustered around the
   Hostel Block, and the PG list just outside the Campus Main Gate.
   The PG names are placeholders until the real PGs are onboarded. */
const HOSTELS = [];
['BH', 'GH'].forEach((prefix, g) => {
  for (let i = 1; i <= 8; i++) {
    const n = i - 1;
    HOSTELS.push({
      name: prefix + '0' + i,
      type: 'hostel',
      x: Math.round(((g === 0 ? -0.07 : 0.09) + (n % 4) * 0.04) * 1000) / 1000,
      y: Math.round(((g === 0 ? -0.04 : 0.03) + Math.floor(n / 4) * 0.05) * 1000) / 1000,
    });
  }
});

const PGS = [
  { name: 'Sharma PG', type: 'pg', x: 1.52, y: 0.08 },
  { name: 'Guru Nanak PG', type: 'pg', x: 1.60, y: 0.16 },
  { name: 'City View PG', type: 'pg', x: 1.68, y: 0.10 },
  { name: 'Green Valley PG', type: 'pg', x: 1.58, y: 0.30 },
  { name: 'Sunrise PG', type: 'pg', x: 1.74, y: 0.24 },
  { name: 'Royal Stay PG', type: 'pg', x: 1.82, y: 0.14 },
  { name: 'Campus Edge PG', type: 'pg', x: 1.50, y: 0.26 },
  { name: 'Star PG', type: 'pg', x: 1.90, y: 0.32 },
  { name: 'Aman PG', type: 'pg', x: 1.98, y: 0.20 },
  { name: 'Highway PG', type: 'pg', x: 2.08, y: 0.38 },
];

/* Every named place a delivery can start from or end at. */
const PLACES = POINTS.concat(HOSTELS, PGS);

const SHOPS = [
  {
    id: 'tandoori-hub',
    name: 'The Tandoori Hub',
    area: 'Campus Food Street',
    x: 0.6, y: 0.4,
    photo: '/images/rest-sharma.jpg',
    cuisines: ['North Indian'],
    tagline: 'Chaap, naan and North Indian favourites',
    dishes: [
      { id: 'th-malai-chaap', name: 'Malai Chaap', price: 130, photo: '/images/dish-sh-shahi-paneer.jpg', category: 'North Indian' },
      { id: 'th-tandoori-chaap', name: 'Tandoori Chaap', price: 120, photo: '/images/dish-sh-manchurian.jpg', category: 'North Indian' },
      { id: 'th-achari-chaap', name: 'Achari Chaap', price: 120, photo: '/images/dish-veg-biryani.jpg', category: 'North Indian' },
      { id: 'th-dal-makhani', name: 'Dal Makhani', price: 160, photo: '/images/dish-sh-dal-makhani.jpg', category: 'North Indian' },
      { id: 'th-shahi-paneer', name: 'Shahi Paneer', price: 180, photo: '/images/dish-paneer-thali.jpg', category: 'North Indian' },
      { id: 'th-butter-naan', name: 'Butter Naan', price: 40, photo: '/images/dish-sh-butter-naan.jpg', category: 'North Indian' },
      { id: 'th-sweet-lassi', name: 'Sweet Lassi', price: 60, photo: '/images/dish-sh-lassi.jpg', category: 'North Indian' },
    ],
  },
  {
    id: 'campus-rolls',
    name: 'Campus Rolls And More',
    area: 'Near Campus Main Gate',
    x: 1.2, y: 0.3,
    photo: '/images/rest-campus-rolls.jpg',
    cuisines: ['Chinese', 'Western'],
    tagline: 'Rolls, momos and noodles for hostel nights',
    dishes: [
      { id: 'cr-paneer-roll', name: 'Paneer Roll', price: 110, photo: '/images/dish-cr-paneer-roll.jpg', category: 'Western' },
      { id: 'cr-chicken-roll', name: 'Chicken Roll', price: 140, photo: '/images/dish-cr-chicken-roll.jpg', category: 'Western' },
      { id: 'cr-veg-momos', name: 'Veg Momos', price: 90, photo: '/images/dish-cr-veg-momos.jpg', category: 'Chinese' },
      { id: 'cr-chicken-momos', name: 'Chicken Momos', price: 120, photo: '/images/dish-cr-chicken-momos.jpg', category: 'Chinese' },
      { id: 'cr-noodles', name: 'Veg Hakka Noodles', price: 130, photo: '/images/dish-sh-veg-noodles.jpg', category: 'Chinese' },
      { id: 'cr-manchurian', name: 'Veg Manchurian', price: 140, photo: '/images/dish-sh-manchurian.jpg', category: 'Chinese' },
      { id: 'cr-cold-drink', name: 'Cold Drink', price: 30, photo: '/images/dish-cr-cold-drink.jpg', category: 'Western' },
    ],
  },
  {
    id: 'south-spice',
    name: 'South Spice Kitchen',
    area: 'Hostel Block',
    x: 0.1, y: 0.1,
    photo: '/images/rest-desi.jpg',
    cuisines: ['South Indian', 'Breakfast'],
    tagline: 'Dosa, idli and filter coffee from morning',
    dishes: [
      { id: 'ss-masala-dosa', name: 'Masala Dosa', price: 110, photo: '/images/dish-masala-dosa.jpg', category: 'South Indian' },
      { id: 'ss-idli', name: 'Idli Sambar', price: 70, photo: '/images/dish-idli-sambar.jpg', category: 'Breakfast' },
      { id: 'ss-vada', name: 'Medu Vada', price: 60, photo: '/images/dish-medu-vada.jpg', category: 'Breakfast' },
      { id: 'ss-uttapam', name: 'Onion Uttapam', price: 100, photo: '/images/dish-onion-uttapam.jpg', category: 'South Indian' },
      { id: 'ss-thali', name: 'Deluxe Thali', price: 190, photo: '/images/dish-deluxe-thali.jpg', category: 'South Indian' },
      { id: 'ss-coffee', name: 'Filter Coffee', price: 40, photo: '/images/dish-coffee.jpg', category: 'Breakfast' },
      { id: 'ss-chaas', name: 'Masala Chaas', price: 35, photo: '/images/dish-masala-chaas.jpg', category: 'South Indian' },
    ],
  },
];

function shopById(id) { return SHOPS.find((s) => s.id === id); }
function pointByName(name) { return PLACES.find((p) => p.name === name); }

function distanceKm(shop, point) {
  const dx = shop.x - point.x;
  const dy = shop.y - point.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function suggestedCharge(shop, pointName, state) {
  const point = pointByName(pointName);
  const key = shop.id + '|' + pointName;
  const stats = state.routeStats[key];
  if (stats && stats.charges.length >= 3) {
    const avg = stats.charges.reduce((a, b) => a + b, 0) / stats.charges.length;
    return { suggested: Math.min(MAX_CHARGE, Math.max(MIN_CHARGE, Math.round(avg))), basis: 'learned', samples: stats.charges.length };
  }
  const dist = point ? distanceKm(shop, point) : 1;
  const byDistance = Math.round(15 + dist * 10);
  return { suggested: Math.min(MAX_CHARGE, Math.max(MIN_CHARGE, byDistance)), basis: 'distance', samples: stats ? stats.charges.length : 0 };
}

/* ---------------- State ---------------- */

/* Check Centre settings. The main gate pickup hours, the drop deadline
   and the late deduction all live here so Sam can change them any time
   from the admin. Defaults: gate pickup 7:00 AM to 10:00 PM, drop limit
   20 minutes from pickup, Rs 2 per late minute. */
function defaultSettings() {
  return {
    gateOpen: '07:00',
    gateClose: '22:00',
    dropLimitMinutes: parseInt(process.env.JUSTEAT_DROP_LIMIT_MINUTES || '20', 10),
    latePerMinute: parseInt(process.env.JUSTEAT_LATE_RUPEES_PER_MINUTE || '2', 10),
  };
}

function freshState() {
  return {
    seq: { user: 0, rider: 0, order: 0, settlement: 0, notif: 0 },
    users: [],
    riders: [],
    codes: {},      // mobile -> { code, expiresAt, role }
    sessions: {},   // token -> { kind, id }
    orders: [],
    settlements: [],
    notifications: [], // broadcast events: { id, seq, type, text, orderId, createdAt }
    routeStats: {}, // shopId|point -> { charges: [] }
    settings: defaultSettings(),
  };
}

let state = freshState();
try {
  if (fs.existsSync(STATE_FILE)) {
    const loaded = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (loaded && loaded.seq) state = loaded;
  }
} catch (e) { state = freshState(); }
if (!state.settings) state.settings = defaultSettings();
if (!state.notifications) state.notifications = [];
/* Partner fields on customer accounts (the integrated model). */
for (const u of state.users) {
  if (!u.verification) u.verification = { status: 'none', documents: null, clip: null, submittedAt: null, decidedAt: null };
  if (u.riderMode === undefined) u.riderMode = false;
  if (u.locationAllowed === undefined) u.locationAllowed = false;
  if (!Array.isArray(u.pushSubscriptions)) u.pushSubscriptions = [];
}
for (const r of state.riders) {
  if (!Array.isArray(r.pushSubscriptions)) r.pushSubscriptions = [];
}
if (!state.seq.notif) state.seq.notif = 0;

/* Broadcast notifications. Every new food order and every new main
   gate pickup is recorded once, here, and every logged in user,
   customer or rider, sees it in their notifications with an unread
   badge until they open the view. The text stays plain and carries
   no dash character. Only the latest 100 events are kept. */
function pushNotification(type, text, orderId) {
  state.seq.notif += 1;
  state.notifications.push({ id: 'n' + state.seq.notif, seq: state.seq.notif, type, text, orderId, createdAt: Date.now() });
  if (state.notifications.length > 100) state.notifications.splice(0, state.notifications.length - 100);
}

/* '07:00' becomes '7:00 AM', for plain customer facing lines. */
function fmtTime12(hhmm) {
  const parts = String(hhmm || '').split(':');
  let h = parseInt(parts[0], 10);
  const m = parts[1] || '00';
  if (!Number.isFinite(h)) return String(hhmm || '');
  const suffix = h >= 12 ? 'PM' : 'AM';
  h = h % 12; if (h === 0) h = 12;
  return h + ':' + m + ' ' + suffix;
}

function minutesOfDay(hhmm) {
  const parts = String(hhmm || '').split(':');
  return (parseInt(parts[0], 10) || 0) * 60 + (parseInt(parts[1], 10) || 0);
}

/* Main gate pickup runs only inside the campus allowed hours. */
function gateIsOpen(now) {
  const d = now || new Date();
  const mins = d.getHours() * 60 + d.getMinutes();
  return mins >= minutesOfDay(state.settings.gateOpen) && mins < minutesOfDay(state.settings.gateClose);
}

/* The late deduction for an order in flight. It grows by the late rate
   for every started minute past the drop deadline, stops growing the
   moment the rider first comes within 500 metres of the drop point,
   and never takes more than the delivery charge itself. */
function liveDeduction(order) {
  if (!order.pickedAt || !order.deadlineAt) return 0;
  const end = order.withinCircleAt || order.deliveredAt || Date.now();
  const lateMs = end - order.deadlineAt;
  if (lateMs <= 0) return 0;
  const minutes = Math.ceil(lateMs / 60000);
  return Math.min(order.deliveryCharge, minutes * (order.latePerMinute || 0));
}

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
      fs.writeFileSync(STATE_FILE, JSON.stringify(state));
    } catch (e) { /* keep serving even if the disk write fails */ }
  }, 150);
}

function newToken() { return crypto.randomBytes(18).toString('hex'); }

/* Delivered orders sit in a confirming window. When the window has passed
   with no customer issue, the order becomes delivered and the rider money
   becomes payable. This is derived from the recorded delivery time every
   time state is read, so no background timer is needed. */
function refreshStates() {
  const now = Date.now();
  let changed = false;
  for (const order of state.orders) {
    if (order.status === 'confirming' && now - order.deliveredAt >= RELEASE_SECONDS * 1000) {
      order.status = 'delivered';
      const s = state.settlements.find((x) => x.orderId === order.id && x.status === 'confirming');
      if (s) { s.status = 'payable'; s.releasedAt = now; }
      changed = true;
    }
  }
  if (changed) save();
}

/* ---------------- Helpers ---------------- */

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; if (data.length > 2 * 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

function auth(req) {
  const header = req.headers['authorization'] || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token || !state.sessions[token]) return null;
  return state.sessions[token];
}

function publicOrder(order, viewer) {
  const shop = shopById(order.shopId);
  const fromPlace = pickupXY(order);
  const shopLl = fromPlace ? toLatLng(fromPlace.x, fromPlace.y) : { lat: 0, lng: 0 };
  const dropLl = dropLatLngOf(order);
  const out = {
    id: order.id,
    number: order.number,
    kind: order.kind || 'shop',
    note: order.note || '',
    shopId: order.shopId,
    shopName: order.shopName,
    shopArea: order.kind === 'gate' ? 'Campus Main Gate' : (shop ? shop.area : ''),
    shopLat: shopLl.lat,
    shopLng: shopLl.lng,
    dropLat: dropLl.lat,
    dropLng: dropLl.lng,
    items: order.items,
    foodTotal: order.foodTotal,
    deliveryCharge: order.deliveryCharge,
    paidAmount: order.paidAmount,
    dropPoint: order.dropPoint,
    dropType: order.dropType || 'point',
    status: order.status,
    createdAt: order.createdAt,
    roundStartedAt: order.roundStartedAt,
    windowSeconds: WINDOW_SECONDS,
    releaseSeconds: RELEASE_SECONDS,
    customerName: order.customerName,
    /* Drop deadline, late deduction and the 500 metre circle. The
       deduction is live while the rider is on the way and final once
       the order is delivered. */
    deadlineAt: order.deadlineAt || null,
    dropLimitMinutes: typeof order.dropLimitMinutes === 'number' ? order.dropLimitMinutes : null,
    latePerMinute: typeof order.latePerMinute === 'number' ? order.latePerMinute : null,
    deduction: order.status === 'picked' ? liveDeduction(order) : (order.deduction || 0),
    withinCircleAt: order.withinCircleAt || null,
    dropDistanceM: typeof order.dropDistanceM === 'number' ? order.dropDistanceM : null,
    /* Main gate pickup handover code flow. The code exists only between
       the customer sending it and the rider collecting the food. */
    codeAskedAt: order.codeAskedAt || null,
    handoverCode: order.handoverCode || null,
    counters: order.counters.filter((c) => c.status === 'pending').map((c) => ({
      id: c.id, riderId: c.riderId, riderName: c.riderName, extra: c.extra, amount: c.amount, createdAt: c.createdAt,
    })),
  };
  if (order.riderId) {
    const rider = state.riders.find((r) => r.id === order.riderId) || state.users.find((u) => u.id === order.riderId);
    out.riderId = order.riderId;
    out.riderName = rider ? rider.name : '';
    out.acceptedAt = order.acceptedAt || null;
    out.pickedAt = order.pickedAt || null;
    out.deliveredAt = order.deliveredAt || null;
    out.fronted = order.fronted;
    /* The rider position reaches the customer only from pickup onwards. */
    if ((order.status === 'picked' || order.status === 'confirming') && order.riderLocation) {
      out.riderLocation = order.riderLocation;
    }
  }
  if (order.pickupPhoto) out.pickupPhoto = order.pickupPhoto;
  if (order.deliveryPhoto) out.deliveryPhoto = order.deliveryPhoto;
  if (order.status === 'confirming') out.confirmEndsAt = order.deliveredAt + RELEASE_SECONDS * 1000;
  if (order.dispute) out.dispute = order.dispute;
  if (order.cancelledAt) out.cancelledAt = order.cancelledAt;
  if (order.refundAmount) out.refundAmount = order.refundAmount;
  return out;
}

function lockOrder(order, rider, charge) {
  order.riderId = rider.id;
  order.deliveryCharge = charge;
  order.paidAmount = order.foodTotal + charge;
  order.status = 'accepted';
  order.acceptedAt = Date.now();
  order.counters.forEach((c) => { if (c.status === 'pending') c.status = 'void'; });
}

/* ---------------- API ---------------- */

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;
  const body = (method === 'POST') ? await readBody(req) : {};
  refreshStates();

  /* Shops and suggestion are public */
  if (method === 'GET' && url.pathname === '/api/shops') {
    const pointCoords = {};
    PLACES.forEach((p) => { pointCoords[p.name] = toLatLng(p.x, p.y); });
    const shopsOut = SHOPS.map((s) => Object.assign({}, s, toLatLng(s.x, s.y)));
    const placeOut = (p) => ({ name: p.name, type: p.type, lat: toLatLng(p.x, p.y).lat, lng: toLatLng(p.x, p.y).lng });
    return sendJson(res, 200, {
      shops: shopsOut,
      points: POINTS.map((p) => p.name),
      pointCoords,
      hostels: HOSTELS.map(placeOut),
      pgs: PGS.map(placeOut),
    });
  }
  if (method === 'GET' && url.pathname === '/api/gate-status') {
    return sendJson(res, 200, {
      open: gateIsOpen(),
      opensAt: state.settings.gateOpen,
      closesAt: state.settings.gateClose,
      opensLabel: fmtTime12(state.settings.gateOpen),
      closesLabel: fmtTime12(state.settings.gateClose),
    });
  }
  if (method === 'GET' && url.pathname === '/api/suggest') {
    const shop = shopById(url.searchParams.get('shopId') || '');
    const point = url.searchParams.get('point') || POINTS[0].name;
    if (!shop) return sendJson(res, 400, { error: 'Shop not found' });
    return sendJson(res, 200, suggestedCharge(shop, point, state));
  }

  /* Code login, shared by customers and riders */
  if (method === 'POST' && url.pathname === '/api/send-code') {
    const name = String(body.name || '').trim();
    const mobile = String(body.mobile || '').replace(/\D/g, '');
    const role = body.role === 'rider' ? 'rider' : 'customer';
    if (name.length < 2) return sendJson(res, 400, { error: 'Please enter your name' });
    if (mobile.length !== 10) return sendJson(res, 400, { error: 'Please enter a 10 digit mobile number' });
    const code = String(Math.floor(100000 + Math.random() * 900000));
    state.codes[mobile] = { code, name, role, expiresAt: Date.now() + 5 * 60 * 1000 };
    save();
    return sendJson(res, 200, { ok: true, demoCode: code });
  }

  if (method === 'POST' && url.pathname === '/api/verify-code') {
    const mobile = String(body.mobile || '').replace(/\D/g, '');
    const code = String(body.code || '').trim();
    const entry = state.codes[mobile];
    if (!entry || entry.expiresAt < Date.now()) return sendJson(res, 400, { error: 'Code expired. Please ask for a new code' });
    if (entry.code !== code) return sendJson(res, 400, { error: 'Wrong code. Please try again' });
    delete state.codes[mobile];
    let account;
    if (entry.role === 'rider') {
      account = state.riders.find((r) => r.mobile === mobile);
      if (!account) {
        account = { id: 'r' + (++state.seq.rider), name: entry.name, mobile, locationAllowed: false, riderMode: true, verification: { status: 'none', documents: null, clip: null, submittedAt: null, decidedAt: null }, notifSeenSeq: state.seq.notif || 0, createdAt: Date.now() };
        state.riders.push(account);
      } else { account.name = entry.name; }
    } else {
      account = state.users.find((u) => u.mobile === mobile);
      if (!account) {
        /* Every user also carries the delivery partner fields. The
           partner lives inside this same account: verification for
           the document check, riderMode for his online switch and
           locationAllowed for live location sharing. */
        account = { id: 'u' + (++state.seq.user), name: entry.name, mobile, notifSeenSeq: state.seq.notif || 0, verification: { status: 'none', documents: null, clip: null, submittedAt: null, decidedAt: null }, riderMode: false, locationAllowed: false, createdAt: Date.now() };
        state.users.push(account);
      } else { account.name = entry.name; }
    }
    const token = newToken();
    state.sessions[token] = { kind: entry.role, id: account.id };
    save();
    return sendJson(res, 200, { token, kind: entry.role, account: { id: account.id, name: account.name, mobile: account.mobile, locationAllowed: account.locationAllowed || false, riderMode: account.riderMode !== false, verification: account.verification || undefined } });
  }

  if (method === 'POST' && url.pathname === '/api/admin/login') {
    if (String(body.pin || '') !== ADMIN_PIN) return sendJson(res, 400, { error: 'Wrong PIN' });
    const token = newToken();
    state.sessions[token] = { kind: 'admin', id: 'admin' };
    save();
    return sendJson(res, 200, { token });
  }

  const session = auth(req);
  if (!session) return sendJson(res, 401, { error: 'Please login first' });

  if (method === 'POST' && url.pathname === '/api/logout') {
    const header = req.headers['authorization'] || '';
    delete state.sessions[header.slice(7)];
    save();
    return sendJson(res, 200, { ok: true });
  }

  /* -------- Notifications, shared by customers and riders -------- */
  if ((session.kind === 'customer' || session.kind === 'rider') &&
      (url.pathname === '/api/notifications' || url.pathname === '/api/notifications/seen' ||
       url.pathname === '/api/push-subscription')) {
    const acct = session.kind === 'customer'
      ? state.users.find((u) => u.id === session.id)
      : state.riders.find((r) => r.id === session.id);
    if (!acct) return sendJson(res, 404, { error: 'Account not found' });
    if (method === 'GET' && url.pathname === '/api/notifications') {
      /* An approved delivery partner whose rider mode is off
         receives no new request notifications. Everyone else,
         including customers who are not partners, always receives
         them. */
      if (acct.riderMode === false && acct.verification && acct.verification.status === 'approved') {
        return sendJson(res, 200, { notifications: [], unread: 0 });
      }
      const seen = acct.notifSeenSeq || 0;
      const unread = state.notifications.filter((n) => n.seq > seen).length;
      return sendJson(res, 200, { notifications: state.notifications.slice(-30).reverse(), unread });
    }
    if (method === 'POST' && url.pathname === '/api/notifications/seen') {
      acct.notifSeenSeq = state.seq.notif;
      save();
      return sendJson(res, 200, { ok: true, unread: 0 });
    }
    /* The browser push subscription, saved on the account when the
       user grants notification permission in the installed app. It is
       stored only: background push while the app is fully closed
       still needs VAPID keys and a send step, which are not built. */
    if (method === 'POST' && url.pathname === '/api/push-subscription') {
      const sub = body && body.subscription;
      if (!sub || typeof sub.endpoint !== 'string' || !sub.endpoint) {
        return sendJson(res, 400, { error: 'A push subscription with an endpoint is needed' });
      }
      if (!Array.isArray(acct.pushSubscriptions)) acct.pushSubscriptions = [];
      if (!acct.pushSubscriptions.some((s) => s.endpoint === sub.endpoint)) {
        acct.pushSubscriptions.push(sub);
        if (acct.pushSubscriptions.length > 5) acct.pushSubscriptions.splice(0, acct.pushSubscriptions.length - 5);
      }
      save();
      return sendJson(res, 200, { ok: true, saved: acct.pushSubscriptions.length });
    }
  }

  /* -------- Customer -------- */
  if (session.kind === 'customer') {
    const me = state.users.find((u) => u.id === session.id);

    if (method === 'POST' && url.pathname === '/api/orders') {
      const shop = shopById(String(body.shopId || ''));
      if (!shop) return sendJson(res, 400, { error: 'Shop not found' });
      let dropPoint = String(body.dropPoint || '');
      let dropType;
      let dropLat;
      let dropLng;
      if (body.dropType === 'mappin') {
        /* A point the customer picked on the map. Its coordinates come
           with the order and are stored on it. */
        const la = parseFloat(body.dropLat);
        const ln = parseFloat(body.dropLng);
        if (!Number.isFinite(la) || !Number.isFinite(ln)) return sendJson(res, 400, { error: 'Please pick a point on the map' });
        dropType = 'mappin';
        dropLat = la;
        dropLng = ln;
        if (!dropPoint) dropPoint = 'Map pin';
      } else {
        const place = pointByName(dropPoint);
        if (!place) return sendJson(res, 400, { error: 'Please choose a delivery point' });
        dropType = place.type || 'point';
        const ll = toLatLng(place.x, place.y);
        dropLat = ll.lat;
        dropLng = ll.lng;
      }
      const wanted = Array.isArray(body.items) ? body.items : [];
      const items = [];
      let foodTotal = 0;
      for (const w of wanted) {
        const dish = shop.dishes.find((d) => d.id === w.id);
        const qty = Math.max(0, Math.min(20, parseInt(w.qty, 10) || 0));
        if (dish && qty > 0) { items.push({ id: dish.id, name: dish.name, price: dish.price, qty }); foodTotal += dish.price * qty; }
      }
      if (!items.length) return sendJson(res, 400, { error: 'Please add at least one item' });
      const charge = parseInt(body.deliveryCharge, 10);
      if (!Number.isFinite(charge) || charge < MIN_CHARGE || charge > MAX_CHARGE) {
        return sendJson(res, 400, { error: 'Please set a delivery charge between Rs ' + MIN_CHARGE + ' and Rs ' + MAX_CHARGE });
      }
      const order = {
        id: 'o' + (++state.seq.order),
        number: 'JE' + (1000 + state.seq.order),
        kind: 'shop',
        note: '',
        customerId: me.id, customerName: me.name, customerMobile: me.mobile,
        shopId: shop.id, shopName: shop.name,
        items, foodTotal,
        deliveryCharge: charge,
        paidAmount: foodTotal + charge,
        dropPoint,
        dropType,
        dropLat,
        dropLng,
        status: 'broadcast',
        riderId: null,
        passedBy: [],
        counters: [],
        pickupPhoto: null,
        deliveryPhoto: null,
        dispute: null,
        fronted: null,
        riderLocation: null,
        deadlineAt: null,
        dropLimitMinutes: null,
        latePerMinute: null,
        deduction: 0,
        withinCircleAt: null,
        dropDistanceM: null,
        codeAskedAt: null,
        handoverCode: null,
        createdAt: Date.now(),
        roundStartedAt: Date.now(),
      };
      state.orders.push(order);
      pushNotification('order', 'New food request near ' + (shop.area || shop.name), order.id);
      save();
      return sendJson(res, 200, { order: publicOrder(order, session) });
    }

    /* Main gate pickup: the customer ordered food on Zomato or Swiggy,
       their delivery person stops at the Campus Main Gate, and a
       verified student rider brings it in to the hostel. Only hostel
       drops, only inside the campus allowed hours. The customer pays
       only the delivery charge here; the food bill stays between the
       customer and Zomato or Swiggy. */
    if (method === 'POST' && url.pathname === '/api/gate-pickups') {
      const place = pointByName(String(body.dropPoint || ''));
      if (!place || place.type !== 'hostel') {
        return sendJson(res, 400, { error: 'Main gate pickup delivers only to a hostel. Please choose your hostel as the delivery point' });
      }
      if (!gateIsOpen()) {
        return sendJson(res, 400, { error: 'Main gate pickup is closed right now. It opens at ' + fmtTime12(state.settings.gateOpen) + ' and closes at ' + fmtTime12(state.settings.gateClose) });
      }
      const charge = parseInt(body.deliveryCharge, 10);
      if (!Number.isFinite(charge) || charge < MIN_CHARGE || charge > MAX_CHARGE) {
        return sendJson(res, 400, { error: 'Please set a delivery charge between Rs ' + MIN_CHARGE + ' and Rs ' + MAX_CHARGE });
      }
      const ll = toLatLng(place.x, place.y);
      const order = {
        id: 'o' + (++state.seq.order),
        number: 'JE' + (1000 + state.seq.order),
        kind: 'gate',
        note: String(body.note || '').trim().slice(0, 140),
        customerId: me.id, customerName: me.name, customerMobile: me.mobile,
        shopId: null, shopName: 'Main Gate Pickup',
        items: [], foodTotal: 0,
        deliveryCharge: charge,
        paidAmount: charge,
        dropPoint: place.name,
        dropType: 'hostel',
        dropLat: ll.lat,
        dropLng: ll.lng,
        status: 'broadcast',
        riderId: null,
        passedBy: [],
        counters: [],
        pickupPhoto: null,
        deliveryPhoto: null,
        dispute: null,
        fronted: null,
        riderLocation: null,
        deadlineAt: null,
        dropLimitMinutes: null,
        latePerMinute: null,
        deduction: 0,
        withinCircleAt: null,
        dropDistanceM: null,
        codeAskedAt: null,
        handoverCode: null,
        createdAt: Date.now(),
        roundStartedAt: Date.now(),
      };
      state.orders.push(order);
      pushNotification('gate', 'New main gate pickup for ' + order.dropPoint, order.id);
      save();
      return sendJson(res, 200, { order: publicOrder(order, session) });
    }

    if (method === 'GET' && url.pathname === '/api/orders/mine') {
      const mine = state.orders.filter((o) => o.customerId === me.id).slice().reverse();
      return sendJson(res, 200, { orders: mine.map((o) => publicOrder(o, session)) });
    }

    const orderMatch = url.pathname.match(/^\/api\/orders\/(\w+)$/);
    if (method === 'GET' && orderMatch) {
      const order = state.orders.find((o) => o.id === orderMatch[1] && o.customerId === me.id);
      if (!order) return sendJson(res, 404, { error: 'Order not found' });
      return sendJson(res, 200, { order: publicOrder(order, session) });
    }

    const actionMatch = url.pathname.match(/^\/api\/orders\/(\w+)\/(cancel|raise|accept-counter|not-received|send-code)$/);
    if (method === 'POST' && actionMatch) {
      const order = state.orders.find((o) => o.id === actionMatch[1] && o.customerId === me.id);
      if (!order) return sendJson(res, 404, { error: 'Order not found' });
      const action = actionMatch[2];
      if (action === 'cancel') {
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'A rider has accepted this order. It cannot be cancelled now and no refund is given after acceptance' });
        order.status = 'cancelled';
        order.cancelledAt = Date.now();
        order.refundAmount = order.paidAmount;
        order.counters.forEach((c) => { if (c.status === 'pending') c.status = 'void'; });
        save();
        return sendJson(res, 200, { order: publicOrder(order, session), refundAmount: order.refundAmount });
      }
      if (action === 'raise') {
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order is no longer waiting for a rider' });
        const elapsed = Date.now() - order.roundStartedAt;
        if (elapsed < WINDOW_SECONDS * 1000) return sendJson(res, 400, { error: 'Please wait for the current round to finish before raising the price' });
        if (order.deliveryCharge + 5 > MAX_CHARGE) return sendJson(res, 400, { error: 'The delivery charge is already at the maximum of Rs ' + MAX_CHARGE });
        order.deliveryCharge += 5;
        order.paidAmount = order.foodTotal + order.deliveryCharge;
        order.roundStartedAt = Date.now();
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'accept-counter') {
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order already has a rider' });
        const counter = order.counters.find((c) => c.id === String(body.counterId || '') && c.status === 'pending');
        if (!counter) return sendJson(res, 400, { error: 'That offer is no longer open' });
        const rider = state.riders.find((r) => r.id === counter.riderId) || state.users.find((u) => u.id === counter.riderId);
        if (!rider) return sendJson(res, 400, { error: 'That rider is not available' });
        counter.status = 'accepted';
        lockOrder(order, rider, counter.amount);
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'not-received') {
        if (order.status !== 'confirming') return sendJson(res, 400, { error: 'This can only be raised in the short window right after delivery' });
        order.status = 'disputed';
        order.dispute = { raisedAt: Date.now() };
        const s = state.settlements.find((x) => x.orderId === order.id && x.status === 'confirming');
        if (s) s.status = 'disputed';
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'send-code') {
        /* The rider is at the main gate and asked for the handover code.
           The customer sends it now, at pickup time, never earlier. */
        if (order.kind !== 'gate') return sendJson(res, 400, { error: 'This order has no handover code' });
        if (order.status !== 'accepted' || !order.codeAskedAt) return sendJson(res, 400, { error: 'Your rider has not asked for a code yet' });
        const code = String(body.code || '').trim();
        if (!code || code.length > 12) return sendJson(res, 400, { error: 'Please enter the handover code' });
        order.handoverCode = code;
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
    }
  }

  /* -------- Delivery partner --------
     One app, one login. A partner is a customer whose account also
     carries the partner fields, so these endpoints answer customer
     sessions as well as the older rider accounts. */
  if (session.kind === 'rider' || session.kind === 'customer') {
    const me = session.kind === 'rider'
      ? state.riders.find((r) => r.id === session.id)
      : state.users.find((u) => u.id === session.id);
    if (!me) return sendJson(res, 404, { error: 'Account not found' });

    if (method === 'GET' && url.pathname === '/api/rider/me') {
      return sendJson(res, 200, { rider: { id: me.id, name: me.name, mobile: me.mobile, locationAllowed: !!me.locationAllowed, riderMode: me.riderMode !== false, verification: me.verification } });
    }

    /* Rider mode, the rider's own online and offline switch. While it
       is on, new requests are shown to him, he can accept them and he
       receives the broadcast notifications. While it is off, new
       requests are hidden from him, he cannot accept them and he
       receives no notifications. His accepted delivery, if any, is
       untouched. The state lives on his account, so it persists
       across sessions. It defaults to on. */
    if (method === 'POST' && url.pathname === '/api/rider/mode') {
      const on = body.on === true;
      /* Only an approved partner can turn rider mode on. */
      if (on && me.verification.status !== 'approved') {
        return sendJson(res, 400, { error: 'Only approved delivery partners can turn rider mode on' });
      }
      me.riderMode = on;
      /* Turning back on starts the badge fresh: requests that arrived
         while he was off do not come back as unread. */
      if (me.riderMode) me.notifSeenSeq = state.seq.notif;
      save();
      return sendJson(res, 200, { riderMode: me.riderMode });
    }

    if (method === 'POST' && url.pathname === '/api/rider/location-permission') {
      me.locationAllowed = body.allowed === true;
      save();
      return sendJson(res, 200, { locationAllowed: me.locationAllowed });
    }

    /* Rider confirmation: student ID, Aadhaar number, PAN card number and
       the 3 to 4 second selfie video, all four together. A person in the
       Check Centre approves or rejects. This is a demo, so the numbers are
       stored exactly as typed; only the basic format is sanity checked. */
    if (method === 'POST' && url.pathname === '/api/rider/verification') {
      if (me.verification.status === 'approved') return sendJson(res, 400, { error: 'Your verification is already approved' });
      const studentId = String(body.studentId || '').trim();
      const aadhaar = String(body.aadhaar || '').replace(/\D/g, '');
      const pan = String(body.pan || '').trim().toUpperCase();
      const duration = parseFloat(body.duration);
      if (studentId.length < 3) return sendJson(res, 400, { error: 'Please enter your student ID number' });
      if (!/^\d{12}$/.test(aadhaar)) return sendJson(res, 400, { error: 'Please enter your 12 digit Aadhaar number' });
      if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) return sendJson(res, 400, { error: 'Please enter your PAN card number in the format ABCDE1234F' });
      if (!Number.isFinite(duration) || duration < 3 || duration > 4) {
        return sendJson(res, 400, { error: 'The selfie video must be 3 to 4 seconds long' });
      }
      me.verification = {
        status: 'pending',
        documents: { studentId, aadhaar, pan },
        clip: { duration, recordedAt: Date.now() },
        submittedAt: Date.now(),
        decidedAt: null,
      };
      save();
      return sendJson(res, 200, { verification: me.verification });
    }

    if (method === 'GET' && url.pathname === '/api/rider/requests') {
      /* A partner whose rider mode is off is shown no new requests,
         and inside the customer app only an approved partner sees
         requests at all. A partner never sees his own orders. */
      if (me.riderMode === false) return sendJson(res, 200, { requests: [] });
      if (session.kind === 'customer' && me.verification.status !== 'approved') return sendJson(res, 200, { requests: [] });
      /* Main gate pickups are visible only to partners whose
         verification is approved. Everyone else never sees them. */
      const open = state.orders.filter((o) => o.status === 'broadcast' && o.customerId !== me.id && !o.passedBy.includes(me.id) &&
        (o.kind !== 'gate' || me.verification.status === 'approved'));
      return sendJson(res, 200, { requests: open.slice().reverse().map((o) => publicOrder(o, session)) });
    }

    if (method === 'GET' && url.pathname === '/api/rider/mine') {
      const mine = state.orders.filter((o) => o.riderId === me.id).slice().reverse();
      const settlements = state.settlements.filter((s) => s.riderId === me.id).slice().reverse();
      return sendJson(res, 200, { orders: mine.map((o) => publicOrder(o, session)), settlements });
    }

    const riderAction = url.pathname.match(/^\/api\/rider\/orders\/(\w+)\/(accept|pass|counter|pickup|location|deliver|ask-code)$/);
    if (method === 'POST' && riderAction) {
      const order = state.orders.find((o) => o.id === riderAction[1]);
      if (!order) return sendJson(res, 404, { error: 'Order not found' });
      const action = riderAction[2];

      if (action === 'pass') {
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order is no longer open' });
        if (!order.passedBy.includes(me.id)) order.passedBy.push(me.id);
        save();
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'counter') {
        if (me.riderMode === false) return sendJson(res, 400, { error: 'Your rider mode is off. Turn rider mode on to take new requests' });
        if (session.kind === 'customer' && me.verification.status !== 'approved') return sendJson(res, 400, { error: 'Only approved delivery partners can take requests' });
        if (order.customerId === me.id) return sendJson(res, 400, { error: 'You cannot take your own order' });
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order is no longer open' });
        if (order.kind === 'gate' && me.verification.status !== 'approved') return sendJson(res, 400, { error: 'Main gate pickups are only for riders whose verification is approved' });
        if (order.passedBy.includes(me.id)) return sendJson(res, 400, { error: 'You passed this order, so you cannot offer on it' });
        const extra = parseInt(body.extra, 10);
        if (extra !== 5 && extra !== 10) return sendJson(res, 400, { error: 'Offers can only be plus Rs 5 or plus Rs 10' });
        if (order.deliveryCharge + extra > MAX_CHARGE) return sendJson(res, 400, { error: 'That offer would pass the maximum delivery charge' });
        if (order.counters.some((c) => c.riderId === me.id && c.status === 'pending')) {
          return sendJson(res, 400, { error: 'You already have an open offer on this order' });
        }
        const counter = { id: 'c' + order.id + '_' + me.id + '_' + Date.now(), riderId: me.id, riderName: me.name, extra, amount: order.deliveryCharge + extra, status: 'pending', createdAt: Date.now() };
        order.counters.push(counter);
        save();
        return sendJson(res, 200, { counter });
      }
      if (action === 'accept') {
        if (me.riderMode === false) return sendJson(res, 400, { error: 'Your rider mode is off. Turn rider mode on to take new requests' });
        if (session.kind === 'customer' && me.verification.status !== 'approved') return sendJson(res, 400, { error: 'Only approved delivery partners can take requests' });
        if (order.customerId === me.id) return sendJson(res, 400, { error: 'You cannot take your own order' });
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order already has a rider' });
        if (order.kind === 'gate' && me.verification.status !== 'approved') return sendJson(res, 400, { error: 'Main gate pickups are only for riders whose verification is approved' });
        if (order.passedBy.includes(me.id)) return sendJson(res, 400, { error: 'You passed this order, so you cannot accept it' });
        if (!me.locationAllowed) return sendJson(res, 400, { error: 'Live location must be on to take orders. Please allow live location in the rider app and try again' });
        lockOrder(order, me, order.deliveryCharge);
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'ask-code') {
        /* The rider is at the main gate and the Zomato or Swiggy person
           wants a handover code. Asking sends the customer a prompt on
           his tracking screen. No code exists before this moment. */
        if (order.riderId !== me.id) return sendJson(res, 403, { error: 'This order belongs to another rider' });
        if (order.kind !== 'gate') return sendJson(res, 400, { error: 'This order has no handover code' });
        if (order.status !== 'accepted') return sendJson(res, 400, { error: 'You can ask for the code once you have accepted the pickup' });
        if (!order.codeAskedAt) order.codeAskedAt = Date.now();
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'pickup') {
        if (order.riderId !== me.id) return sendJson(res, 403, { error: 'This order belongs to another rider' });
        if (order.status !== 'accepted') return sendJson(res, 400, { error: 'This order is not waiting for pickup' });
        if (me.verification.status !== 'approved') {
          const why = me.verification.status === 'pending' ? 'Your documents and selfie video are still being checked' :
            me.verification.status === 'rejected' ? 'Your verification was not approved. Please check your documents and send them again' :
            'Please send your documents and selfie video and wait for approval before your first pickup';
          return sendJson(res, 400, { error: why });
        }
        if (!me.locationAllowed) return sendJson(res, 400, { error: 'Live location must be on to complete a pickup. Please allow live location in the rider app and try again' });
        if (order.kind === 'gate' && order.codeAskedAt && !order.handoverCode) {
          return sendJson(res, 400, { error: 'The customer has not sent the handover code yet. Please wait for the code before collecting the food' });
        }
        if (!validPhoto(body.photo)) return sendJson(res, 400, { error: 'Please add a photo of the picked order to complete the pickup' });
        if (order.kind === 'gate') {
          /* Nothing is fronted at the gate: the customer already paid
             Zomato or Swiggy for the food itself. */
          order.fronted = 0;
          /* The handover code has done its job. Clear it. */
          order.handoverCode = null;
          order.codeAskedAt = null;
        } else {
          const fronted = parseInt(body.fronted, 10);
          order.fronted = Number.isFinite(fronted) && fronted > 0 ? fronted : order.foodTotal;
        }
        order.pickupPhoto = body.photo;
        order.status = 'picked';
        order.pickedAt = Date.now();
        /* The drop deadline starts now, with the current Check Centre
           settings frozen onto this order. */
        order.dropLimitMinutes = state.settings.dropLimitMinutes;
        order.latePerMinute = state.settings.latePerMinute;
        order.deadlineAt = order.pickedAt + state.settings.dropLimitMinutes * 60000;
        order.withinCircleAt = null;
        order.deduction = 0;
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'location') {
        if (order.riderId !== me.id) return sendJson(res, 403, { error: 'This order belongs to another rider' });
        if (order.status !== 'accepted' && order.status !== 'picked') return sendJson(res, 400, { error: 'Location sharing runs while you have an order in hand' });
        const lat = parseFloat(body.lat);
        const lng = parseFloat(body.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return sendJson(res, 400, { error: 'Location not received' });
        const plot = routeProgress(order, lat, lng);
        order.riderLocation = { lat, lng, progress: plot.progress, remainingKm: plot.remainingKm, updatedAt: Date.now() };
        /* Real distance to the drop point. The first time it comes
           within 500 metres after pickup, the late deduction stops
           growing and the moment is recorded. */
        const dropLl = dropLatLngOf(order);
        order.dropDistanceM = Math.round(haversineM(lat, lng, dropLl.lat, dropLl.lng));
        if (order.status === 'picked' && order.dropDistanceM <= 500 && !order.withinCircleAt) {
          order.withinCircleAt = Date.now();
        }
        save();
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'deliver') {
        if (order.riderId !== me.id) return sendJson(res, 403, { error: 'This order belongs to another rider' });
        if (order.status !== 'picked') return sendJson(res, 400, { error: 'Please pick up the order before delivering it' });
        if (!validPhoto(body.photo)) return sendJson(res, 400, { error: 'Please add a photo at the drop point to complete the delivery' });
        /* Delivery opens only within 500 metres of the drop point,
           judged on the rider's last shared live location. */
        const loc = order.riderLocation;
        if (!loc || typeof loc.lat !== 'number' || typeof loc.lng !== 'number') {
          return sendJson(res, 400, { error: 'Delivery needs your live location. Please keep live location on, let it update once, and try again' });
        }
        const dropLl = dropLatLngOf(order);
        const distM = Math.round(haversineM(loc.lat, loc.lng, dropLl.lat, dropLl.lng));
        order.dropDistanceM = distM;
        if (distM > 500) {
          save();
          return sendJson(res, 400, { error: 'You are about ' + distM + ' metres from the customer. Delivery opens when you are within 500 metres of the drop point' });
        }
        if (!order.withinCircleAt) order.withinCircleAt = loc.updatedAt || Date.now();
        /* The deduction is final now: it stopped growing when the
           rider first entered the 500 metre circle. */
        order.deduction = liveDeduction(order);
        order.deliveryPhoto = body.photo;
        order.status = 'confirming';
        order.deliveredAt = Date.now();
        const settlement = {
          id: 's' + (++state.seq.settlement),
          riderId: me.id, riderName: me.name,
          orderId: order.id, orderNumber: order.number,
          fronted: order.fronted, deliveryCharge: order.deliveryCharge,
          deduction: order.deduction || 0,
          total: order.fronted + order.deliveryCharge - (order.deduction || 0),
          status: 'confirming', createdAt: order.deliveredAt,
          releaseAt: order.deliveredAt + RELEASE_SECONDS * 1000,
          releasedAt: null, settledAt: null, refundedAt: null, disputeResolution: null,
        };
        state.settlements.push(settlement);
        const key = (order.kind === 'gate' ? 'gate' : order.shopId) + '|' + order.dropPoint;
        if (!state.routeStats[key]) state.routeStats[key] = { charges: [] };
        state.routeStats[key].charges.push(order.deliveryCharge);
        save();
        return sendJson(res, 200, { order: publicOrder(order, session), settlement });
      }
    }
  }

  /* -------- Admin -------- */
  if (session.kind === 'admin') {
    if (method === 'GET' && url.pathname === '/api/admin/overview') {
      const held = state.orders.filter((o) => ['broadcast', 'accepted', 'picked', 'confirming', 'disputed'].includes(o.status)).reduce((a, o) => a + o.paidAmount, 0);
      const payable = state.settlements.filter((s) => s.status === 'payable').reduce((a, s) => a + s.total, 0);
      const settled = state.settlements.filter((s) => s.status === 'settled').reduce((a, s) => a + s.total, 0);
      return sendJson(res, 200, {
        riders: state.riders.map((r) => ({ id: r.id, name: r.name, mobile: r.mobile, verification: r.verification }))
          .concat(state.users.filter((u) => u.verification && u.verification.status !== 'none')
            .map((u) => ({ id: u.id, name: u.name, mobile: u.mobile, verification: u.verification }))),
        orders: state.orders.slice().reverse().map((o) => publicOrder(o, session)),
        settlements: state.settlements.slice().reverse(),
        totals: { held, payable, settled },
        settings: state.settings,
      });
    }
    if (method === 'POST' && url.pathname === '/api/admin/settings') {
      const timeOk = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ''));
      if (body.gateOpen !== undefined) {
        if (!timeOk(body.gateOpen)) return sendJson(res, 400, { error: 'Gate opening time must look like 07:00' });
        state.settings.gateOpen = String(body.gateOpen);
      }
      if (body.gateClose !== undefined) {
        if (!timeOk(body.gateClose)) return sendJson(res, 400, { error: 'Gate closing time must look like 22:00' });
        state.settings.gateClose = String(body.gateClose);
      }
      if (body.dropLimitMinutes !== undefined) {
        const v = parseInt(body.dropLimitMinutes, 10);
        if (!Number.isFinite(v) || v < 0 || v > 240) return sendJson(res, 400, { error: 'Drop limit must be between 0 and 240 minutes' });
        state.settings.dropLimitMinutes = v;
      }
      if (body.latePerMinute !== undefined) {
        const v = parseInt(body.latePerMinute, 10);
        if (!Number.isFinite(v) || v < 0 || v > 100) return sendJson(res, 400, { error: 'Late deduction must be between Rs 0 and Rs 100 per minute' });
        state.settings.latePerMinute = v;
      }
      save();
      return sendJson(res, 200, { settings: state.settings });
    }
    if (method === 'POST' && url.pathname === '/api/admin/verify') {
      const rider = state.riders.find((r) => r.id === String(body.riderId || '')) || state.users.find((u) => u.id === String(body.riderId || ''));
      if (!rider) return sendJson(res, 404, { error: 'Rider not found' });
      const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : null;
      if (!decision) return sendJson(res, 400, { error: 'Decision must be approved or rejected' });
      if (rider.verification.status !== 'pending') return sendJson(res, 400, { error: 'This rider has no verification waiting for a check' });
      rider.verification.status = decision;
      rider.verification.decidedAt = Date.now();
      if (body.reason) rider.verification.reason = String(body.reason).slice(0, 200);
      /* A newly approved partner starts with rider mode on, so the
         demo flow works end to end. */
      if (decision === 'approved') rider.riderMode = true;
      save();
      return sendJson(res, 200, { rider: { id: rider.id, name: rider.name, verification: rider.verification } });
    }
    if (method === 'POST' && url.pathname === '/api/admin/settle') {
      const settlement = state.settlements.find((s) => s.id === String(body.settlementId || ''));
      if (!settlement) return sendJson(res, 404, { error: 'Settlement not found' });
      if (settlement.status !== 'payable') return sendJson(res, 400, { error: 'This settlement is not payable right now' });
      settlement.status = 'settled';
      settlement.settledAt = Date.now();
      save();
      return sendJson(res, 200, { settlement });
    }
    if (method === 'POST' && url.pathname === '/api/admin/dispute') {
      const settlement = state.settlements.find((s) => s.id === String(body.settlementId || ''));
      if (!settlement) return sendJson(res, 404, { error: 'Settlement not found' });
      if (settlement.status !== 'disputed') return sendJson(res, 400, { error: 'This settlement is not in a dispute' });
      const order = state.orders.find((o) => o.id === settlement.orderId);
      if (body.action === 'pay-rider') {
        settlement.status = 'payable';
        settlement.disputeResolution = { action: 'pay-rider', at: Date.now() };
        if (order && order.status === 'disputed') order.status = 'delivered';
      } else if (body.action === 'refund-customer') {
        settlement.status = 'refunded';
        settlement.refundedAt = Date.now();
        settlement.disputeResolution = { action: 'refund-customer', at: Date.now() };
        if (order && order.status === 'disputed') { order.status = 'refunded'; order.refundAmount = order.paidAmount; }
      } else {
        return sendJson(res, 400, { error: 'Action must be pay-rider or refund-customer' });
      }
      save();
      return sendJson(res, 200, { settlement });
    }
  }

  return sendJson(res, 404, { error: 'Not found' });
}

/* ---------------- Static files ---------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, url) {
  let filePath;
  if (url.pathname === '/' || url.pathname === '/index.html') filePath = path.join(PUBLIC_DIR, 'index.html');
  else if (url.pathname === '/rider') {
    /* There is no separate rider side any more. The delivery partner
       lives inside the customer app, on the Delivery screen, so the
       old rider entry lands there. */
    res.writeHead(302, { Location: '/#delivery' });
    return res.end();
  }
  else if (url.pathname === '/admin') filePath = path.join(PUBLIC_DIR, 'admin.html');
  else {
    const clean = path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, '');
    filePath = path.join(PUBLIC_DIR, clean);
    if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(filePath).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (ext === '.html' || ext === '.js' || ext === '.css' || ext === '.webmanifest') headers['Cache-Control'] = 'no-cache';
    res.writeHead(200, headers);
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    api(req, res, url).catch(() => { try { sendJson(res, 500, { error: 'Something went wrong' }); } catch (e) {} });
  } else {
    serveStatic(req, res, url);
  }
});

server.listen(PORT, () => {
  console.log('JustEat running at http://localhost:' + PORT);
});
