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

function routeProgress(order, lat, lng) {
  const shop = shopById(order.shopId);
  const point = pointByName(order.dropPoint);
  if (!shop || !point) return { progress: 0, remainingKm: 0 };
  const x = (lng - GEO.lngLeft) / (GEO.lngRight - GEO.lngLeft) * GEO.xMax;
  const y = (GEO.latTop - lat) / (GEO.latTop - GEO.latBottom) * GEO.yMax;
  const dx = point.x - shop.x;
  const dy = point.y - shop.y;
  const len2 = dx * dx + dy * dy;
  let t = 1;
  if (len2 > 0) t = ((x - shop.x) * dx + (y - shop.y) * dy) / len2;
  t = Math.min(1, Math.max(0, t));
  return {
    progress: Math.round(t * 100) / 100,
    remainingKm: Math.round((1 - t) * distanceKm(shop, point) * 100) / 100,
  };
}

/* ---------------- Seed data ---------------- */

const POINTS = [
  { name: 'Hostel Block', x: 0.0, y: 0.0 },
  { name: 'Campus Food Street', x: 0.6, y: 0.4 },
  { name: 'Campus Main Gate', x: 1.4, y: 0.2 },
  { name: 'Bus Stand', x: 2.2, y: 0.9 },
];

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
function pointByName(name) { return POINTS.find((p) => p.name === name); }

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

function freshState() {
  return {
    seq: { user: 0, rider: 0, order: 0, settlement: 0 },
    users: [],
    riders: [],
    codes: {},      // mobile -> { code, expiresAt, role }
    sessions: {},   // token -> { kind, id }
    orders: [],
    settlements: [],
    routeStats: {}, // shopId|point -> { charges: [] }
  };
}

