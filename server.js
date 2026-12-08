/**
 * Foodent campus delivery app.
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
/* After a rider accepts, the customer has this long to pay the
   complete money into the app before the rider is freed and the
   request goes back to broadcast. Sam set it to 3 minutes. */
const PAY_WINDOW_SECONDS = parseInt(process.env.JUSTEAT_PAY_SECONDS || '180', 10);
/* Razorpay TEST mode keys come from the environment only. The secret
   is never hardcoded, never logged and never sent to a client. When
   either key is missing the app runs its built in payment simulation
   instead, so the whole flow can be tested end to end. */
const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const PAYMENT_MODE = (RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET) ? 'razorpay' : 'simulation';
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
    code: 'CC01',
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
/* The drop points in use. When the Check Centre has saved its own
   locations from the admin map editor, those live on the state and
   win; until then the built in list above is used, so older state
   files and a fresh install behave exactly as before. */
function activePlaces() {
  return (Array.isArray(state.locations) && state.locations.length) ? state.locations : PLACES;
}
function pointByName(name) { return activePlaces().find((p) => p.name === name); }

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

/* Main gate pickup charge. The system sets it, the customer does not:
   a base by item size (Small Rs 15, Medium Rs 25, Large Rs 40) plus
   Rs 10 per kilometre of real gate to drop distance. The parts are
   kept on the order so the customer can see how the charge was set. */
const GATE_SIZES = ['small', 'medium', 'large'];
const GATE_SIZE_BASE = { small: 15, medium: 25, large: 40 };
const GATE_PER_KM = 10;
const GATE_FRAGILE_FEE = 10;
function gateChargeFor(dropPoint, size, fragile) {
  const gate = pointByName('Campus Main Gate');
  const drop = pointByName(dropPoint);
  const sizeBase = GATE_SIZE_BASE[size] || GATE_SIZE_BASE.small;
  const fragileFee = fragile ? GATE_FRAGILE_FEE : 0;
  if (!gate || !drop) return { sizeBase, distanceKm: 0, distancePart: 0, fragileFee, total: sizeBase + fragileFee };
  const g = toLatLng(gate.x, gate.y);
  const d = toLatLng(drop.x, drop.y);
  const distanceKm = Math.round(haversineM(g.lat, g.lng, d.lat, d.lng) / 10) / 100;
  const distancePart = Math.round(distanceKm * GATE_PER_KM);
  const total = Math.min(MAX_CHARGE, Math.max(MIN_CHARGE, sizeBase + distancePart + fragileFee));
  return { sizeBase, distanceKm, distancePart, fragileFee, total };
}

/* A rider's ratings live on his delivered orders. */
function riderRatingSummary(riderId) {
  let count = 0;
  let sum = 0;
  for (const o of state.orders) {
    if (o.riderId === riderId && typeof o.riderRating === 'number') { count++; sum += o.riderRating; }
  }
  return { count, average: count ? Math.round((sum / count) * 10) / 10 : null };
}

/* Completed deliveries for a rider: orders he carried into the
   confirming window or beyond. */
function riderDeliveryCount(riderId) {
  let n = 0;
  for (const o of state.orders) {
    if (o.riderId === riderId && (o.status === 'confirming' || o.status === 'delivered')) n++;
  }
  return n;
}

/* The rating block shown for a rider (Sam, 5 Dec 2026). Ratings are
   collected after every delivery, but the average is only shown
   once the rider has completed at least 5 deliveries. Before that
   he is shown as a new delivery partner. */
function riderRatingDisplay(riderId) {
  const summary = riderRatingSummary(riderId);
  const deliveries = riderDeliveryCount(riderId);
  return {
    count: summary.count,
    deliveries,
    average: deliveries >= 5 ? summary.average : null,
    isNew: deliveries < 5,
  };
}

/* Create an order on Razorpay for a payment the customer is about to
   make. Amounts go over in paise. Only called in razorpay mode. */
function createRazorpayOrder(amountRupees, receipt) {
  const https = require('https');
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ amount: Math.round(amountRupees * 100), currency: 'INR', receipt: String(receipt).slice(0, 40), payment_capture: 1 });
    const auth = Buffer.from(RAZORPAY_KEY_ID + ':' + RAZORPAY_KEY_SECRET).toString('base64');
    const req = https.request({
      hostname: 'api.razorpay.com', path: '/v1/orders', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Basic ' + auth, 'Content-Length': Buffer.byteLength(payload) },
    }, (resp) => {
      let data = '';
      resp.on('data', (c) => { data += c; });
      resp.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (resp.statusCode >= 200 && resp.statusCode < 300 && parsed.id) resolve(parsed);
          else reject(new Error('Razorpay could not create the payment'));
        } catch (e) { reject(new Error('Razorpay could not create the payment')); }
      });
    });
    req.on('error', () => reject(new Error('Razorpay could not be reached')));
    req.write(payload);
    req.end();
  });
}

/* The signature Razorpay sends back is an HMAC of the razorpay order
   id and the payment id, keyed with the secret. */
function razorpaySignatureOk(orderId, paymentId, signature) {
  if (!orderId || !paymentId || !signature) return false;
  const expected = crypto.createHmac('sha256', RAZORPAY_KEY_SECRET).update(orderId + '|' + paymentId).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
  } catch (e) { return false; }
}

/* The customer payment has landed. For a normal order the rider
   may go and buy now. For a gate parcel, which is paid before the
   rider search runs, the request only starts broadcasting now. */
function applyPayment(order) {
  order.paidAt = Date.now();
  if (order.status === 'awaiting_prepay') {
    order.status = 'broadcast';
    order.roundStartedAt = Date.now();
    pushNotification('gate', 'New main gate pickup for ' + order.dropPoint, order.id);
  } else {
    order.status = 'accepted';
  }
  order.payDeadlineAt = null;
}

/* The customer accepted and paid the Ask more difference at the
   gate: the higher charge becomes the final charge. */
function applyAskMorePaid(order) {
  order.deliveryCharge = order.askMore.newCharge;
  order.paidAmount += order.askMore.extra;
  order.actualSize = order.askMore.actualSize;
  order.chargeBreakdown = gateChargeFor(order.dropPoint, order.askMore.actualSize, order.fragile);
  order.askMore.status = 'paid';
  order.askMore.paidAt = Date.now();
}

