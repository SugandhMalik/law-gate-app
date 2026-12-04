/* JustEat customer app. Fresh build. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var store = {
    get token() { return localStorage.getItem('je_token') || ''; },
    set token(v) { v ? localStorage.setItem('je_token', v) : localStorage.removeItem('je_token'); },
    get account() { try { return JSON.parse(localStorage.getItem('je_account') || 'null'); } catch (e) { return null; } },
    set account(v) { v ? localStorage.setItem('je_account', JSON.stringify(v)) : localStorage.removeItem('je_account'); },
    get point() { return localStorage.getItem('je_point') || ''; },
    set point(v) { v ? localStorage.setItem('je_point', v) : localStorage.removeItem('je_point'); },
  };

  var shops = [];
  var points = [];
  var pointCoords = {};
  var cart = { shopId: null, items: {} };
  var activeCategory = 'All';
  var currentOrderId = null;
  var pollTimer = null;
  var tickTimer = null;
  var lastOrder = null;

  function toast(msg) {
    var old = document.querySelector('.toast');
    if (old) old.remove();
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 3400);
  }

  function api(path, options) {
    options = options || {};
    var headers = { 'Content-Type': 'application/json' };
    if (store.token) headers['Authorization'] = 'Bearer ' + store.token;
    return fetch(path, { method: options.method || 'GET', headers: headers, body: options.body ? JSON.stringify(options.body) : undefined })
      .then(function (r) { return r.json().then(function (data) { if (!r.ok) throw new Error(data.error || 'Something went wrong'); return data; }); });
  }

  function show(id) {
    ['screen-login', 'screen-location', 'screen-main'].forEach(function (s) { $(s).classList.toggle('hidden', s !== id); });
    $('bottomnav').classList.toggle('hidden', id !== 'screen-main');
    if (id === 'screen-location') setTimeout(initLocMap, 40);
  }

  function showView(name) {
    ['view-menu', 'view-shop', 'view-pay', 'view-waiting', 'view-tracking', 'view-profile', 'view-setting'].forEach(function (v) {
      $(v).classList.toggle('hidden', v !== 'view-' + name);
    });
    document.querySelectorAll('#bottomnav button').forEach(function (b) {
      var nav = b.getAttribute('data-nav');
      var on = (nav === name) || (nav === 'menu' && (name === 'shop' || name === 'pay' || name === 'waiting' || name === 'tracking'));
      b.classList.toggle('active', on);
    });
    window.scrollTo(0, 0);
    if (name !== 'waiting' && name !== 'tracking') stopPolling();
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  }

  /* ---------- Splash and boot ---------- */
  var splashDone = false;
  function closeSplash() {
    if (splashDone) return;
    splashDone = true;
    $('splash').classList.add('hidden');
    boot();
  }
  setTimeout(closeSplash, 2000);
  $('splash').addEventListener('click', closeSplash);

  function boot() {
    if (store.token && store.account) {
      if (store.point) { enterMain('menu'); } else { show('screen-location'); renderPoints(); }
    } else {
      show('screen-login');
    }
    loadShops();
  }

  function loadShops() {
    api('/api/shops').then(function (data) {
      shops = data.shops; points = data.points; pointCoords = data.pointCoords || {};
      renderCategories(); renderShops(); renderPoints();
      if (!$('screen-location').classList.contains('hidden')) initLocMap();
    }).catch(function () {});
  }

  /* ---------- Login ---------- */
  $('toggle-rider').addEventListener('click', function () { window.location.href = '/rider'; });
  $('toggle-customer').addEventListener('click', function () {});
  $('login-send').addEventListener('click', function () {
    var name = $('login-name').value.trim();
    var mobile = $('login-mobile').value.trim();
    $('login-error').textContent = '';
    api('/api/send-code', { method: 'POST', body: { name: name, mobile: mobile, role: 'customer' } }).then(function (data) {
      $('login-code-row').classList.remove('hidden');
      $('login-verify').classList.remove('hidden');
      $('login-send').textContent = 'RESEND CODE';
      if (data.demoCode) {
        $('login-demo').classList.remove('hidden');
        $('login-demo').textContent = 'Demo mode: your code is ' + data.demoCode;
      }
    }).catch(function (e) { $('login-error').textContent = e.message; });
  });
  $('login-verify').addEventListener('click', function () {
    $('login-error').textContent = '';
    api('/api/verify-code', { method: 'POST', body: { mobile: $('login-mobile').value.trim(), code: $('login-code').value.trim() } }).then(function (data) {
      store.token = data.token; store.account = data.account;
      if (store.point) { enterMain('menu'); } else { show('screen-location'); renderPoints(); }
    }).catch(function (e) { $('login-error').textContent = e.message; });
  });

  /* ---------- Location ---------- */
  var selectedPoint = '';
  function renderPoints() {
    var wrap = $('point-list');
    if (!wrap || !points.length) return;
    if (!selectedPoint) selectedPoint = store.point || points[0];
    wrap.innerHTML = '';
    points.forEach(function (p) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'point-option' + (p === selectedPoint ? ' selected' : '');
      b.innerHTML = '<span class="radio"></span><span></span>';
      b.querySelector('span:last-child').textContent = p;
      b.addEventListener('click', function () { selectedPoint = p; renderPoints(); });
      wrap.appendChild(b);
    });
    updateLocMarkers();
  }
  $('point-confirm').addEventListener('click', function () {
    if (!selectedPoint) return;
    store.point = selectedPoint;
    enterMain('menu');
  });

  /* ---------- Location map (Leaflet, CARTO dark) ----------
     The real map replaces the styled CSS graphic only once its tiles
     have actually loaded. If Leaflet or the tiles fail, the CSS
     graphic stays and the point list works exactly as before. */
  var locMap = null;
  function campusCentre() {
    var lat = 0, lng = 0, n = 0;
    points.forEach(function (p) {
      var c = pointCoords[p];
      if (c) { lat += c.lat; lng += c.lng; n++; }
    });
    return n ? [lat / n, lng / n] : [31.2572, 75.7015];
  }
  function initLocMap() {
    if (!window.JEMaps || !points.length) return;
    var el = $('loc-map');
    if (!el) return;
    if (locMap) {
      locMap.handle.map.invalidateSize();
      updateLocMarkers();
      return;
    }
    el.classList.remove('hidden');
    var cssNow = $('loc-cssmap');
    if (cssNow) cssNow.classList.add('hidden');
    var handle = window.JEMaps.create(el, {
      center: campusCentre(),
      zoom: 15,
      onReady: function () {
        handle.map.invalidateSize();
      },
      onFail: function (h) {
        if (h) h.destroy();
        locMap = null;
        el.classList.add('hidden');
        var css = $('loc-cssmap');
        if (css) css.classList.remove('hidden');
      },
    });
    if (!handle) {
      el.classList.add('hidden');
      var cssBack = $('loc-cssmap');
      if (cssBack) cssBack.classList.remove('hidden');
      return;
    }
    locMap = { handle: handle, markers: {}, you: null };
    var bounds = [];
    points.forEach(function (p) {
      var c = pointCoords[p];
      if (!c) return;
      var marker = window.L.marker([c.lat, c.lng], { icon: window.JEMaps.pinIcon('blue', p, p === selectedPoint) }).addTo(handle.map);
      marker.on('click', function () { selectedPoint = p; renderPoints(); });
      locMap.markers[p] = marker;
      bounds.push([c.lat, c.lng]);
    });
    if (bounds.length) handle.map.fitBounds(window.L.latLngBounds(bounds).pad(0.18));
  }
  function updateLocMarkers() {
    if (!locMap) return;
    Object.keys(locMap.markers).forEach(function (p) {
      locMap.markers[p].setIcon(window.JEMaps.pinIcon('blue', p, p === selectedPoint));
    });
  }
  $('loc-myloc').addEventListener('click', function () {
    if (!navigator.geolocation) { toast('Location is not available on this device'); return; }
    navigator.geolocation.getCurrentPosition(function (pos) {
      var lat = pos.coords.latitude;
      var lng = pos.coords.longitude;
      if (locMap) {
        locMap.handle.map.setView([lat, lng], 16);
        if (locMap.you) { locMap.you.setLatLng([lat, lng]); }
        else { locMap.you = window.L.marker([lat, lng], { icon: window.JEMaps.pinIcon('you', 'You') }).addTo(locMap.handle.map); }
      } else {
        var best = null;
        var bestDist = Infinity;
        points.forEach(function (p) {
          var c = pointCoords[p];
          if (!c) return;
          var d = (c.lat - lat) * (c.lat - lat) + (c.lng - lng) * (c.lng - lng);
          if (d < bestDist) { bestDist = d; best = p; }
        });
        if (best) { selectedPoint = best; renderPoints(); toast('Nearest delivery point selected: ' + best); }
      }
    }, function () { toast('Location could not be read. Please pick your point from the list'); });
  });

  function enterMain(view) {
    $('header-point').textContent = store.point || 'Hostel Block';
    var sp = $('setting-point'); if (sp) sp.textContent = store.point || 'Hostel Block';
    show('screen-main');
    showView(view || 'menu');
    if (view === 'profile') renderProfile();
  }
  $('header-change').addEventListener('click', function () { show('screen-location'); renderPoints(); });
  $('setting-change').addEventListener('click', function () { show('screen-location'); renderPoints(); });

  /* ---------- Bottom nav ---------- */
  document.querySelectorAll('#bottomnav button').forEach(function (b) {
    b.addEventListener('click', function () {
      var nav = b.getAttribute('data-nav');
      if (nav === 'location') { show('screen-location'); renderPoints(); }
      else if (nav === 'menu') { enterMain('menu'); }
      else if (nav === 'profile') { enterMain('profile'); }
      else if (nav === 'setting') { enterMain('setting'); }
    });
  });

  /* ---------- Menu ---------- */
  var CATEGORIES = [
    { name: 'All', short: 'ALL' }, { name: 'Breakfast', short: 'BR' }, { name: 'North Indian', short: 'NI' },
    { name: 'South Indian', short: 'SI' }, { name: 'Western', short: 'WE' }, { name: 'Chinese', short: 'CH' },
  ];
  function renderCategories() {
    var row = $('cat-row');
    row.innerHTML = '';
    CATEGORIES.forEach(function (c) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'cat' + (activeCategory === c.name ? ' active' : '');
      b.innerHTML = '<span class="circle">' + c.short + '</span><span>' + c.name + '</span>';
      b.addEventListener('click', function () { activeCategory = c.name; renderCategories(); renderShops(); });
      row.appendChild(b);
    });
  }
  $('search').addEventListener('input', renderShops);

  function shopMatches(shop, q) {
    if (activeCategory !== 'All' && shop.cuisines.indexOf(activeCategory) === -1) return false;
    if (!q) return true;
    q = q.toLowerCase();
    if (shop.name.toLowerCase().indexOf(q) !== -1) return true;
    return shop.dishes.some(function (d) { return d.name.toLowerCase().indexOf(q) !== -1; });
  }

  function renderShops() {
    var list = $('shop-list');
    if (!list) return;
    var q = $('search').value.trim();
    var shown = shops.filter(function (s) { return shopMatches(s, q); });
    list.innerHTML = '';
    if (!shown.length) { list.innerHTML = '<div class="empty">No shops match your search right now.</div>'; return; }
    shown.forEach(function (shop) {
      var card = document.createElement('div');
      card.className = 'card shop-card';
      var minPrice = Math.min.apply(null, shop.dishes.map(function (d) { return d.price; }));
      card.innerHTML = '<img alt=""><div class="body"><h3></h3><p class="small muted" style="font-weight:600"></p>' +
        '<p class="small" style="font-weight:700;margin-top:6px">Items from Rs ' + minPrice + ' · ' + shop.area + '</p></div>';
      card.querySelector('img').src = shop.photo;
      card.querySelector('img').alt = shop.name;
      card.querySelector('h3').textContent = shop.name.toUpperCase();
      card.querySelector('p').textContent = shop.tagline;
      card.addEventListener('click', function () { openShop(shop.id); });
      list.appendChild(card);
    });
  }

  /* ---------- Shop ---------- */
  function cartQty(dishId) { return cart.items[dishId] || 0; }
  function cartCount() { return Object.keys(cart.items).reduce(function (a, k) { return a + cart.items[k]; }, 0); }
  function cartTotal() {
    var shop = shops.find(function (s) { return s.id === cart.shopId; });
    if (!shop) return 0;
    return Object.keys(cart.items).reduce(function (a, k) {
      var d = shop.dishes.find(function (x) { return x.id === k; });
      return a + (d ? d.price * cart.items[k] : 0);
    }, 0);
  }

  function openShop(shopId) {
    if (cart.shopId !== shopId) { cart = { shopId: shopId, items: {} }; }
    var shop = shops.find(function (s) { return s.id === shopId; });
    if (!shop) return;
    $('shop-photo').src = shop.photo;
    $('shop-name').textContent = shop.name;
    $('shop-tag').textContent = shop.tagline + ' · ' + shop.area;
    renderDishes(shop);
    showView('shop');
  }

  function renderDishes(shop) {
    var wrap = $('dish-list');
    wrap.innerHTML = '';
    shop.dishes.forEach(function (dish) {
      var row = document.createElement('div');
      row.className = 'dish-row';
      row.innerHTML = '<img alt=""><div class="info"><div class="name"></div><div class="price">Rs ' + dish.price + '</div></div><div class="slot"></div>';
      row.querySelector('img').src = dish.photo;
      row.querySelector('img').alt = dish.name;
      row.querySelector('.name').textContent = dish.name;
      var slot = row.querySelector('.slot');
      var qty = cartQty(dish.id);
      if (qty === 0) {
        var add = document.createElement('button');
        add.type = 'button'; add.className = 'add-btn'; add.textContent = 'ADD';
        add.addEventListener('click', function () { cart.items[dish.id] = 1; renderDishes(shop); });
        slot.appendChild(add);
      } else {
        var st = document.createElement('div');
        st.className = 'stepper';
        st.innerHTML = '<button type="button">−</button><span class="qty">' + qty + '</span><button type="button">+</button>';
        var btns = st.querySelectorAll('button');
        btns[0].addEventListener('click', function () { cart.items[dish.id] = Math.max(0, qty - 1); if (!cart.items[dish.id]) delete cart.items[dish.id]; renderDishes(shop); });
        btns[1].addEventListener('click', function () { cart.items[dish.id] = Math.min(20, qty + 1); renderDishes(shop); });
        slot.appendChild(st);
      }
      wrap.appendChild(row);
    });
    var count = cartCount();
    var bar = $('cart-bar');
    bar.classList.toggle('hidden', count === 0);
    if (count) $('cart-text').textContent = count + (count === 1 ? ' Item Added' : ' Items Added') + ' · Rs ' + cartTotal();
  }
  $('cart-bar').addEventListener('click', openPay);

  /* ---------- Pay ---------- */
  function openPay() {
    var shop = shops.find(function (s) { return s.id === cart.shopId; });
    if (!shop || !cartCount()) return;
    $('pay-shop-name').textContent = shop.name;
    var wrap = $('pay-items');
    wrap.innerHTML = '';
    Object.keys(cart.items).forEach(function (dishId) {
      var d = shop.dishes.find(function (x) { return x.id === dishId; });
      var row = document.createElement('div');
      row.className = 'bill-row';
      row.innerHTML = '<span></span><span></span>';
      row.children[0].textContent = d.name + ' × ' + cart.items[dishId];
      row.children[1].textContent = 'Rs ' + (d.price * cart.items[dishId]);
      wrap.appendChild(row);
    });
    api('/api/suggest?shopId=' + encodeURIComponent(shop.id) + '&point=' + encodeURIComponent(store.point || 'Hostel Block')).then(function (data) {
      $('pay-charge').value = data.suggested;
      $('pay-suggest').textContent = 'Rs ' + data.suggested;
      $('pay-suggest-note').textContent = data.basis === 'learned' ? 'based on ' + data.samples + ' past deliveries on this route.' : 'based on the distance for this route.';
      updateGrand();
    }).catch(function () { $('pay-charge').value = 25; updateGrand(); });
    $('pay-error').textContent = '';
    showView('pay');
  }
  function updateGrand() {
    var charge = parseInt($('pay-charge').value, 10) || 0;
    $('pay-grand').textContent = 'Rs ' + (cartTotal() + charge);
  }
  $('pay-charge').addEventListener('input', updateGrand);
  $('pay-back').addEventListener('click', function () { showView('shop'); });
  $('pay-now').addEventListener('click', function () {
    var shop = shops.find(function (s) { return s.id === cart.shopId; });
    var items = Object.keys(cart.items).map(function (k) { return { id: k, qty: cart.items[k] }; });
    $('pay-error').textContent = '';
    api('/api/orders', { method: 'POST', body: { shopId: shop.id, items: items, deliveryCharge: parseInt($('pay-charge').value, 10), dropPoint: store.point } }).then(function (data) {
      currentOrderId = data.order.id;
      lastOrder = data.order;
      cart = { shopId: null, items: {} };
      openWaiting(data.order);
    }).catch(function (e) { $('pay-error').textContent = e.message; });
  });

  /* ---------- Waiting ---------- */
  function openWaiting(order) {
    lastOrder = order;
    showView('waiting');
    renderWaiting(order);
    startPolling();
  }
  function renderWaiting(order) {
    $('wait-fare').textContent = 'Rs ' + order.deliveryCharge;
    $('wait-paid').textContent = 'Rs ' + order.paidAmount;
    var wrap = $('wait-items');
    wrap.innerHTML = '';
    order.items.forEach(function (it) {
      var row = document.createElement('div');
      row.className = 'bill-row';
      row.innerHTML = '<span></span><span></span>';
      row.children[0].textContent = it.name + ' × ' + it.qty;
      row.children[1].textContent = 'Rs ' + (it.price * it.qty);
      wrap.appendChild(row);
    });
    var cw = $('wait-counters');
    cw.innerHTML = '';
    (order.counters || []).forEach(function (c) {
      var card = document.createElement('div');
      card.className = 'card counter-card';
      card.innerHTML = '<h3></h3><p class="small" style="font-weight:600"></p>';
      card.querySelector('h3').textContent = c.riderName + ' offers Rs ' + c.amount;
      card.querySelector('p').textContent = 'That is Rs ' + c.extra + ' more than your price. The rider gets the full amount.';
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-green mt'; b.textContent = 'ACCEPT THIS RIDER';
      b.addEventListener('click', function () {
        api('/api/orders/' + order.id + '/accept-counter', { method: 'POST', body: { counterId: c.id } }).then(function (data) {
          lastOrder = data.order; openTracking(data.order);
        }).catch(function (e) { toast(e.message); });
      });
      card.appendChild(b);
      cw.appendChild(card);
    });
    tickWaiting();
  }
  function tickWaiting() {
    if (!lastOrder || lastOrder.status !== 'broadcast') return;
    var elapsed = Math.floor((Date.now() - lastOrder.roundStartedAt) / 1000);
    var left = Math.max(0, lastOrder.windowSeconds - elapsed);
    var mm = Math.floor(left / 60), ss = left % 60;
    $('wait-timer').textContent = 'Round ends in ' + mm + ':' + (ss < 10 ? '0' : '') + ss;
    $('wait-raise-wrap').classList.toggle('hidden', left > 0);
  }
  $('wait-raise').addEventListener('click', function () {
    if (!currentOrderId) return;
    api('/api/orders/' + currentOrderId + '/raise', { method: 'POST', body: {} }).then(function (data) {
      lastOrder = data.order; renderWaiting(data.order);
      toast('Price raised to Rs ' + data.order.deliveryCharge);
    }).catch(function (e) { toast(e.message); });
  });
  $('wait-cancel').addEventListener('click', function () {
    if (!currentOrderId) return;
    api('/api/orders/' + currentOrderId + '/cancel', { method: 'POST', body: {} }).then(function (data) {
      stopPolling();
      toast('Order cancelled. Rs ' + data.refundAmount + ' refunded to you.');
      enterMain('menu');
    }).catch(function (e) { toast(e.message); });
  });

  /* ---------- Tracking ---------- */
  function openTracking(order) {
    lastOrder = order;
    currentOrderId = order.id;
    showView('tracking');
    renderTracking(order);
    startPolling();
  }
  function stepState(order) {
    var s = { placed: true, accepted: false, picked: false, delivered: false };
    if (['accepted', 'picked', 'confirming', 'delivered', 'disputed', 'refunded'].indexOf(order.status) !== -1) s.accepted = true;
    if (['picked', 'confirming', 'delivered', 'disputed', 'refunded'].indexOf(order.status) !== -1) s.picked = true;
    if (order.status === 'delivered') s.delivered = true;
    return s;
  }
  function renderTracking(order) {
    $('track-pin-shop').textContent = order.shopName;
    $('track-done').classList.toggle('hidden', order.status !== 'delivered');
    $('track-disputed').classList.toggle('hidden', order.status !== 'disputed');
    $('track-refunded').classList.toggle('hidden', order.status !== 'refunded');
    $('track-title').textContent = order.status === 'delivered' ? 'Delivered' :
      order.status === 'confirming' ? 'Delivered. One quick check' :
      order.status === 'disputed' ? 'You reported a delivery problem' :
      order.status === 'refunded' ? 'This order was refunded' :
      order.status === 'picked' ? 'Rider is on the way' :
      order.status === 'accepted' ? 'Rider accepted your order' : 'Looking for a rider';
    $('track-map-status').textContent = order.status === 'delivered' ? 'Delivered' :
      order.status === 'picked' ? 'Delivery accepted, on the way' : 'Delivery accepted';
    $('track-rider-line').textContent = order.riderName ?
      'Rider: ' + order.riderName + ' · Order ' + order.number + ' · Delivery charge Rs ' + order.deliveryCharge :
      'Order ' + order.number;
    /* Rider marker on the map, plotted along the shop to drop route.
       The position only reaches this page from pickup onwards. */
    var pin = $('track-rider-pin');
    if (order.riderLocation && (order.status === 'picked' || order.status === 'confirming')) {
      var t = typeof order.riderLocation.progress === 'number' ? order.riderLocation.progress : 0;
      pin.classList.remove('hidden');
      pin.style.left = (26 + 48 * t) + '%';
      pin.style.top = (52 + 10 * t) + '%';
    } else {
      pin.classList.add('hidden');
    }
    var s = stepState(order);
    var steps = [
      { name: 'Order placed', sub: 'Payment held safely by JustEat', done: s.placed, now: !s.accepted },
      { name: 'Rider placing the order', sub: order.riderName ? order.riderName + ' is buying your food at ' + order.shopName : 'Waiting for a rider', done: s.picked || s.delivered, now: s.accepted && !s.picked },
      { name: 'Picked', sub: 'The rider has your food and is heading to you', done: s.picked && (s.delivered || order.status === 'confirming' || order.status === 'disputed'), now: s.picked && !s.delivered && order.status === 'picked' },
      { name: 'Delivered', sub: 'Photo shared at delivery. The rider is paid when the safety window ends', done: s.delivered, now: order.status === 'confirming' },
    ];
    var ul = $('track-steps');
    ul.innerHTML = '';
    steps.forEach(function (st, i) {
      var li = document.createElement('li');
      li.className = (st.done ? 'done' : '') + (st.now ? ' now' : '');
      li.innerHTML = '<span class="step-dot">' + (st.done ? '✓' : (i + 1)) + '</span><span><span class="step-name"></span><br><span class="step-sub"></span></span>';
      li.querySelector('.step-name').textContent = st.name;
      li.querySelector('.step-sub').textContent = st.sub;
      ul.appendChild(li);
    });
    var locCard = $('track-location');
    if ((order.status === 'picked' || order.status === 'confirming') && order.riderLocation) {
      locCard.classList.remove('hidden');
      var secs = Math.max(0, Math.round((Date.now() - order.riderLocation.updatedAt) / 1000));
      var distLine = typeof order.riderLocation.remainingKm === 'number' ? ' Your rider is about ' + order.riderLocation.remainingKm + ' km from your drop point.' : '';
      $('track-location-text').textContent = 'Live location shared by your rider. Last update ' + secs + ' seconds ago.' + distLine;
    } else if (order.status === 'picked') {
      locCard.classList.remove('hidden');
      $('track-location-text').textContent = 'Your rider has picked up the food. Live location will appear here as soon as the rider shares it.';
    } else {
      locCard.classList.add('hidden');
    }
    /* Pickup photo proof */
    var photoCard = $('track-pickup-photo');
    if (order.pickupPhoto && ['picked', 'confirming', 'delivered', 'disputed', 'refunded'].indexOf(order.status) !== -1) {
      photoCard.classList.remove('hidden');
      $('track-pickup-img').src = order.pickupPhoto;
    } else {
      photoCard.classList.add('hidden');
    }
    /* Delivery confirming window */
    var confirmCard = $('track-confirm');
    if (order.status === 'confirming') {
      confirmCard.classList.remove('hidden');
      if (order.deliveryPhoto) $('track-delivery-img').src = order.deliveryPhoto;
      tickConfirm();
    } else {
      confirmCard.classList.add('hidden');
    }
    /* Real map on top of the same data, when it can load */
    initTrackMap(order);
  }
  /* ---------- Tracking map (Leaflet, CARTO dark) ----------
     Shop, drop point and the rider on a real map. The rider marker
     uses the rider's actual shared latitude and longitude and moves
     on every poll. The position reaches this page only from pickup,
     exactly like the rest of the tracking payload. If the tiles fail
     to load, the styled CSS map above stays in charge. */
  var trackMap = null;
  function initTrackMap(order) {
    if (!window.JEMaps || typeof order.shopLat !== 'number') return;
    var el = $('track-map');
    if (!el) return;
    if (trackMap && trackMap.orderId !== order.id) {
      trackMap.handle.destroy();
      trackMap = null;
    }
    if (!trackMap) {
      el.classList.remove('hidden');
      var cssNow = $('track-cssmap');
      if (cssNow) cssNow.classList.add('hidden');
      var handle = window.JEMaps.create(el, {
        center: [(order.shopLat + order.dropLat) / 2, (order.shopLng + order.dropLng) / 2],
        zoom: 15,
        onReady: function () { handle.map.invalidateSize(); drawTrackMap(order); },
        onFail: function (h) {
          if (h) h.destroy();
          trackMap = null;
          el.classList.add('hidden');
          var css = $('track-cssmap');
          if (css) css.classList.remove('hidden');
        },
      });
      if (!handle) {
        el.classList.add('hidden');
        var cssBack = $('track-cssmap');
        if (cssBack) cssBack.classList.remove('hidden');
        return;
      }
      trackMap = { handle: handle, orderId: order.id, shopMarker: null, dropMarker: null, riderMarker: null, line: null };
    }
    trackMap.handle.map.invalidateSize();
    drawTrackMap(order);
  }
  function drawTrackMap(order) {
    if (!trackMap || trackMap.orderId !== order.id) return;
    var map = trackMap.handle.map;
    var shop = [order.shopLat, order.shopLng];
    var drop = [order.dropLat, order.dropLng];
    if (!trackMap.shopMarker) {
      trackMap.shopMarker = window.L.marker(shop, { icon: window.JEMaps.pinIcon('blue', order.shopName) }).addTo(map);
      trackMap.dropMarker = window.L.marker(drop, { icon: window.JEMaps.pinIcon('green', 'Deliver Here') }).addTo(map);
      trackMap.line = window.L.polyline([shop, drop], { color: '#7db4ff', weight: 4, opacity: 0.9 }).addTo(map);
      map.fitBounds(window.L.latLngBounds([shop, drop]).pad(0.3));
    }
    var loc = order.riderLocation;
    var showRider = loc && (order.status === 'picked' || order.status === 'confirming') && typeof loc.lat === 'number' && typeof loc.lng === 'number';
    if (showRider) {
      if (trackMap.riderMarker) { trackMap.riderMarker.setLatLng([loc.lat, loc.lng]); }
      else { trackMap.riderMarker = window.L.marker([loc.lat, loc.lng], { icon: window.JEMaps.pinIcon('amber', 'Rider') }).addTo(map); }
    } else if (trackMap.riderMarker) {
      trackMap.riderMarker.remove();
      trackMap.riderMarker = null;
    }
  }

  function tickConfirm() {
    if (!lastOrder || lastOrder.status !== 'confirming') return;
    var endsAt = lastOrder.deliveredAt + (lastOrder.releaseSeconds || 120) * 1000;
    var left = Math.max(0, Math.round((endsAt - Date.now()) / 1000));
    var mm = Math.floor(left / 60), ss = left % 60;
    $('track-confirm-left').textContent = mm + ':' + (ss < 10 ? '0' : '') + ss;
  }
  $('track-not-received').addEventListener('click', function () {
    if (!currentOrderId) return;
    api('/api/orders/' + currentOrderId + '/not-received', { method: 'POST', body: {} }).then(function (data) {
      lastOrder = data.order;
      renderTracking(data.order);
      toast('Issue raised. The rider payment is on hold while the Check Centre looks at it.');
    }).catch(function (e) { toast(e.message); });
  });
  $('track-home').addEventListener('click', function () { stopPolling(); enterMain('menu'); });

  function startPolling() {
    stopPolling();
    tickTimer = setInterval(function () { tickWaiting(); tickConfirm(); }, 500);
    pollTimer = setInterval(function () {
      if (!currentOrderId) return;
      api('/api/orders/' + currentOrderId).then(function (data) {
        var order = data.order;
        var wasStatus = lastOrder ? lastOrder.status : '';
        lastOrder = order;
        if (order.status === 'broadcast') { renderWaiting(order); }
        else if (order.status === 'cancelled') { stopPolling(); toast('This order was cancelled.'); enterMain('menu'); }
        else {
          if (wasStatus === 'broadcast') openTracking(order); else renderTracking(order);
        }
      }).catch(function () {});
    }, 3000);
  }

  /* ---------- Profile ---------- */
  function renderProfile() {
    var acc = store.account;
    if (!acc) return;
    $('profile-name').textContent = acc.name;
    $('profile-mobile').textContent = 'Mobile ' + acc.mobile;
    api('/api/orders/mine').then(function (data) {
      var wrap = $('profile-orders');
      wrap.innerHTML = '';
      if (!data.orders.length) { wrap.innerHTML = '<div class="empty">No orders yet. Your orders will appear here.</div>'; return; }
      data.orders.forEach(function (o) {
        var card = document.createElement('div');
        card.className = 'card';
        var statusText = { broadcast: 'Looking for a rider', accepted: 'Rider accepted', picked: 'On the way', confirming: 'Delivered, confirming', delivered: 'Delivered', disputed: 'Delivery issue raised', refunded: 'Refunded', cancelled: 'Cancelled' }[o.status];
        card.innerHTML = '<h3></h3><p class="small muted" style="font-weight:600"></p><p class="small" style="font-weight:700;margin-top:4px"></p>';
        card.querySelector('h3').textContent = o.shopName;
        card.querySelectorAll('p')[0].textContent = o.number + ' · ' + o.items.map(function (i) { return i.name + ' × ' + i.qty; }).join(', ');
        card.querySelectorAll('p')[1].textContent = statusText + ' · Rs ' + o.paidAmount;
        if (['broadcast', 'accepted', 'picked', 'confirming', 'disputed'].indexOf(o.status) !== -1) {
          card.style.cursor = 'pointer';
          card.addEventListener('click', function () {
            currentOrderId = o.id; lastOrder = o;
            if (o.status === 'broadcast') openWaiting(o); else openTracking(o);
          });
        }
        wrap.appendChild(card);
      });
    }).catch(function () {});
  }
  $('profile-logout').addEventListener('click', function () {
    api('/api/logout', { method: 'POST', body: {} }).catch(function () {});
    store.token = ''; store.account = null;
    show('screen-login');
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  }
})();