let state = freshState();
try {
  if (fs.existsSync(STATE_FILE)) {
    const loaded = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (loaded && loaded.seq) state = loaded;
  }
} catch (e) { state = freshState(); }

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
  const drop = pointByName(order.dropPoint);
  const shopLl = shop ? toLatLng(shop.x, shop.y) : { lat: 0, lng: 0 };
  const dropLl = drop ? toLatLng(drop.x, drop.y) : { lat: 0, lng: 0 };
  const out = {
    id: order.id,
    number: order.number,
    shopId: order.shopId,
    shopName: order.shopName,
    shopArea: shop ? shop.area : '',
    shopLat: shopLl.lat,
    shopLng: shopLl.lng,
    dropLat: dropLl.lat,
    dropLng: dropLl.lng,
    items: order.items,
    foodTotal: order.foodTotal,
    deliveryCharge: order.deliveryCharge,
    paidAmount: order.paidAmount,
    dropPoint: order.dropPoint,
    status: order.status,
    createdAt: order.createdAt,
    roundStartedAt: order.roundStartedAt,
    windowSeconds: WINDOW_SECONDS,
    releaseSeconds: RELEASE_SECONDS,
    customerName: order.customerName,
    counters: order.counters.filter((c) => c.status === 'pending').map((c) => ({
      id: c.id, riderId: c.riderId, riderName: c.riderName, extra: c.extra, amount: c.amount, createdAt: c.createdAt,
    })),
  };
  if (order.riderId) {
    const rider = state.riders.find((r) => r.id === order.riderId);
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
    POINTS.forEach((p) => { pointCoords[p.name] = toLatLng(p.x, p.y); });
    const shopsOut = SHOPS.map((s) => Object.assign({}, s, toLatLng(s.x, s.y)));
    return sendJson(res, 200, { shops: shopsOut, points: POINTS.map((p) => p.name), pointCoords });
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
        account = { id: 'r' + (++state.seq.rider), name: entry.name, mobile, locationAllowed: false, verification: { status: 'none', documents: null, clip: null, submittedAt: null, decidedAt: null }, createdAt: Date.now() };
        state.riders.push(account);
      } else { account.name = entry.name; }
    } else {
      account = state.users.find((u) => u.mobile === mobile);
      if (!account) {
        account = { id: 'u' + (++state.seq.user), name: entry.name, mobile, createdAt: Date.now() };
        state.users.push(account);
      } else { account.name = entry.name; }
    }
    const token = newToken();
    state.sessions[token] = { kind: entry.role, id: account.id };
    save();
    return sendJson(res, 200, { token, kind: entry.role, account: { id: account.id, name: account.name, mobile: account.mobile, locationAllowed: account.locationAllowed || false, verification: account.verification || undefined } });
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

  /* -------- Customer -------- */
  if (session.kind === 'customer') {
    const me = state.users.find((u) => u.id === session.id);

    if (method === 'POST' && url.pathname === '/api/orders') {
      const shop = shopById(String(body.shopId || ''));
      if (!shop) return sendJson(res, 400, { error: 'Shop not found' });
      const dropPoint = String(body.dropPoint || '');
      if (!pointByName(dropPoint)) return sendJson(res, 400, { error: 'Please choose a delivery point' });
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
        customerId: me.id, customerName: me.name, customerMobile: me.mobile,
        shopId: shop.id, shopName: shop.name,
        items, foodTotal,
        deliveryCharge: charge,
        paidAmount: foodTotal + charge,
        dropPoint,
        status: 'broadcast',
        riderId: null,
        passedBy: [],
        counters: [],
        pickupPhoto: null,
        deliveryPhoto: null,
        dispute: null,
        fronted: null,
        riderLocation: null,
        createdAt: Date.now(),
        roundStartedAt: Date.now(),
      };
      state.orders.push(order);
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

    const actionMatch = url.pathname.match(/^\/api\/orders\/(\w+)\/(cancel|raise|accept-counter|not-received)$/);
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
        const rider = state.riders.find((r) => r.id === counter.riderId);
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
    }
  }

  /* -------- Rider -------- */
  if (session.kind === 'rider') {
    const me = state.riders.find((r) => r.id === session.id);

    if (method === 'GET' && url.pathname === '/api/rider/me') {
      return sendJson(res, 200, { rider: { id: me.id, name: me.name, mobile: me.mobile, locationAllowed: !!me.locationAllowed, verification: me.verification } });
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
      const open = state.orders.filter((o) => o.status === 'broadcast' && !o.passedBy.includes(me.id));
      return sendJson(res, 200, { requests: open.slice().reverse().map((o) => publicOrder(o, session)) });
    }

    if (method === 'GET' && url.pathname === '/api/rider/mine') {
      const mine = state.orders.filter((o) => o.riderId === me.id).slice().reverse();
      const settlements = state.settlements.filter((s) => s.riderId === me.id).slice().reverse();
      return sendJson(res, 200, { orders: mine.map((o) => publicOrder(o, session)), settlements });
    }

    const riderAction = url.pathname.match(/^\/api\/rider\/orders\/(\w+)\/(accept|pass|counter|pickup|location|deliver)$/);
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
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order is no longer open' });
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
        if (order.status !== 'broadcast') return sendJson(res, 400, { error: 'This order already has a rider' });
        if (order.passedBy.includes(me.id)) return sendJson(res, 400, { error: 'You passed this order, so you cannot accept it' });
        if (!me.locationAllowed) return sendJson(res, 400, { error: 'Live location must be on to take orders. Please allow live location in the rider app and try again' });
        lockOrder(order, me, order.deliveryCharge);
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
        if (!validPhoto(body.photo)) return sendJson(res, 400, { error: 'Please add a photo of the picked order to complete the pickup' });
        const fronted = parseInt(body.fronted, 10);
        order.fronted = Number.isFinite(fronted) && fronted > 0 ? fronted : order.foodTotal;
        order.pickupPhoto = body.photo;
        order.status = 'picked';
        order.pickedAt = Date.now();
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
        save();
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'deliver') {
        if (order.riderId !== me.id) return sendJson(res, 403, { error: 'This order belongs to another rider' });
        if (order.status !== 'picked') return sendJson(res, 400, { error: 'Please pick up the order before delivering it' });
        if (!validPhoto(body.photo)) return sendJson(res, 400, { error: 'Please add a photo at the drop point to complete the delivery' });
        order.deliveryPhoto = body.photo;
        order.status = 'confirming';
        order.deliveredAt = Date.now();
        const settlement = {
          id: 's' + (++state.seq.settlement),
          riderId: me.id, riderName: me.name,
          orderId: order.id, orderNumber: order.number,
          fronted: order.fronted, deliveryCharge: order.deliveryCharge,
          total: order.fronted + order.deliveryCharge,
          status: 'confirming', createdAt: order.deliveredAt,
          releaseAt: order.deliveredAt + RELEASE_SECONDS * 1000,
          releasedAt: null, settledAt: null, refundedAt: null, disputeResolution: null,
        };
        state.settlements.push(settlement);
        const key = order.shopId + '|' + order.dropPoint;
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
        riders: state.riders.map((r) => ({ id: r.id, name: r.name, mobile: r.mobile, verification: r.verification })),
        orders: state.orders.slice().reverse().map((o) => publicOrder(o, session)),
        settlements: state.settlements.slice().reverse(),
        totals: { held, payable, settled },
      });
    }
    if (method === 'POST' && url.pathname === '/api/admin/verify') {
      const rider = state.riders.find((r) => r.id === String(body.riderId || ''));
      if (!rider) return sendJson(res, 404, { error: 'Rider not found' });
      const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : null;
      if (!decision) return sendJson(res, 400, { error: 'Decision must be approved or rejected' });
      if (rider.verification.status !== 'pending') return sendJson(res, 400, { error: 'This rider has no verification waiting for a check' });
      rider.verification.status = decision;
      rider.verification.decidedAt = Date.now();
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
  else if (url.pathname === '/rider') filePath = path.join(PUBLIC_DIR, 'rider.html');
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