/* One step up or down the size ladder, clamped at both ends. Used
   when the rider records the actual parcel size at the gate. */
function shiftSize(size, dir) {
  const i = GATE_SIZES.indexOf(size);
  const d = dir === 'up' ? 1 : dir === 'down' ? -1 : 0;
  return GATE_SIZES[Math.min(GATE_SIZES.length - 1, Math.max(0, i + d))];
}

/* ---------------- State ---------------- */

/* Check Centre settings. The main gate pickup hours and the delivery
   target time all live here so Sam can change them any time from the
   admin. Defaults: gate pickup 7:00 AM to 10:00 PM, delivery target
   10 minutes from pickup. There is no late deduction: the rider
   always receives the full delivery charge (Sam, 2026-12-08). The
   target minutes stay in the dropLimitMinutes field, its old name. */
function defaultSettings() {
  return {
    gateOpen: '07:00',
    gateClose: '22:00',
    dropLimitMinutes: parseInt(process.env.JUSTEAT_DROP_LIMIT_MINUTES || '10', 10),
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
    locations: null, // admin edited drop points; null means use the built in PLACES list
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
/* Settings saved by older builds may still carry the late deduction
   rate. It is retired now, so drop it; the rest of the saved settings
   load exactly as before. */
if (state.settings.latePerMinute !== undefined) delete state.settings.latePerMinute;
if (typeof state.settings.dropLimitMinutes !== 'number') state.settings.dropLimitMinutes = defaultSettings().dropLimitMinutes;
if (state.locations === undefined) state.locations = null;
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
/* Redesign 4 fields on orders saved by older builds. */
for (const o of state.orders) {
  if (!Array.isArray(o.issues)) o.issues = [];
  if (o.payDeadlineAt === undefined) o.payDeadlineAt = null;
  if (o.paidAt === undefined) o.paidAt = null;
  if (o.reachedAt === undefined) o.reachedAt = null;
  if (o.riderRating === undefined) o.riderRating = null;
  if (o.actualSize === undefined) o.actualSize = null;
  if (!Array.isArray(o.gateDeclines)) o.gateDeclines = [];
  if (o.pendingCandidate === undefined) o.pendingCandidate = null;
  if (o.lastDeclinedRiderId === undefined) o.lastDeclinedRiderId = null;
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

/* The live ETA in minutes for an order on its way. It is worked out
   from the rider's last shared location and the drop point: the
   straight line distance, a road factor of 1.3, and an assumed speed
   of 12 km/h, which is 200 metres per minute. Before the first
   location fix after pickup there is nothing to measure, so the
   delivery target itself is shown. There is no late deduction in
   this app: the timer is information only and the rider always
   receives the full delivery charge (Sam, 2026-12-08). */
function liveEtaMinutes(order) {
  if (!order.pickedAt) return null;
  const loc = order.riderLocation;
  if (loc && typeof loc.lat === 'number' && typeof loc.lng === 'number' && loc.updatedAt >= order.pickedAt) {
    const dropLl = dropLatLngOf(order);
    const distanceM = haversineM(loc.lat, loc.lng, dropLl.lat, dropLl.lng);
    return Math.max(1, Math.ceil(distanceM * 1.3 / 200));
  }
  return typeof order.dropLimitMinutes === 'number' ? order.dropLimitMinutes : null;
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
    /* The payment window after acceptance. If the customer has not
       paid the complete money inside it, the rider is freed and the
       request returns to broadcast for other riders. The rider who
       waited is passed over for this request, so the same window
       cannot simply restart with him. */
    if (order.status === 'awaiting_payment' && order.payDeadlineAt && now > order.payDeadlineAt) {
      if (order.riderId && !order.passedBy.includes(order.riderId)) order.passedBy.push(order.riderId);
      order.riderId = null;
      order.status = 'broadcast';
      order.acceptedAt = null;
      order.payDeadlineAt = null;
      order.paidAt = null;
      order.roundStartedAt = now;
      order.counters.forEach((c) => { if (c.status === 'pending') c.status = 'void'; });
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
    /* The payment window after acceptance, and how payments run:
       razorpay when the keys are set on the server, the built in
       simulation when they are not. Only the public key id is ever
       exposed, never the secret. */
    paySeconds: PAY_WINDOW_SECONDS,
    payDeadlineAt: order.payDeadlineAt || null,
    paidAt: order.paidAt || null,
    paymentMode: PAYMENT_MODE,
    razorpayKeyId: PAYMENT_MODE === 'razorpay' ? RAZORPAY_KEY_ID : null,
    /* Gate pickup item facts. The charge is fixed at acceptance from
       the declared size, the distance and the fragile fee, and it
       never changes afterwards. The rider records the actual size
       at the gate for the record only. */
    itemType: order.itemType || null,
    declaredSize: order.declaredSize || null,
    actualSize: order.actualSize || null,
    size: order.size || null,
    fragile: !!order.fragile,
    chargeBreakdown: order.chargeBreakdown || null,
    gateDeclines: order.gateDeclines || [],
    askMore: order.askMore || null,
    effortFee: order.effortFee || 0,
    reachedAt: order.reachedAt || null,
    issues: order.issues || [],
    riderRating: typeof order.riderRating === 'number' ? order.riderRating : null,
    customerName: order.customerName,
    /* Delivery timer, live ETA and the 500 metre circle. The timer
       starts at pickup with the target frozen from the settings; the
       time shown recalculates live from the rider's distance to the
       drop point. The deduction field stays in the payload for
       compatibility and is always 0: no money is ever cut. */
    deadlineAt: order.deadlineAt || null,
    dropLimitMinutes: typeof order.dropLimitMinutes === 'number' ? order.dropLimitMinutes : null,
    targetMinutes: typeof order.dropLimitMinutes === 'number' ? order.dropLimitMinutes : null,
    etaMinutes: order.status === 'picked' ? liveEtaMinutes(order) : null,
    deduction: 0,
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
    const display = riderRatingDisplay(order.riderId);
    out.riderRatingCount = display.count;
    out.riderDeliveries = display.deliveries;
    out.riderIsNew = display.isNew;
    out.riderRatingAvg = display.average;
    out.acceptedAt = order.acceptedAt || null;
    out.pickedAt = order.pickedAt || null;
    out.deliveredAt = order.deliveredAt || null;
    out.fronted = order.fronted;
    /* The rider position reaches the customer only from pickup onwards. */
    if ((order.status === 'picked' || order.status === 'confirming') && order.riderLocation) {
      out.riderLocation = order.riderLocation;
    }
  }
  /* The rider waiting for the customer's confirmation, if any. He
     is not locked in yet: the customer must agree first. */
  if (order.pendingCandidate) {
    const pc = order.pendingCandidate;
    const display = riderRatingDisplay(pc.riderId);
    out.pendingCandidate = {
      riderId: pc.riderId,
      riderName: pc.riderName,
      charge: pc.charge,
      extra: pc.extra || 0,
      isCounter: !!pc.counterId,
      pickupDistanceM: typeof pc.pickupDistanceM === 'number' ? pc.pickupDistanceM : null,
      riderDeliveries: display.deliveries,
      riderRatingAvg: display.average,
      riderIsNew: display.isNew,
      at: pc.at,
    };
  } else {
    out.pendingCandidate = null;
  }
  /* A rider the customer did not confirm sees that on his own list
     while the request is still open. */
  if (viewer && order.lastDeclinedRiderId && order.lastDeclinedRiderId === viewer.id && order.status === 'broadcast') {
    out.youWereDeclined = true;
  }
  if (order.pickupPhoto) out.pickupPhoto = order.pickupPhoto;
  if (order.deliveryPhoto) out.deliveryPhoto = order.deliveryPhoto;
  if (order.status === 'confirming') out.confirmEndsAt = order.deliveredAt + RELEASE_SECONDS * 1000;
  if (order.dispute) out.dispute = order.dispute;
  if (order.cancelledAt) out.cancelledAt = order.cancelledAt;
  if (order.refundAmount) out.refundAmount = order.refundAmount;
  return out;
}

/* A rider who taps accept or sends a counter is only a candidate
   until the customer agrees (Sam, 5 Dec 2026). The order stays in
   broadcast with this candidate on it, so other riders can see it
   is waiting for the customer and cannot become candidates too.
   The payment window does not start here: it starts in lockOrder,
   at the customer's agree. The rider's distance to the pickup
   point is worked out from the position he sends with his tap. */
function setCandidate(order, rider, charge, counterId, body) {
  let pickupDistanceM = null;
  const lat = parseFloat(body && body.lat);
  const lng = parseFloat(body && body.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    const fromPlace = pickupXY(order);
    if (fromPlace) {
      const pl = toLatLng(fromPlace.x, fromPlace.y);
      pickupDistanceM = Math.round(haversineM(lat, lng, pl.lat, pl.lng));
    }
  }
  order.counters.forEach((c) => { if (c.status === 'pending' && c.id !== counterId) c.status = 'void'; });
  order.pendingCandidate = {
    riderId: rider.id,
    riderName: rider.name,
    charge,
    extra: counterId ? charge - order.deliveryCharge : 0,
    counterId: counterId || null,
    pickupDistanceM,
    at: Date.now(),
  };
}

/* The customer's decision, or the rider stepping back, ends the
   candidacy. A counter that carried the candidacy is marked with
   the same outcome. */
function clearCandidate(order, outcome) {
  const pc = order.pendingCandidate;
  if (!pc) return;
  if (pc.counterId) {
    const c = order.counters.find((x) => x.id === pc.counterId);
    if (c && c.status === 'pending') c.status = outcome === 'accepted' ? 'accepted' : 'void';
  }
  order.pendingCandidate = null;
}

/* Locking an order no longer completes the acceptance. The order
   waits for the customer's payment, and only a paid order can be
   picked up. If the window runs out unpaid, refreshStates frees
   the rider and the request broadcasts again. */
function lockOrder(order, rider, charge) {
  order.riderId = rider.id;
  order.deliveryCharge = charge;
  order.paidAmount = order.foodTotal + charge;
  order.acceptedAt = Date.now();
  order.counters.forEach((c) => { if (c.status === 'pending') c.status = 'void'; });
  if (order.paidAt) {
    /* The money is already held from an earlier acceptance (a gate
       rider declined at the gate and the request broadcast again).
       The new rider starts at once, with no second payment. */
    order.status = 'accepted';
    order.payDeadlineAt = null;
  } else {
    order.status = 'awaiting_payment';
    order.payDeadlineAt = Date.now() + PAY_WINDOW_SECONDS * 1000;
  }
}

/* ---------------- API ---------------- */

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;
  const body = (method === 'POST') ? await readBody(req) : {};
  refreshStates();

  /* Shops and suggestion are public */
  if (method === 'GET' && url.pathname === '/api/shops') {
    const places = activePlaces();
    const pointCoords = {};
    places.forEach((p) => { pointCoords[p.name] = toLatLng(p.x, p.y); });
    const shopsOut = SHOPS.map((s) => Object.assign({}, s, toLatLng(s.x, s.y)));
    const placeOut = (p) => ({ name: p.name, type: p.type, lat: toLatLng(p.x, p.y).lat, lng: toLatLng(p.x, p.y).lng });
    return sendJson(res, 200, {
      shops: shopsOut,
      points: places.filter((p) => p.type === 'point').map((p) => p.name),
      pointCoords,
      hostels: places.filter((p) => p.type === 'hostel').map(placeOut),
      pgs: places.filter((p) => p.type === 'pg').map(placeOut),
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
  /* The gate pickup charge preview: the system set charge for a
     hostel, a size and the fragile choice, with every part shown. */
  if (method === 'GET' && url.pathname === '/api/gate-charge') {
    const place = pointByName(url.searchParams.get('dropPoint') || '');
    if (!place || place.type !== 'hostel') return sendJson(res, 400, { error: 'Main gate pickup delivers only to a hostel. Please choose your hostel as the delivery point' });
    const size = String(url.searchParams.get('size') || 'small');
    if (!GATE_SIZES.includes(size)) return sendJson(res, 400, { error: 'Please choose a size: small, medium or large' });
    const fragile = url.searchParams.get('fragile') === '1';
    const c = gateChargeFor(place.name, size, fragile);
    return sendJson(res, 200, { size, sizeBase: c.sizeBase, distanceKm: c.distanceKm, distancePart: c.distancePart, fragileFee: c.fragileFee, charge: c.total });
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
        payDeadlineAt: null,
        paidAt: null,
        pendingCandidate: null,
        lastDeclinedRiderId: null,
        lastDeclinedAt: null,
        reachedAt: null,
        issues: [],
        riderRating: null,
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
      /* The customer declares what is arriving: food or a parcel, the
         expected size, and whether it is fragile. The system sets the
         charge from the declared size and the gate to hostel
         distance, plus a small fragile care fee when marked. The
         charge is fixed from here on and never changes, whatever
         size the parcel turns out to be at the gate. */
      const itemType = body.itemType === 'parcel' ? 'parcel' : body.itemType === undefined || body.itemType === 'food' ? 'food' : null;
      if (!itemType) return sendJson(res, 400, { error: 'Please choose what is arriving: food or a parcel' });
      const size = body.size === undefined ? 'small' : String(body.size);
      if (!GATE_SIZES.includes(size)) return sendJson(res, 400, { error: 'Please choose a size: small, medium or large' });
      const fragile = body.fragile === true;
      const breakdown = gateChargeFor(place.name, size, fragile);
      const charge = breakdown.total;
      const ll = toLatLng(place.x, place.y);
      const order = {
        id: 'o' + (++state.seq.order),
        number: 'JE' + (1000 + state.seq.order),
        kind: 'gate',
        itemType,
        declaredSize: size,
        actualSize: null,
        size,
        fragile,
        chargeBreakdown: breakdown,
        gateDeclines: [],
        askMore: null,
        effortFee: 0,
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
        /* A parcel is paid before the rider search runs: it waits in
           awaiting_prepay until the expected amount is in. Food
           broadcasts at once and follows the pay after accept flow. */
        status: itemType === 'parcel' ? 'awaiting_prepay' : 'broadcast',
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
        payDeadlineAt: null,
        paidAt: null,
        pendingCandidate: null,
        lastDeclinedRiderId: null,
        lastDeclinedAt: null,
        reachedAt: null,
        issues: [],
        riderRating: null,
        createdAt: Date.now(),
        roundStartedAt: Date.now(),
      };
      state.orders.push(order);
      if (itemType === 'food') pushNotification('gate', 'New main gate pickup for ' + order.dropPoint, order.id);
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

    const actionMatch = url.pathname.match(/^\/api\/orders\/(\w+)\/(cancel|raise|confirm-rider|decline-rider|not-received|send-code|pay|rate|payment-order|payment-verify|ask-more-pay|ask-more-refuse)$/);
    if (method === 'POST' && actionMatch) {
      const order = state.orders.find((o) => o.id === actionMatch[1] && o.customerId === me.id);
      if (!order) return sendJson(res, 404, { error: 'Order not found' });
      const action = actionMatch[2];
      if (action === 'cancel') {
        if (order.status !== 'broadcast' && order.status !== 'awaiting_payment' && order.status !== 'awaiting_prepay') return sendJson(res, 400, { error: 'A rider has accepted this order. It cannot be cancelled now and no refund is given after acceptance' });
        const wasUnpaidParcel = order.status === 'awaiting_prepay';
        order.status = 'cancelled';
        order.cancelledAt = Date.now();
        /* Nothing was paid on an unpaid parcel request, so nothing
           is refunded there. Everywhere else the full amount the
           order carries comes back, as before. */
        order.refundAmount = wasUnpaidParcel ? 0 : order.paidAmount;
        order.payDeadlineAt = null;
        order.pendingCandidate = null;
        order.counters.forEach((c) => { if (c.status === 'pending') c.status = 'void'; });
        save();
        return sendJson(res, 200, { order: publicOrder(order, session), refundAmount: order.refundAmount });
      }
      if (action === 'pay') {
        /* The simulation payment step, used when no Razorpay keys are
           set. A failed payment changes nothing: the rider keeps
           waiting and the 3 minute window keeps running. A paid
           order unlocks the rider at once. In razorpay mode the
           client uses payment-order and payment-verify instead. A
           gate parcel also pays here, before its rider search. */
        if (PAYMENT_MODE === 'razorpay') return sendJson(res, 400, { error: 'Please complete this payment in the Razorpay window' });
        if (order.status !== 'awaiting_payment' && order.status !== 'awaiting_prepay') return sendJson(res, 400, { error: 'This order is not waiting for payment' });
        if (body.outcome === 'failure') return sendJson(res, 400, { error: 'Payment failed. Your rider is still waiting and the payment window is still open. Please try again.' });
        applyPayment(order);
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'payment-order') {
        if (PAYMENT_MODE !== 'razorpay') return sendJson(res, 400, { error: 'Razorpay is not connected. The simulation payment is used instead' });
        const forAskMore = body.purpose === 'ask-more';
        if (forAskMore) {
          if (!order.askMore || order.askMore.status !== 'pending') return sendJson(res, 400, { error: 'There is no extra payment waiting on this order' });
          try {
            const rz = await createRazorpayOrder(order.askMore.extra, order.number + 'X');
            order.askMore.paymentRef = rz.id;
            save();
            return sendJson(res, 200, { keyId: RAZORPAY_KEY_ID, razorpayOrderId: rz.id, amount: order.askMore.extra, currency: 'INR' });
          } catch (e) {
            return sendJson(res, 400, { error: e.message || 'Razorpay could not create the payment' });
          }
        }
        if (order.status !== 'awaiting_payment' && order.status !== 'awaiting_prepay') return sendJson(res, 400, { error: 'This order is not waiting for payment' });
        try {
          const rz = await createRazorpayOrder(order.paidAmount, order.number);
          order.paymentRef = rz.id;
          save();
          return sendJson(res, 200, { keyId: RAZORPAY_KEY_ID, razorpayOrderId: rz.id, amount: order.paidAmount, currency: 'INR' });
        } catch (e) {
          return sendJson(res, 400, { error: e.message || 'Razorpay could not create the payment' });
        }
      }
      if (action === 'payment-verify') {
        if (PAYMENT_MODE !== 'razorpay') return sendJson(res, 400, { error: 'Razorpay is not connected. The simulation payment is used instead' });
        const forAskMore = body.purpose === 'ask-more';
        if (forAskMore && (!order.askMore || order.askMore.status !== 'pending')) return sendJson(res, 400, { error: 'There is no extra payment waiting on this order' });
        if (!forAskMore && order.status !== 'awaiting_payment' && order.status !== 'awaiting_prepay') return sendJson(res, 400, { error: 'This order is not waiting for payment' });
        if (!razorpaySignatureOk(String(body.razorpayOrderId || ''), String(body.razorpayPaymentId || ''), String(body.signature || ''))) {
          return sendJson(res, 400, { error: 'Payment could not be verified. Your rider is still waiting and the payment window is still open. Please try again.' });
        }
        if (forAskMore) applyAskMorePaid(order); else applyPayment(order);
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'ask-more-pay') {
        /* The simulation step for the Ask more difference at the
           gate. Failure keeps the rider waiting at the gate. */
        if (PAYMENT_MODE === 'razorpay') return sendJson(res, 400, { error: 'Please complete this payment in the Razorpay window' });
        if (!order.askMore || order.askMore.status !== 'pending') return sendJson(res, 400, { error: 'There is no extra payment waiting on this order' });
        if (body.outcome === 'failure') return sendJson(res, 400, { error: 'Payment failed. Your rider is still waiting at the gate. Please try again.' });
        applyAskMorePaid(order);
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'ask-more-refuse') {
        /* The customer will not pay the difference for a bigger
           parcel. The order closes here: he is refunded what he
           paid minus Rs 5, and the Rs 5 is the rider effort fee for
           travelling to the gate, payable to the rider at once. */
        if (!order.askMore || order.askMore.status !== 'pending') return sendJson(res, 400, { error: 'There is no extra payment waiting on this order' });
        order.askMore.status = 'refused';
        order.effortFee = 5;
        order.refundAmount = order.paidAmount - 5;
        order.status = 'cancelled';
        order.cancelledAt = Date.now();
        if (order.riderId) {
          const rider = state.riders.find((r) => r.id === order.riderId) || state.users.find((u) => u.id === order.riderId);
          state.settlements.push({
            id: 's' + (++state.seq.settlement),
            riderId: order.riderId, riderName: rider ? rider.name : '',
            orderId: order.id, orderNumber: order.number,
            fronted: 0, deliveryCharge: 5, deduction: 0, total: 5,
            status: 'payable', kind: 'effort', createdAt: Date.now(),
            releaseAt: Date.now(), releasedAt: Date.now(), settledAt: null, refundedAt: null, disputeResolution: null,
          });
        }
        save();
        return sendJson(res, 200, { order: publicOrder(order, session), refundAmount: order.refundAmount });
      }
      if (action === 'rate') {
        if (order.status !== 'confirming' && order.status !== 'delivered') return sendJson(res, 400, { error: 'You can rate your rider once the delivery is complete' });
        if (typeof order.riderRating === 'number') return sendJson(res, 400, { error: 'You have already rated this rider' });
        const stars = parseInt(body.stars, 10);
        if (!Number.isFinite(stars) || stars < 1 || stars > 5) return sendJson(res, 400, { error: 'Please give between 1 and 5 stars' });
        order.riderRating = stars;
        order.ratedAt = Date.now();
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'raise') {
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order is no longer waiting for a rider' });
        if (order.pendingCandidate) return sendJson(res, 400, { error: 'A rider is waiting for your confirmation. Please decide on him first' });
        const elapsed = Date.now() - order.roundStartedAt;
        if (elapsed < WINDOW_SECONDS * 1000) return sendJson(res, 400, { error: 'Please wait for the current round to finish before raising the price' });
        if (order.deliveryCharge + 5 > MAX_CHARGE) return sendJson(res, 400, { error: 'The delivery charge is already at the maximum of Rs ' + MAX_CHARGE });
        order.deliveryCharge += 5;
        order.paidAmount = order.foodTotal + order.deliveryCharge;
        order.roundStartedAt = Date.now();
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'confirm-rider') {
        /* The customer agrees to the rider who is waiting (Sam,
           5 Dec 2026). Agreeing locks him in, at his counter price
           when the candidacy came from a counter, and the 3 minute
           payment window starts at this moment. A prepaid gate
           parcel goes straight to accepted here, because its money
           is already held, so the rider proceeds to the gate. */
        const pc = order.pendingCandidate;
        if (!pc) return sendJson(res, 400, { error: 'No rider is waiting for your confirmation' });
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order already has a rider' });
        const rider = state.riders.find((r) => r.id === pc.riderId) || state.users.find((u) => u.id === pc.riderId);
        if (!rider) return sendJson(res, 400, { error: 'That rider is not available' });
        clearCandidate(order, 'accepted');
        lockOrder(order, rider, pc.charge);
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'decline-rider') {
        /* The customer says no to the waiting rider. He is passed
           over for this request, he sees he was not confirmed, and
           the request stays open in broadcast for other riders. */
        const pc = order.pendingCandidate;
        if (!pc) return sendJson(res, 400, { error: 'No rider is waiting for your confirmation' });
        clearCandidate(order, 'void');
        if (!order.passedBy.includes(pc.riderId)) order.passedBy.push(pc.riderId);
        order.lastDeclinedRiderId = pc.riderId;
        order.lastDeclinedAt = Date.now();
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
      const display = riderRatingDisplay(me.id);
      return sendJson(res, 200, { rider: { id: me.id, name: me.name, mobile: me.mobile, locationAllowed: !!me.locationAllowed, riderMode: me.riderMode !== false, verification: me.verification, rating: { count: display.count, deliveries: display.deliveries, average: display.average } } });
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
      /* A partner never sees his own orders. An order he is the
         waiting candidate on is also left out here: it sits on his
         own list as waiting for confirmation instead. */
      const open = state.orders.filter((o) => o.status === 'broadcast' && o.customerId !== me.id && !o.passedBy.includes(me.id) &&
        !(o.pendingCandidate && o.pendingCandidate.riderId === me.id) &&
        (o.kind !== 'gate' || me.verification.status === 'approved'));
      return sendJson(res, 200, { requests: open.slice().reverse().map((o) => publicOrder(o, session)), dropLimitMinutes: state.settings.dropLimitMinutes });
    }

    /* Earnings from completed deliveries. The earning on a delivery
       is its full delivery charge; nothing is ever deducted from it.
       The fronted food amount is the rider's own money coming back,
       not earning. */
    if (method === 'GET' && url.pathname === '/api/rider/earnings') {
      const done = state.settlements.filter((s) => s.riderId === me.id && ['confirming', 'payable', 'settled'].includes(s.status));
      const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
      const weekStart = new Date(dayStart);
      weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
      let today = 0;
      let week = 0;
      const lines = done.slice().reverse().map((s) => {
        const o = state.orders.find((x) => x.id === s.orderId);
        const earning = s.deliveryCharge;
        if (s.createdAt >= dayStart.getTime()) today += earning;
        if (s.createdAt >= weekStart.getTime()) week += earning;
        return { orderId: s.orderId, orderNumber: s.orderNumber, dropPoint: o ? o.dropPoint : '', earning, deduction: 0, date: s.createdAt };
      });
      return sendJson(res, 200, { today, week, totalDeliveries: done.length, lines });
    }

    if (method === 'GET' && url.pathname === '/api/rider/mine') {
      /* His locked deliveries, plus orders where he is the waiting
         candidate, plus an order the customer just declined him on
         while it is still open, so he sees he was not confirmed. */
      const mine = state.orders.filter((o) => o.riderId === me.id ||
        (o.pendingCandidate && o.pendingCandidate.riderId === me.id) ||
        (o.lastDeclinedRiderId === me.id && o.status === 'broadcast')).slice().reverse();
      const settlements = state.settlements.filter((s) => s.riderId === me.id).slice().reverse();
      return sendJson(res, 200, { orders: mine.map((o) => publicOrder(o, session)), settlements });
    }

    const riderAction = url.pathname.match(/^\/api\/rider\/orders\/(\w+)\/(accept|pass|counter|withdraw|pickup|location|deliver|ask-code|reach|issue|gate-decline|ask-more)$/);
    if (method === 'POST' && riderAction) {
      const order = state.orders.find((o) => o.id === riderAction[1]);
      if (!order) return sendJson(res, 404, { error: 'Order not found' });
      const action = riderAction[2];

      if (action === 'pass') {
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order is no longer open' });
        /* Passing while he is the waiting candidate ends the
           candidacy as well: he has stepped back from this order. */
        if (order.pendingCandidate && order.pendingCandidate.riderId === me.id) clearCandidate(order, 'void');
        if (!order.passedBy.includes(me.id)) order.passedBy.push(me.id);
        save();
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'withdraw') {
        /* The waiting candidate steps back before the customer has
           decided. The request frees at once for other riders, and
           he is not passed over: stepping back is not a refusal. */
        if (!order.pendingCandidate || order.pendingCandidate.riderId !== me.id) {
          return sendJson(res, 400, { error: 'You are not waiting for confirmation on this order' });
        }
        clearCandidate(order, 'void');
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'counter') {
        if (me.riderMode === false) return sendJson(res, 400, { error: 'Your rider mode is off. Turn rider mode on to take new requests' });
        if (session.kind === 'customer' && me.verification.status !== 'approved') return sendJson(res, 400, { error: 'Only approved delivery partners can take requests' });
        if (order.customerId === me.id) return sendJson(res, 400, { error: 'You cannot take your own order' });
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order is no longer open' });
        if (order.kind === 'gate' && me.verification.status !== 'approved') return sendJson(res, 400, { error: 'Main gate pickups are only for riders whose verification is approved' });
        if (order.passedBy.includes(me.id)) return sendJson(res, 400, { error: 'You passed this order, so you cannot offer on it' });
        if (order.pendingCandidate) {
          if (order.pendingCandidate.riderId === me.id) return sendJson(res, 400, { error: 'You are already waiting for the customer to confirm this order' });
          return sendJson(res, 400, { error: 'A rider is already waiting for the customer to confirm this order. Please wait for the customer to decide' });
        }
        const extra = parseInt(body.extra, 10);
        if (extra !== 5 && extra !== 10) return sendJson(res, 400, { error: 'Offers can only be plus Rs 5 or plus Rs 10' });
        if (order.deliveryCharge + extra > MAX_CHARGE) return sendJson(res, 400, { error: 'That offer would pass the maximum delivery charge' });
        if (order.counters.some((c) => c.riderId === me.id && c.status === 'pending')) {
          return sendJson(res, 400, { error: 'You already have an open offer on this order' });
        }
        const counter = { id: 'c' + order.id + '_' + me.id + '_' + Date.now(), riderId: me.id, riderName: me.name, extra, amount: order.deliveryCharge + extra, status: 'pending', createdAt: Date.now() };
        order.counters.push(counter);
        /* A counter makes this rider the waiting candidate at once:
           the customer agrees to the rider and his price together,
           in one step. */
        setCandidate(order, me, counter.amount, counter.id, body);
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
        if (order.pendingCandidate) {
          if (order.pendingCandidate.riderId === me.id) return sendJson(res, 400, { error: 'You are already waiting for the customer to confirm this order' });
          return sendJson(res, 400, { error: 'A rider is already waiting for the customer to confirm this order. Please wait for the customer to decide' });
        }
        if (!me.locationAllowed) return sendJson(res, 400, { error: 'Live location must be on to take orders. Please allow live location in the rider app and try again' });
        /* Accepting makes him the waiting candidate, not the locked
           rider. The customer agrees first, and only then does
           lockOrder run and the payment window start. */
        setCandidate(order, me, order.deliveryCharge, null, body);
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'reach') {
        /* One extra stage on the way: the rider has arrived at the
           drop point area. The customer sees it at once. Delivery
           still needs the photo and the 500 metre rule. */
        if (order.riderId !== me.id) return sendJson(res, 403, { error: 'This order belongs to another rider' });
        if (order.status !== 'picked') return sendJson(res, 400, { error: 'You can mark reached after pickup, while you are on the way' });
        if (!order.reachedAt) order.reachedAt = Date.now();
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'issue') {
        /* Quick issues during a delivery. They land on the order, so
           the Check Centre sees them, and the money flow is untouched:
           the not delivered dispute stays the only money hold. */
        if (order.riderId !== me.id) return sendJson(res, 403, { error: 'This order belongs to another rider' });
        if (order.status !== 'accepted' && order.status !== 'picked') return sendJson(res, 400, { error: 'Issues can be raised while you have a delivery in hand' });
        const labels = { 'not-answering': 'Customer not answering', 'wrong-drop': 'Wrong drop point', 'shop-problem': 'Problem at the shop' };
        const label = labels[String(body.type || '')];
        if (!label) return sendJson(res, 400, { error: 'Please choose one of the issue types' });
        if (!Array.isArray(order.issues)) order.issues = [];
        order.issues.push({ type: String(body.type), label, at: Date.now() });
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'ask-more') {
        /* The parcel at the gate is bigger than the customer
           declared. The rider sends the actual size and a photo as
           proof, and waits at the gate. The customer sees the photo
           and the exact difference, and either pays it (the higher
           charge becomes final) or refuses (the order closes and he
           is refunded what he paid minus the Rs 5 effort fee). */
        if (order.riderId !== me.id) return sendJson(res, 403, { error: 'This order belongs to another rider' });
        if (order.kind !== 'gate' || order.itemType !== 'parcel') return sendJson(res, 400, { error: 'Ask more is only for main gate parcels' });
        if (order.status !== 'accepted') return sendJson(res, 400, { error: 'Ask more is used at the gate, before pickup' });
        if (order.askMore && order.askMore.status === 'pending') return sendJson(res, 400, { error: 'You already asked for the extra amount. Please wait for the customer to decide' });
        if (order.askMore && order.askMore.status === 'paid') return sendJson(res, 400, { error: 'The customer already paid the extra amount. Please complete the pickup' });
        if (String(body.actual || '') !== 'up') return sendJson(res, 400, { error: 'Ask more is only when the parcel is bigger than declared. For the same size or smaller, complete the pickup as normal' });
        if (!validPhoto(body.photo)) return sendJson(res, 400, { error: 'Please add a photo of the parcel as proof for the customer' });
        const actualSize = shiftSize(order.declaredSize, 'up');
        const c = gateChargeFor(order.dropPoint, actualSize, order.fragile);
        const extra = c.total - order.deliveryCharge;
        if (extra <= 0) return sendJson(res, 400, { error: 'This parcel is already at the highest size. Please complete the pickup as normal' });
        order.askMore = { actualSize, extra, newCharge: c.total, photo: body.photo, status: 'pending', at: Date.now(), paymentRef: null, paidAt: null };
        save();
        return sendJson(res, 200, { order: publicOrder(order, session) });
      }
      if (action === 'gate-decline') {
        /* A gate parcel the rider truly cannot carry: far bigger than
           declared, or fragile in a way he cannot carry safely. He
           records the actual size and a photo as proof, picks a
           reason, and the request goes back to broadcast for another
           rider. No penalty, and the charge never changes. The
           customer's money stays held for the next rider. */
        if (order.riderId !== me.id) return sendJson(res, 403, { error: 'This order belongs to another rider' });
        if (order.kind !== 'gate' || order.itemType !== 'parcel') return sendJson(res, 400, { error: 'Only a main gate parcel can be declined at the gate' });
        if (order.status !== 'accepted') return sendJson(res, 400, { error: 'You can decline at the gate once the order is with you and before pickup' });
        if (order.askMore && order.askMore.status === 'pending') return sendJson(res, 400, { error: 'You asked for the extra amount. Please wait for the customer to decide' });
        if (order.askMore && order.askMore.status === 'paid') return sendJson(res, 400, { error: 'The customer paid the extra amount. Please complete the pickup' });
        const reasons = { 'too-big': 'Too big to carry', 'cannot-carry': 'Cannot carry safely' };
        const reasonLabel = reasons[String(body.reason || '')];
        if (!reasonLabel) return sendJson(res, 400, { error: 'Please choose a reason: too big to carry, or cannot carry safely' });
        if (!['same', 'up', 'down'].includes(String(body.actual || ''))) return sendJson(res, 400, { error: 'Please record the actual size first: same as declared, one size up or one size down' });
        if (!validPhoto(body.photo)) return sendJson(res, 400, { error: 'Please add a photo of the parcel as proof before declining' });
        order.actualSize = shiftSize(order.declaredSize, String(body.actual));
        if (!Array.isArray(order.gateDeclines)) order.gateDeclines = [];
        order.gateDeclines.push({ riderId: me.id, riderName: me.name, reason: String(body.reason), label: reasonLabel, actualSize: order.actualSize, photo: body.photo, at: Date.now() });
        if (!order.passedBy.includes(me.id)) order.passedBy.push(me.id);
        order.riderId = null;
        order.status = 'broadcast';
        order.acceptedAt = null;
        order.roundStartedAt = Date.now();
        order.codeAskedAt = null;
        order.handoverCode = null;
        order.counters.forEach((c) => { if (c.status === 'pending') c.status = 'void'; });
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
        /* An Ask more parcel waits at the gate for the customer's
           decision. Once he paid the extra, the proof photo from the
           ask is the pickup photo and no new photo is needed. */
        const askMoreDone = order.kind === 'gate' && order.itemType === 'parcel' && order.askMore && order.askMore.status === 'paid';
        if (order.kind === 'gate' && order.itemType === 'parcel' && order.askMore && order.askMore.status === 'pending') {
          return sendJson(res, 400, { error: 'The customer has not decided on the extra amount yet. Please wait at the gate' });
        }
        if (!askMoreDone && !validPhoto(body.photo)) return sendJson(res, 400, { error: 'Please add a photo of the picked order to complete the pickup' });
        if (order.kind === 'gate') {
          if (order.itemType === 'parcel') {
            /* The rider records the actual size at the gate. The same
               size or smaller changes nothing about the money. A
               bigger parcel must go through Ask more first. A fragile
               parcel also needs his confirm that he can carry it
               safely before pickup completes. */
            if (order.fragile && body.fragileConfirm !== true) {
              return sendJson(res, 400, { error: 'This parcel is fragile. Please confirm you can carry it safely before picking it up' });
            }
            if (askMoreDone) {
              order.actualSize = order.askMore.actualSize;
            } else {
              if (!['same', 'up', 'down'].includes(String(body.actual || ''))) {
                return sendJson(res, 400, { error: 'Please record the actual size first: same as declared, one size up or one size down' });
              }
              if (String(body.actual) === 'up') {
                return sendJson(res, 400, { error: 'This parcel is bigger than declared. Please tap Ask more so the customer can see the photo and pay the difference first' });
              }
              order.actualSize = shiftSize(order.declaredSize, String(body.actual));
            }
          }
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
        order.pickupPhoto = askMoreDone ? order.askMore.photo : body.photo;
        order.status = 'picked';
        order.pickedAt = Date.now();
        /* The delivery timer starts now, with the target time from
           the current Check Centre settings frozen onto this order.
           The timer never cuts any money: the rider always receives
           the full delivery charge. */
        order.dropLimitMinutes = state.settings.dropLimitMinutes;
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
        /* Real distance to the drop point. It drives the live ETA,
           and the first time it comes within 500 metres after pickup
           the moment is recorded for the delivery gate. */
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
        /* No deduction, ever: the settlement is the fronted amount
           plus the full delivery charge. The deduction field stays
           on the record, always 0, for compatibility. */
        order.deduction = 0;
        order.deliveryPhoto = body.photo;
        order.status = 'confirming';
        order.deliveredAt = Date.now();
        const settlement = {
          id: 's' + (++state.seq.settlement),
          riderId: me.id, riderName: me.name,
          orderId: order.id, orderNumber: order.number,
          fronted: order.fronted, deliveryCharge: order.deliveryCharge,
          deduction: 0,
          total: order.fronted + order.deliveryCharge,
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
      const held = state.orders.filter((o) => ['broadcast', 'awaiting_payment', 'accepted', 'picked', 'confirming', 'disputed'].includes(o.status)).reduce((a, o) => a + o.paidAmount, 0);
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
        if (!Number.isFinite(v) || v < 0 || v > 240) return sendJson(res, 400, { error: 'Delivery target time must be between 0 and 240 minutes' });
        state.settings.dropLimitMinutes = v;
      }
      /* The late deduction rate is retired. A latePerMinute field in
         the request is ignored, never stored and never used. */
      save();
      return sendJson(res, 200, { settings: state.settings });
    }
    /* Admin map location editor. The Check Centre can rename the
       drop points, move a point by its map pin, add a new point and
       remove one. Locations are saved on the state as a full list in
       route space; the first save seeds the list from the built in
       places, so nothing changes until an admin actually edits.
       Orders already placed keep the coordinates they were created
       with, so moving a point never disturbs a delivery in hand. */
    if (method === 'GET' && url.pathname === '/api/admin/locations') {
      const out = activePlaces().map((p) => {
        const ll = toLatLng(p.x, p.y);
        return { name: p.name, type: p.type, lat: ll.lat, lng: ll.lng };
      });
      return sendJson(res, 200, { locations: out, usingCustom: Array.isArray(state.locations) && state.locations.length > 0 });
    }
    if (method === 'POST' && url.pathname === '/api/admin/locations') {
      const name = String(body.name || '').trim();
      const oldName = String(body.oldName || '').trim();
      const type = String(body.type || '');
      const lat = parseFloat(body.lat);
      const lng = parseFloat(body.lng);
      if (name.length < 1 || name.length > 60) return sendJson(res, 400, { error: 'Please give the location a name' });
      if (!['point', 'hostel', 'pg'].includes(type)) return sendJson(res, 400, { error: 'Location type must be point, hostel or pg' });
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return sendJson(res, 400, { error: 'Please place the pin on the map' });
      if (!Array.isArray(state.locations) || !state.locations.length) {
        state.locations = PLACES.map((p) => ({ name: p.name, type: p.type, x: p.x, y: p.y }));
      }
      const clash = state.locations.find((p) => p.name === name && p.name !== oldName);
      if (clash) return sendJson(res, 400, { error: 'Another location already uses this name' });
      const xy = fromLatLng(lat, lng);
      const existing = oldName ? state.locations.find((p) => p.name === oldName) : state.locations.find((p) => p.name === name);
      if (existing) {
        existing.name = name;
        existing.type = type;
        existing.x = Math.round(xy.x * 1000) / 1000;
        existing.y = Math.round(xy.y * 1000) / 1000;
      } else {
        state.locations.push({ name, type, x: Math.round(xy.x * 1000) / 1000, y: Math.round(xy.y * 1000) / 1000 });
      }
      save();
      const out = activePlaces().map((p) => {
        const ll = toLatLng(p.x, p.y);
        return { name: p.name, type: p.type, lat: ll.lat, lng: ll.lng };
      });
      return sendJson(res, 200, { locations: out, usingCustom: true });
    }
    if (method === 'POST' && url.pathname === '/api/admin/locations/delete') {
      const name = String(body.name || '').trim();
      if (name === 'Campus Main Gate') return sendJson(res, 400, { error: 'The Campus Main Gate point is needed by main gate pickups and cannot be removed' });
      if (!Array.isArray(state.locations) || !state.locations.length) {
        state.locations = PLACES.map((p) => ({ name: p.name, type: p.type, x: p.x, y: p.y }));
      }
      const before = state.locations.length;
      state.locations = state.locations.filter((p) => p.name !== name);
      if (state.locations.length === before) return sendJson(res, 404, { error: 'Location not found' });
      save();
      const out = activePlaces().map((p) => {
        const ll = toLatLng(p.x, p.y);
        return { name: p.name, type: p.type, lat: ll.lat, lng: ll.lng };
      });
      return sendJson(res, 200, { locations: out, usingCustom: true });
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
  console.log('Foodent running at http://localhost:' + PORT);
});
