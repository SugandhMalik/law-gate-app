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
    get place() { try { return JSON.parse(localStorage.getItem('je_place') || 'null'); } catch (e) { return null; } },
    set place(v) { v ? localStorage.setItem('je_place', JSON.stringify(v)) : localStorage.removeItem('je_place'); },
  };

  var shops = [];
  var points = [];
  var pointCoords = {};
  var hostels = [];
  var pgs = [];
  var gateStatus = null;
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
    ['view-menu', 'view-shop', 'view-pay', 'view-gate', 'view-waiting', 'view-tracking', 'view-profile', 'view-setting', 'view-notifications', 'view-delivery'].forEach(function (v) {
      $(v).classList.toggle('hidden', v !== 'view-' + name);
    });
    if (name !== 'delivery') stopPartnerPoll();
    document.querySelectorAll('#bottomnav button').forEach(function (b) {
      var nav = b.getAttribute('data-nav');
      var on = (nav === name) || (nav === 'menu' && (name === 'shop' || name === 'pay' || name === 'gate' || name === 'waiting' || name === 'tracking' || name === 'notifications'));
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
      if (store.point) { enterMain(window.location.hash === '#delivery' ? 'delivery' : 'menu'); } else { show('screen-location'); renderLocation(); }
    } else {
      show('screen-login');
    }
    loadShops();
    loadGateStatus();
  }

  function loadShops() {
    api('/api/shops').then(function (data) {
      shops = data.shops; points = data.points; pointCoords = data.pointCoords || {};
      hostels = data.hostels || []; pgs = data.pgs || [];
      renderCategories(); renderShops(); renderLocation();
      if (!$('screen-location').classList.contains('hidden')) initLocMap();
    }).catch(function () {});
  }

  function loadGateStatus() {
    api('/api/gate-status').then(function (data) {
      gateStatus = data;
      renderGateCard();
    }).catch(function () {});
  }

  /* ---------- Notifications: the broadcast view ----------
     Every new food order and every new main gate pickup is broadcast
     to all logged in users. The unread count sits in two places: a
     badge on the JUSTEAT logo in the header, and the Notifications
     row on the Setting screen. Tapping either one opens this view,
     which marks everything seen and clears both counts. A slow poll
     keeps the counts fresh while the user is in the app, so a new
     request shows up without the user doing anything. When
     notification permission has been granted, the poll also raises a
     system notification for each new broadcast, so a user sitting
     elsewhere in the phone sees it while the app is open. */
  var notifTimer = null;
  var lastNotifSeq = null;
  function notifTime(ts) {
    var d = new Date(ts);
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  }
  function renderNotifBadge(unread) {
    var b = $('notif-badge');
    if (b) { b.textContent = unread; b.classList.toggle('hidden', !unread); }
    var c = $('setting-notif-count');
    if (c) { c.textContent = unread; c.classList.toggle('hidden', !unread); }
  }
  function renderNotifList(list) {
    var wrap = $('notif-list');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!list || !list.length) {
      wrap.innerHTML = '<div class="empty">No notifications yet. New food requests and main gate pickups will appear here.</div>';
      return;
    }
    list.forEach(function (n) {
      var card = document.createElement('div');
      card.className = 'card';
      var p = document.createElement('p');
      p.className = 'small';
      p.style.cssText = 'font-weight:700;line-height:1.5';
      p.textContent = n.text;
      var t = document.createElement('p');
      t.className = 'small muted';
      t.style.cssText = 'font-weight:600;margin-top:4px';
      t.textContent = notifTime(n.createdAt);
      card.appendChild(p);
      card.appendChild(t);
      wrap.appendChild(card);
    });
  }
  function showSystemNotification(n) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.ready.then(function (reg) {
      reg.showNotification('JustEat', {
        body: n.text,
        icon: '/images/icon-192.png',
        tag: 'je-' + n.id
      });
    }).catch(function () {});
  }
  function refreshNotifs() {
    if (!store.token) return;
    api('/api/notifications').then(function (data) {
      renderNotifBadge(data.unread);
      var list = data.notifications || [];
      var maxSeq = list.reduce(function (m, n) { return Math.max(m, n.seq || 0); }, 0);
      if (lastNotifSeq === null) {
        /* First read in this session: remember where the list ends
           and raise nothing, so old broadcasts never fire at once. */
        lastNotifSeq = maxSeq;
      } else if (maxSeq > lastNotifSeq) {
        var fresh = list.filter(function (n) { return (n.seq || 0) > lastNotifSeq; });
        lastNotifSeq = maxSeq;
        if ($('view-notifications').classList.contains('hidden')) {
          /* A burst of many at once shows only the newest one. */
          var toShow = fresh.length > 3 ? [fresh[0]] : fresh.slice().reverse();
          toShow.forEach(showSystemNotification);
        }
      }
      if (!$('view-notifications').classList.contains('hidden')) renderNotifList(list);
    }).catch(function () {});
  }
  function startNotifPoll() {
    if (notifTimer) return;
    refreshNotifs();
    notifTimer = setInterval(refreshNotifs, 10000);
  }
  function openNotifications() {
    showView('notifications');
    api('/api/notifications').then(function (data) {
      renderNotifList(data.notifications);
      return api('/api/notifications/seen', { method: 'POST', body: {} });
    }).then(function () { renderNotifBadge(0); }).catch(function () {});
  }
  $('logo-notif').addEventListener('click', openNotifications);
  $('setting-notif').addEventListener('click', openNotifications);
  $('notif-back').addEventListener('click', function () { showView('menu'); });

  /* ---------- Push notifications: permission asked at install ----------
     Permission is asked only when the app is installed (the
     appinstalled event) or when it is launched as an installed app
     and permission was never asked before. It is never asked on a
     plain browser tab load, and once the user has answered it is
     never asked again. When permission is granted, the browser push
     subscription, if the browser offers one, is saved on the account
     so a background push sender can be wired up later. True
     background push while the app is fully closed is not live yet:
     it still needs VAPID keys on the server and a send step. What
     works today is the install time ask plus the system
     notifications the poll raises while the app is open. */
  var PUSH_ASKED_KEY = 'je_push_asked';
  function pushAlreadyAsked() {
    try { return !!localStorage.getItem(PUSH_ASKED_KEY); } catch (e) { return false; }
  }
  function markPushAsked() {
    try { localStorage.setItem(PUSH_ASKED_KEY, '1'); } catch (e) {}
  }
  function savePushSubscription() {
    if (!store.token) return;
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.getSubscription().then(function (existing) {
        if (existing) return existing;
        return reg.pushManager.subscribe({ userVisibleOnly: true }).catch(function () { return null; });
      });
    }).then(function (sub) {
      if (!sub) return;
      api('/api/push-subscription', { method: 'POST', body: { subscription: sub.toJSON() } }).catch(function () {});
    }).catch(function () {});
  }
  function askPushPermission() {
    if (!('Notification' in window)) return;
    if (Notification.permission !== 'default') { savePushSubscription(); return; }
    if (pushAlreadyAsked()) return;
    markPushAsked();
    Notification.requestPermission().then(function () { savePushSubscription(); }).catch(function () {});
  }
  window.addEventListener('appinstalled', function () { askPushPermission(); });
  function isInstalledApp() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }

  /* ---------- Login: one login for everyone ----------
     There is no customer and rider split at login any more. The
     delivery partner lives inside the app, on the Delivery screen. */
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
      if (store.point) { enterMain('menu'); } else { show('screen-location'); renderLocation(); }
    }).catch(function (e) { $('login-error').textContent = e.message; });
  });

  /* ---------- Location: Sam's deliver to design ----------
     The dark map stays open in the background. The blue sheet in front
     carries the white heading and three tabs in a white bar: HOSTELS
     (a SEARCH HOSTEL NAME field over BH01 to BH08 and GH01 to GH08 as
     black pills), PG (a SEARCH PG NAME field over the PG list) and
     MAPS (the sheet shrinks to the heading, the confirm button and
     the tab bar at its bottom, and a fixed centre pin with a DELIVER
     HERE pill decides the drop). Both search fields filter their
     pills live. Picking any place flies the map to it and shows its
     pin at once. */
  var selectedPlace = null; // { label, type, lat, lng }
  var locTab = 'hostels';

  function placeCoords(label) {
    var all = hostels.concat(pgs);
    for (var i = 0; i < all.length; i++) if (all[i].name === label) return all[i];
    var c = pointCoords[label];
    return c ? { name: label, lat: c.lat, lng: c.lng } : null;
  }
  function currentPlace() {
    if (selectedPlace) return selectedPlace;
    var stored = store.place;
    if (stored && stored.label) {
      if (stored.type !== 'mappin') {
        var fresh = placeCoords(stored.label);
        if (fresh) return { label: stored.label, type: stored.type, lat: fresh.lat, lng: fresh.lng };
      }
      return stored;
    }
    if (store.point) {
      var c = placeCoords(store.point);
      if (c) {
        var t = 'point';
        hostels.forEach(function (h) { if (h.name === store.point) t = 'hostel'; });
        pgs.forEach(function (p) { if (p.name === store.point) t = 'pg'; });
        return { label: store.point, type: t, lat: c.lat, lng: c.lng };
      }
    }
    if (hostels.length) return { label: hostels[0].name, type: 'hostel', lat: hostels[0].lat, lng: hostels[0].lng };
    return { label: 'Hostel Block', type: 'point', lat: 31.262, lng: 75.698 };
  }

  function renderLocation() {
    if (!$('hostel-col-bh')) return;
    selectedPlace = currentPlace();
    /* Which tab to open on: the tab that holds the current place. */
    if (selectedPlace.type === 'hostel') locTab = 'hostels';
    else if (selectedPlace.type === 'pg') locTab = 'pg';
    else if (selectedPlace.type === 'mappin') locTab = 'map';
    renderLocTabs();
    var bh = $('hostel-col-bh');
    var gh = $('hostel-col-gh');
    bh.innerHTML = ''; gh.innerHTML = '';
    hostels.forEach(function (h) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'place-pill' + (selectedPlace.label === h.name ? ' selected' : '');
      b.textContent = h.name;
      b.addEventListener('click', function () { selectPlace({ label: h.name, type: 'hostel', lat: h.lat, lng: h.lng }); });
      (h.name.indexOf('BH') === 0 ? bh : gh).appendChild(b);
    });
    var pgWrap = $('pg-list');
    pgWrap.innerHTML = '';
    pgs.forEach(function (p) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'place-pill pg' + (selectedPlace.label === p.name ? ' selected' : '');
      b.textContent = p.name;
      b.addEventListener('click', function () { selectPlace({ label: p.name, type: 'pg', lat: p.lat, lng: p.lng }); });
      pgWrap.appendChild(b);
    });
    /* The main gate shortcut only makes sense for a hostel drop. */
    $('loc-gate-btn').classList.toggle('hidden', selectedPlace.type !== 'hostel');
    updateLocMarkers();
    applyLocSearch();
  }

  /* Live filtering for the two search fields on the deliver to sheet.
     Typing in SEARCH HOSTEL NAME or SEARCH PG NAME hides the pills
     that do not match, as Sam's design shows. */
  function applyLocSearch() {
    var hq = ($('hostel-search') ? $('hostel-search').value : '').trim().toLowerCase();
    document.querySelectorAll('#loctab-hostels .place-pill').forEach(function (b) {
      b.style.display = (!hq || b.textContent.toLowerCase().indexOf(hq) !== -1) ? '' : 'none';
    });
    var pq = ($('pg-search') ? $('pg-search').value : '').trim().toLowerCase();
    document.querySelectorAll('#loctab-pg .place-pill').forEach(function (b) {
      b.style.display = (!pq || b.textContent.toLowerCase().indexOf(pq) !== -1) ? '' : 'none';
    });
  }
  ['hostel-search', 'pg-search'].forEach(function (id) {
    var el = $(id);
    if (el) el.addEventListener('input', applyLocSearch);
  });

  function renderLocTabs() {
    document.querySelectorAll('#loc-seg button').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-loctab') === locTab);
      /* Sam's design reads MAP on the list tabs and MAPS on the map
         tab itself. Copy that exactly. */
      if (b.getAttribute('data-loctab') === 'map') b.textContent = locTab === 'map' ? 'MAPS' : 'MAP';
    });
    $('loctab-hostels').classList.toggle('hidden', locTab !== 'hostels');
    $('loctab-pg').classList.toggle('hidden', locTab !== 'pg');
    $('loctab-map').classList.toggle('hidden', locTab !== 'map');
    $('loc-sheet').classList.toggle('mapmode', locTab === 'map');
    $('loc-centre-pin').classList.toggle('hidden', locTab !== 'map');
    if (locTab === 'map' && locMap) locMap.handle.map.invalidateSize();
  }
  document.querySelectorAll('#loc-seg button').forEach(function (b) {
    b.addEventListener('click', function () {
      locTab = b.getAttribute('data-loctab');
      renderLocTabs();
      if (locMap) setTimeout(function () { locMap.handle.map.invalidateSize(); }, 60);
    });
  });

  function selectPlace(place) {
    selectedPlace = place;
    renderLocation();
    /* The map flies to the place and its pin shows at once. */
    if (locMap && typeof place.lat === 'number') {
      locMap.handle.map.flyTo([place.lat, place.lng], 16, { duration: 0.7 });
      if (locMap.sel) { locMap.sel.setLatLng([place.lat, place.lng]); }
      else {
        locMap.sel = window.L.marker([place.lat, place.lng], { icon: window.JEMaps.pinIcon('blue', place.label, true) }).addTo(locMap.handle.map);
      }
      locMap.sel.setIcon(window.JEMaps.pinIcon('blue', place.label, true));
    }
  }

  function confirmPlace() {
    var place = selectedPlace || currentPlace();
    if (locTab === 'map') {
      var centre = campusCentre();
      if (locMap) {
        var c = locMap.handle.map.getCenter();
        centre = [c.lat, c.lng];
      }
      place = { label: 'Map pin', type: 'mappin', lat: Math.round(centre[0] * 1e6) / 1e6, lng: Math.round(centre[1] * 1e6) / 1e6 };
      selectedPlace = place;
    }
    store.place = place;
    store.point = place.label;
    return place;
  }
  $('point-confirm').addEventListener('click', function () {
    confirmPlace();
    enterMain('menu');
  });
  $('loc-gate-btn').addEventListener('click', function () {
    confirmPlace();
    enterMain('menu');
    openGate();
  });

  /* ---------- Location map (Leaflet, CARTO dark) ----------
     The real map replaces the styled CSS graphic only once its tiles
     have actually loaded. If Leaflet or the tiles fail, the CSS
     graphic stays and the point list works exactly as before. */
  var locMap = null;
  function campusCentre() {
    var lat = 0, lng = 0, n = 0;
    Object.keys(pointCoords).forEach(function (p) {
      var c = pointCoords[p];
      if (c) { lat += c.lat; lng += c.lng; n++; }
    });
    return n ? [lat / n, lng / n] : [31.2572, 75.7015];
  }
  function allPlaces() {
    var out = [];
    points.forEach(function (name) {
      var c = pointCoords[name];
      if (c) out.push({ label: name, type: 'point', lat: c.lat, lng: c.lng });
    });
    hostels.forEach(function (h) { out.push({ label: h.name, type: 'hostel', lat: h.lat, lng: h.lng }); });
    pgs.forEach(function (p) { out.push({ label: p.name, type: 'pg', lat: p.lat, lng: p.lng }); });
    return out;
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
    locMap = { handle: handle, markers: {}, you: null, sel: null };
    var bounds = [];
    var sel = currentPlace();
    allPlaces().forEach(function (pl) {
      var marker = window.L.marker([pl.lat, pl.lng], { icon: window.JEMaps.pinIcon('blue', pl.label, sel.label === pl.label) }).addTo(handle.map);
      marker.on('click', function () { selectPlace({ label: pl.label, type: pl.type, lat: pl.lat, lng: pl.lng }); });
      locMap.markers[pl.label] = marker;
      bounds.push([pl.lat, pl.lng]);
    });
    if (bounds.length) handle.map.fitBounds(window.L.latLngBounds(bounds).pad(0.18));
  }
  function updateLocMarkers() {
    if (!locMap) return;
    var sel = selectedPlace || currentPlace();
    Object.keys(locMap.markers).forEach(function (label) {
      locMap.markers[label].setIcon(window.JEMaps.pinIcon('blue', label, sel.label === label));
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
        allPlaces().forEach(function (pl) {
          var d = (pl.lat - lat) * (pl.lat - lat) + (pl.lng - lng) * (pl.lng - lng);
          if (d < bestDist) { bestDist = d; best = pl; }
        });
        if (best) { selectPlace(best); toast('Nearest delivery point selected: ' + best.label); }
      }
    }, function () { toast('Location could not be read. Please pick your place from the list'); });
  });

  function enterMain(view) {
    $('header-point').textContent = store.point || 'Hostel Block';
    var sp = $('setting-point'); if (sp) sp.textContent = store.point || 'Hostel Block';
    show('screen-main');
    showView(view || 'menu');
    if (view === 'profile') renderProfile();
    if (view === 'delivery') renderDelivery();
    renderGateCard();
    startNotifPoll();
    /* Installed app launches ask for push permission here, once.
       Plain browser tab visits never ask. */
    if (isInstalledApp()) askPushPermission();
    savePushSubscription();
  }
  $('header-change').addEventListener('click', function () { show('screen-location'); renderLocation(); });
  $('setting-change').addEventListener('click', function () { show('screen-location'); renderLocation(); });

  /* ---------- Bottom nav ---------- */
  document.querySelectorAll('#bottomnav button').forEach(function (b) {
    b.addEventListener('click', function () {
      var nav = b.getAttribute('data-nav');
      if (nav === 'location') { show('screen-location'); renderLocation(); }
      else if (nav === 'menu') { enterMain('menu'); }
      else if (nav === 'delivery') { enterMain('delivery'); }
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

  /* ---------- Main gate pickup ---------- */
  function renderGateCard() {
    var card = $('gate-card');
    if (!card) return;
    var place = currentPlace();
    var isHostel = place.type === 'hostel';
    card.classList.toggle('hidden', !isHostel);
    var wrap = $('gate-card-wrap');
    if (wrap) wrap.style.display = isHostel ? '' : 'none';
    if (!isHostel) return;
    var status = $('gate-card-status');
    var btn = $('gate-card-btn');
    if (!gateStatus) { status.textContent = ''; btn.disabled = false; return; }
    if (gateStatus.open) {
      status.textContent = 'Open now. It closes at ' + gateStatus.closesLabel + '.';
      status.style.color = 'var(--green)';
      btn.disabled = false;
    } else {
      status.textContent = 'Main gate pickup is closed right now. It opens at ' + gateStatus.opensLabel + '.';
      status.style.color = 'var(--red)';
      btn.disabled = true;
    }
  }
  $('gate-card-btn').addEventListener('click', openGate);
  function openGate() {
    var place = currentPlace();
    if (place.type !== 'hostel') { toast('Main gate pickup delivers to hostels. Please pick your hostel as the delivery point.'); return; }
    $('gate-drop').textContent = place.label;
    $('gate-error').textContent = '';
    showView('gate');
  }
  $('gate-back').addEventListener('click', function () { showView('menu'); });
  $('gate-now').addEventListener('click', function () {
    var place = currentPlace();
    $('gate-error').textContent = '';
    api('/api/gate-pickups', {
      method: 'POST',
      body: { dropPoint: place.label, deliveryCharge: parseInt($('gate-charge').value, 10), note: $('gate-note').value.trim() },
    }).then(function (data) {
      currentOrderId = data.order.id;
      lastOrder = data.order;
      $('gate-note').value = '';
      openWaiting(data.order);
    }).catch(function (e) { $('gate-error').textContent = e.message; });
  });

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
    api('/api/suggest?shopId=' + encodeURIComponent(shop.id) + '&point=' + encodeURIComponent(currentPlace().label)).then(function (data) {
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
    var place = currentPlace();
    $('pay-error').textContent = '';
    api('/api/orders', { method: 'POST', body: { shopId: shop.id, items: items, deliveryCharge: parseInt($('pay-charge').value, 10), dropPoint: place.label, dropType: place.type, dropLat: place.lat, dropLng: place.lng } }).then(function (data) {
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
    if (order.kind === 'gate') {
      var grow = document.createElement('div');
      grow.className = 'bill-row';
      grow.innerHTML = '<span></span><span></span>';
      grow.children[0].textContent = 'Main gate pickup to ' + order.dropPoint;
      grow.children[1].textContent = order.note ? '' : '';
      wrap.appendChild(grow);
      if (order.note) {
        var nrow = document.createElement('div');
        nrow.className = 'bill-row';
        nrow.innerHTML = '<span></span><span></span>';
        nrow.children[0].textContent = 'Arriving: ' + order.note;
        nrow.children[1].textContent = '';
        wrap.appendChild(nrow);
      }
    }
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
      { name: order.kind === 'gate' ? 'Rider collecting at the main gate' : 'Rider placing the order', sub: order.kind === 'gate' ? (order.riderName ? order.riderName + ' is collecting your food at the Campus Main Gate' : 'Waiting for a rider') : (order.riderName ? order.riderName + ' is buying your food at ' + order.shopName : 'Waiting for a rider'), done: s.picked || s.delivered, now: s.accepted && !s.picked },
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
    /* Drop deadline and late deduction, live while the rider is coming */
    var dlCard = $('track-deadline');
    if (order.status === 'picked' && order.deadlineAt) {
      dlCard.classList.remove('hidden');
      tickDeadline();
    } else {
      dlCard.classList.add('hidden');
    }
    /* Main gate handover code prompt */
    var codeCard = $('track-code');
    var showCode = order.kind === 'gate' && order.status === 'accepted' && !!order.codeAskedAt;
    codeCard.classList.toggle('hidden', !showCode);
    if (showCode) {
      var codeSent = !!order.handoverCode;
      $('track-code-form').classList.toggle('hidden', codeSent);
      $('track-code-sent').classList.toggle('hidden', !codeSent);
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

  function tickDeadline() {
    if (!lastOrder || lastOrder.status !== 'picked' || !lastOrder.deadlineAt) return;
    var el = $('track-deadline-text');
    if (!el) return;
    var now = Date.now();
    var stopped = !!lastOrder.withinCircleAt;
    var end = stopped ? lastOrder.withinCircleAt : now;
    var lateMs = end - lastOrder.deadlineAt;
    var ded = lastOrder.deduction || 0;
    if (lateMs <= 0) {
      var left = Math.max(0, Math.round((lastOrder.deadlineAt - now) / 1000));
      var mm = Math.floor(left / 60), ss = left % 60;
      el.textContent = 'Your rider has ' + mm + ':' + (ss < 10 ? '0' : '') + ss + ' left to reach you before the late deduction starts.' +
        (stopped ? ' Your rider has already reached your area.' : '');
      return;
    }
    var mins = Math.ceil(lateMs / 60000);
    var minText = mins === 1 ? '1 minute' : mins + ' minutes';
    if (stopped) {
      el.textContent = 'Your rider reached your area ' + minText + ' past the deadline. Deduction from the delivery charge: Rs ' + ded + '. It has stopped growing.';
    } else {
      el.textContent = 'Your rider is running late, ' + minText + ' past the deadline. Deduction so far: Rs ' + ded + ' from the delivery charge. It stops growing the moment your rider reaches your area.';
    }
  }
  $('track-code-send').addEventListener('click', function () {
    if (!currentOrderId) return;
    var code = $('track-code-input').value.trim();
    if (!code) { toast('Please enter the handover code'); return; }
    api('/api/orders/' + currentOrderId + '/send-code', { method: 'POST', body: { code: code } }).then(function (data) {
      lastOrder = data.order;
      renderTracking(data.order);
      toast('Code sent to your rider.');
    }).catch(function (e) { toast(e.message); });
  });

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
    tickTimer = setInterval(function () { tickWaiting(); tickConfirm(); tickDeadline(); }, 500);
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

  /* ================= Delivery screen =================
     One screen, two halves. Below, my own deliveries: my food
     orders and my main gate pickup requests with live status.
     Above, the delivery partner block: joining steps, the RIDER
     MODE switch, incoming requests and deliveries in hand. The
     partner is the same logged in user; nothing here touches his
     customer ordering. */

  function deliveryStatusText(o) {
    return { broadcast: 'Looking for a rider', accepted: 'Rider accepted', picked: 'On the way', confirming: 'Delivered, confirming', delivered: 'Delivered', disputed: 'Delivery issue raised', refunded: 'Refunded', cancelled: 'Cancelled' }[o.status];
  }
  function renderMyDeliveries() {
    api('/api/orders/mine').then(function (data) {
      var wrap = $('delivery-list');
      if (!wrap) return;
      wrap.innerHTML = '';
      if (!data.orders.length) {
        wrap.innerHTML = '<div class="empty">You have no deliveries yet. Order food or raise a main gate pickup and it will appear here.</div>';
        return;
      }
      data.orders.forEach(function (o) {
        var card = document.createElement('div');
        card.className = 'card';
        card.innerHTML = '<h3></h3><p class="small muted" style="font-weight:600"></p><p class="small" style="font-weight:700;margin-top:4px"></p>';
        card.querySelector('h3').textContent = o.kind === 'gate' ? 'MAIN GATE PICKUP' : o.shopName;
        card.querySelectorAll('p')[0].textContent = o.kind === 'gate'
          ? o.number + ' · To ' + o.dropPoint + (o.note ? ' · ' + o.note : '')
          : o.number + ' · ' + o.items.map(function (i) { return i.name + ' × ' + i.qty; }).join(', ');
        card.querySelectorAll('p')[1].textContent = deliveryStatusText(o) + ' · Rs ' + o.paidAmount;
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
  $('delivery-order-btn').addEventListener('click', function () { enterMain('menu'); });
  $('delivery-gate-btn').addEventListener('click', openGate);

  /* ---------- Partner state ---------- */
  var partnerVerification = { status: 'none', documents: null, clip: null };
  var partnerModeOn = false;
  var partnerLocationAllowed = false;
  var partnerPollTimer = null;
  var partnerTickTimer = null;
  var requestsCache = [];
  var mineCache = [];
  var activeOrdersCache = [];
  var shareTimer = null;
  var photoStore = {};

  function renderDelivery() {
    renderMyDeliveries();
    refreshPartnerMe();
    startPartnerPoll();
  }
  function startPartnerPoll() {
    if (partnerPollTimer) return;
    partnerPollTimer = setInterval(function () {
      if ($('view-delivery').classList.contains('hidden')) return;
      if (partnerVerification.status === 'approved') {
        if (partnerModeOn) refreshRequests();
        refreshMine();
      }
      renderMyDeliveries();
    }, 4000);
    partnerTickTimer = setInterval(tickPartnerClocks, 500);
  }
  function stopPartnerPoll() {
    if (partnerPollTimer) { clearInterval(partnerPollTimer); partnerPollTimer = null; }
    if (partnerTickTimer) { clearInterval(partnerTickTimer); partnerTickTimer = null; }
  }
  function refreshPartnerMe() {
    api('/api/rider/me').then(function (data) {
      var r = data.rider;
      partnerVerification = r.verification || partnerVerification;
      partnerModeOn = r.riderMode !== false;
      partnerLocationAllowed = !!r.locationAllowed;
      if (store.account) {
        store.account.verification = partnerVerification;
        store.account.riderMode = partnerModeOn;
        store.account.locationAllowed = partnerLocationAllowed;
      }
      renderPartner();
      if (partnerVerification.status === 'approved') {
        if (partnerModeOn) refreshRequests();
        refreshMine();
        requestPartnerLocation();
      }
    }).catch(function () {});
  }

  function renderPartner() {
    var v = partnerVerification;
    var approved = v.status === 'approved';
    var btn = $('partner-mode');
    btn.classList.toggle('on', approved && partnerModeOn);
    btn.classList.toggle('off', !(approved && partnerModeOn));
    btn.setAttribute('aria-pressed', approved && partnerModeOn ? 'true' : 'false');
    var status = $('partner-status');
    if (v.status === 'none') status.textContent = 'You are not a delivery partner yet. Send your documents below to join.';
    else if (v.status === 'pending') status.textContent = 'Your documents are with the Check Centre. Once they are approved, you can switch rider mode on and take requests.';
    else if (v.status === 'rejected') status.textContent = 'Your documents were not approved.' + (v.reason ? ' Reason given: ' + v.reason + '.' : ' Please check your documents and send them again.');
    else if (partnerModeOn) status.textContent = 'You are an approved delivery partner and your rider mode is on. New requests will reach you here.';
    else status.textContent = 'You are an approved delivery partner. Your rider mode is off, so new requests will not reach you.';
    $('partner-join').classList.toggle('hidden', !(v.status === 'none' || v.status === 'rejected'));
    $('partner-work').classList.toggle('hidden', !approved);
    var docs = $('verify-docs');
    if (v.documents) {
      docs.classList.remove('hidden');
      docs.textContent = 'Student ID: ' + v.documents.studentId + ' · Aadhaar: ' + v.documents.aadhaar + ' · PAN: ' + v.documents.pan +
        (v.clip ? ' · Selfie video: ' + v.clip.duration + ' seconds' : '');
      if (v.status === 'rejected' || v.status === 'none') {
        if (!$('doc-student').value) $('doc-student').value = v.documents.studentId || '';
        if (!$('doc-aadhaar').value) $('doc-aadhaar').value = v.documents.aadhaar || '';
        if (!$('doc-pan').value) $('doc-pan').value = v.documents.pan || '';
      }
    } else {
      docs.classList.add('hidden');
    }
    if (approved) renderLocationGate();
  }

  $('partner-mode').addEventListener('click', function () {
    if (partnerVerification.status !== 'approved') {
      toast('Only approved delivery partners can turn rider mode on. Send your documents and wait for the Check Centre to approve them.');
      return;
    }
    var next = !partnerModeOn;
    api('/api/rider/mode', { method: 'POST', body: { on: next } }).then(function (data) {
      partnerModeOn = data.riderMode;
      renderPartner();
      toast(partnerModeOn ? 'Rider mode is on. New requests will reach you.' : 'Rider mode is off. New requests will not reach you.');
      if (partnerModeOn) { refreshRequests(); refreshNotifs(); }
      else { requestsCache = []; renderRequests(); }
    }).catch(function (e) { toast(e.message); });
  });

  /* ---------- Partner joining: documents plus selfie video ---------- */
  var recordedDuration = 0;
  var recording = false;
  $('clip-record').addEventListener('click', function () {
    if (recording) return;
    recording = true;
    var btn = $('clip-record');
    btn.disabled = true;
    btn.textContent = 'RECORDING';
    var video = $('clip-preview');
    var stream = null;
    var finish = function () {
      if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); }
      video.classList.add('hidden');
      $('clip-progress').classList.add('hidden');
      recording = false;
      btn.disabled = false;
      btn.textContent = 'RECORD SELFIE VIDEO AGAIN';
      recordedDuration = 3.5;
      $('clip-done').classList.remove('hidden');
      $('clip-done').textContent = 'Selfie video recorded, 3.5 seconds. Now submit everything for checking.';
    };
    var startTimer = function () {
      $('clip-progress').classList.remove('hidden');
      var started = Date.now();
      var iv = setInterval(function () {
        var pct = Math.min(100, ((Date.now() - started) / 3500) * 100);
        $('clip-fill').style.width = pct + '%';
        if (pct >= 100) { clearInterval(iv); finish(); }
      }, 100);
    };
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ video: true }).then(function (s) {
        stream = s;
        video.srcObject = s;
        video.classList.remove('hidden');
        startTimer();
      }).catch(function () { startTimer(); });
    } else {
      startTimer();
    }
  });
  $('verify-submit').addEventListener('click', function () {
    $('verify-error').textContent = '';
    var duration = recordedDuration || (partnerVerification && partnerVerification.clip ? partnerVerification.clip.duration : 0);
    if (!duration) { $('verify-error').textContent = 'Please record your selfie video first'; return; }
    api('/api/rider/verification', {
      method: 'POST',
      body: {
        studentId: $('doc-student').value.trim(),
        aadhaar: $('doc-aadhaar').value.trim(),
        pan: $('doc-pan').value.trim(),
        duration: duration,
      },
    }).then(function (data) {
      partnerVerification = data.verification;
      renderPartner();
      toast('Documents and video sent for checking.');
    }).catch(function (e) { $('verify-error').textContent = e.message; });
  });

  /* ---------- Live location (mandatory to take orders) ---------- */
  function renderLocationGate() {
    var box = $('location-status');
    if (!box) return;
    if (partnerLocationAllowed) {
      box.className = 'verify-status mt approved';
      box.textContent = 'Live location is on. You can take orders.';
      $('location-allow').classList.add('hidden');
    } else {
      box.className = 'verify-status mt rejected';
      box.textContent = 'Live location is off. You cannot take orders until it is on.';
      $('location-allow').classList.remove('hidden');
    }
  }
  function postPermission(ok) {
    api('/api/rider/location-permission', { method: 'POST', body: { allowed: ok } }).then(function (data) {
      partnerLocationAllowed = !!data.locationAllowed;
      renderLocationGate();
      updateSharing();
    }).catch(function () {});
  }
  function requestPartnerLocation() {
    if (!navigator.geolocation) { postPermission(false); return; }
    navigator.geolocation.getCurrentPosition(
      function () { postPermission(true); },
      function () { postPermission(false); },
      { timeout: 8000 }
    );
  }
  $('location-allow').addEventListener('click', requestPartnerLocation);
  function shareOnce() {
    if (!navigator.geolocation || !partnerLocationAllowed) return;
    navigator.geolocation.getCurrentPosition(function (pos) {
      activeOrdersCache.forEach(function (o) {
        api('/api/rider/orders/' + o.id + '/location', { method: 'POST', body: { lat: pos.coords.latitude, lng: pos.coords.longitude } }).catch(function () {});
      });
    }, function () {}, { timeout: 8000 });
  }
  function updateSharing() {
    var has = activeOrdersCache.length > 0;
    if (has && partnerLocationAllowed && !shareTimer) {
      shareOnce();
      shareTimer = setInterval(shareOnce, 8000);
    } else if ((!has || !partnerLocationAllowed) && shareTimer) {
      clearInterval(shareTimer);
      shareTimer = null;
    }
  }

  /* ---------- Photos (pickup and delivery proof) ---------- */
  function fileToDataUrl(file, cb) {
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, 900 / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        var url = canvas.toDataURL('image/jpeg', 0.72);
        if (url.length > 700 * 1024) url = canvas.toDataURL('image/jpeg', 0.5);
        cb(url);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }
  function wirePhoto(card, labelText, initialUrl, onReady) {
    var label = document.createElement('label');
    label.className = 'btn btn-ghost mt';
    label.style.display = 'block';
    label.style.textAlign = 'center';
    label.textContent = initialUrl ? 'PHOTO ADDED. TAP TO CHANGE' : labelText;
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    input.className = 'hidden';
    label.appendChild(input);
    var preview = document.createElement('img');
    preview.className = 'order-photo' + (initialUrl ? '' : ' hidden');
    preview.alt = 'Order photo';
    if (initialUrl) preview.src = initialUrl;
    input.addEventListener('change', function () {
      if (!input.files || !input.files[0]) return;
      fileToDataUrl(input.files[0], function (url) {
        preview.src = url;
        preview.classList.remove('hidden');
        label.childNodes[0].textContent = 'PHOTO ADDED. TAP TO CHANGE ';
        onReady(url);
      });
    });
    card.appendChild(label);
    card.appendChild(preview);
    return label;
  }

  /* ---------- Incoming requests ---------- */
  function countdownText(order) {
    var elapsed = Math.floor((Date.now() - order.roundStartedAt) / 1000);
    var left = Math.max(0, order.windowSeconds - elapsed);
    var mm = Math.floor(left / 60), ss = left % 60;
    return 'Respond within ' + mm + ':' + (ss < 10 ? '0' : '') + ss;
  }
  function deadlineText(order) {
    if (!order.deadlineAt) return '';
    var now = Date.now();
    var stopped = !!order.withinCircleAt;
    var end = stopped ? order.withinCircleAt : now;
    var lateMs = end - order.deadlineAt;
    var ded = order.deduction || 0;
    var dist = '';
    if (typeof order.dropDistanceM === 'number') {
      dist = stopped || order.dropDistanceM <= 500 ?
        ' You are inside the 500 metre drop circle.' :
        ' About ' + order.dropDistanceM + ' metres to the drop circle. Delivery opens inside it.';
    }
    if (lateMs <= 0) {
      var left = Math.max(0, Math.round((order.deadlineAt - now) / 1000));
      var mm = Math.floor(left / 60), ss = left % 60;
      return 'Drop deadline in ' + mm + ':' + (ss < 10 ? '0' : '') + ss + '.' + dist;
    }
    var mins = Math.ceil(lateMs / 60000);
    var minText = mins === 1 ? '1 minute' : mins + ' minutes';
    if (stopped) return 'You reached the drop circle ' + minText + ' late. Deduction: Rs ' + ded + ' from your delivery charge. It has stopped growing.';
    return 'You are ' + minText + ' past the drop deadline. Deduction so far: Rs ' + ded + ' from your delivery charge.' + dist;
  }
  function tickPartnerClocks() {
    document.querySelectorAll('[data-countdown]').forEach(function (el) {
      var order = requestsCache.find(function (o) { return o.id === el.getAttribute('data-countdown'); });
      if (order) el.textContent = countdownText(order);
    });
    document.querySelectorAll('[data-deadline]').forEach(function (el) {
      var order = mineCache.find(function (o) { return o.id === el.getAttribute('data-deadline'); });
      if (order) el.textContent = deadlineText(order);
    });
  }
  function refreshRequests() {
    if (!store.token) return;
    api('/api/rider/requests').then(function (data) {
      requestsCache = data.requests;
      renderRequests();
    }).catch(function () {});
  }
  function renderRequests() {
    var wrap = $('request-list');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!partnerModeOn) { wrap.innerHTML = '<div class="empty on-dark">Your rider mode is off. Turn it on to see new requests.</div>'; return; }
    if (!requestsCache.length) { wrap.innerHTML = '<div class="empty on-dark">No open requests right now. New orders will appear here.</div>'; return; }
    requestsCache.forEach(function (order) {
      var card = document.createElement('div');
      card.className = 'card';
      var itemsText = order.items.map(function (i) { return i.name + ' × ' + i.qty; }).join(', ');
      card.innerHTML =
        '<div class="route-block"><div class="route-dots"><span class="rd from"></span><span class="rl"></span><span class="rd to"></span></div>' +
        '<div class="route-text"><div class="from-name"></div><div class="small muted" style="font-weight:600"></div>' +
        '<div class="to-name"></div><div class="small muted" style="font-weight:600">Drop point</div></div></div>' +
        '<p class="small" style="font-weight:600;margin-top:8px"></p>' +
        '<div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:10px"><div><div class="small muted" style="font-weight:700">DELIVERY FARE FOR YOU</div><div class="fare-large"></div></div></div>' +
        '<div class="count-box mt" data-countdown="' + order.id + '"></div>' +
        '<div class="chip-row"><button type="button" class="chip" data-extra="5">+ Rs 5</button><button type="button" class="chip" data-extra="10">+ Rs 10</button></div>' +
        '<div class="action-row"><button type="button" class="btn btn-ghost" data-act="pass">PASS</button><button type="button" class="btn btn-green" data-act="accept"></button></div>';
      card.querySelector('.from-name').textContent = order.kind === 'gate' ? 'Campus Main Gate' : order.shopName;
      card.querySelector('.route-text .small').textContent = order.kind === 'gate' ? 'Collect from the Zomato or Swiggy delivery person' : (order.shopArea || 'Campus shop');
      card.querySelector('.to-name').textContent = order.dropPoint;
      if (order.kind === 'gate') {
        var tag = document.createElement('span');
        tag.className = 'pill-tag blue';
        tag.textContent = 'MAIN GATE PICKUP';
        tag.style.marginBottom = '8px';
        card.insertBefore(tag, card.firstChild);
        card.querySelector('p.small').textContent = (order.note ? 'Arriving: ' + order.note + ' · ' : 'Food ordered on Zomato or Swiggy · ') +
          'No food bill to pay. The customer already paid for the food.';
      } else {
        card.querySelector('p.small').textContent = itemsText + ' · Food bill Rs ' + order.foodTotal + ' (you pay at the shop and get it back)';
      }
      card.querySelector('.fare-large').textContent = 'Rs ' + order.deliveryCharge;
      card.querySelector('[data-countdown]').textContent = countdownText(order);
      card.querySelector('[data-act="accept"]').textContent = 'ACCEPT FOR RS ' + order.deliveryCharge;
      card.querySelectorAll('.chip').forEach(function (chip) {
        chip.addEventListener('click', function () {
          var extra = parseInt(chip.getAttribute('data-extra'), 10);
          api('/api/rider/orders/' + order.id + '/counter', { method: 'POST', body: { extra: extra } }).then(function () {
            chip.classList.add('sent');
            chip.textContent = 'OFFERED RS ' + (order.deliveryCharge + extra);
            toast('Offer sent. The customer can accept it from his waiting screen.');
          }).catch(function (e) { toast(e.message); });
        });
      });
      card.querySelector('[data-act="pass"]').addEventListener('click', function () {
        api('/api/rider/orders/' + order.id + '/pass', { method: 'POST', body: {} }).then(function () { refreshRequests(); }).catch(function (e) { toast(e.message); });
      });
      card.querySelector('[data-act="accept"]').addEventListener('click', function () {
        if (!partnerLocationAllowed) { toast('Live location must be on to take orders. Please allow live location first.'); renderLocationGate(); return; }
        api('/api/rider/orders/' + order.id + '/accept', { method: 'POST', body: {} }).then(function () {
          toast('Order locked to you. Go to ' + (order.kind === 'gate' ? 'the Campus Main Gate' : order.shopName) + ' and collect the food.');
          refreshRequests(); refreshMine();
        }).catch(function (e) { toast(e.message); refreshRequests(); });
      });
      wrap.appendChild(card);
    });
  }

  /* ---------- Deliveries in hand and settlements ---------- */
  function refreshMine() {
    if (!store.token) return;
    api('/api/rider/mine').then(function (data) {
      renderMine(data.orders);
      renderSettlements(data.settlements);
    }).catch(function () {});
  }
  function renderMine(orders) {
    mineCache = orders;
    var wrap = $('my-list');
    if (!wrap) return;
    wrap.innerHTML = '';
    var active = orders.filter(function (o) { return ['accepted', 'picked', 'confirming', 'disputed'].indexOf(o.status) !== -1; });
    activeOrdersCache = orders.filter(function (o) { return o.status === 'accepted' || o.status === 'picked'; });
    updateSharing();
    if (!active.length) { wrap.innerHTML = '<div class="empty on-dark">No deliveries in hand right now.</div>'; return; }
    active.forEach(function (order) {
      var card = document.createElement('div');
      card.className = 'card';
      var itemsText = order.items.map(function (i) { return i.name + ' × ' + i.qty; }).join(', ');
      var head = order.kind === 'gate'
        ? '<h3>Main Gate Pickup · ' + order.number + '</h3>' +
          '<p class="small muted" style="font-weight:600">' + (order.note ? 'Arriving: ' + order.note : 'Food ordered on Zomato or Swiggy') + '</p>' +
          '<p class="small" style="font-weight:700;margin-top:4px">Collect at Campus Main Gate · Drop at ' + order.dropPoint + ' · Fare Rs ' + order.deliveryCharge + '</p>'
        : '<h3>' + order.shopName + ' · ' + order.number + '</h3>' +
          '<p class="small muted" style="font-weight:600">' + itemsText + '</p>' +
          '<p class="small" style="font-weight:700;margin-top:4px">Drop at ' + order.dropPoint + ' · Fare Rs ' + order.deliveryCharge + ' · Food bill Rs ' + order.foodTotal + '</p>';
      if (order.status === 'accepted' && order.kind === 'gate') {
        card.innerHTML = head +
          '<p class="small" style="font-weight:600;margin-top:10px">Go to the Campus Main Gate. The Zomato or Swiggy delivery person will be there with the food. If they ask for a handover code, tap Ask for code and the customer will send it in the app. Then add a photo of the food and tap Picked up.</p>';
        if (order.handoverCode) {
          var codeBox = document.createElement('div');
          codeBox.className = 'code-box mt';
          codeBox.innerHTML = '<div class="small" style="font-weight:700;letter-spacing:1px">HANDOVER CODE</div><div class="code"></div>';
          codeBox.querySelector('.code').textContent = order.handoverCode;
          card.appendChild(codeBox);
        } else if (order.codeAskedAt) {
          var waitLine = document.createElement('p');
          waitLine.className = 'small';
          waitLine.style.cssText = 'font-weight:700;margin-top:10px;color:var(--amber)';
          waitLine.textContent = 'Code asked. Waiting for the customer to send it.';
          card.appendChild(waitLine);
        } else {
          var askBtn = document.createElement('button');
          askBtn.type = 'button';
          askBtn.className = 'btn btn-ghost mt';
          askBtn.textContent = 'ASK FOR CODE';
          askBtn.addEventListener('click', function () {
            api('/api/rider/orders/' + order.id + '/ask-code', { method: 'POST', body: {} }).then(function () {
              toast('Code asked. The customer can send it now from his tracking screen.');
              refreshMine();
            }).catch(function (e) { toast(e.message); });
          });
          card.appendChild(askBtn);
        }
        var gatePickupKey = order.id + ':pickup';
        wirePhoto(card, 'ADD PICKUP PHOTO', photoStore[gatePickupKey] || '', function (url) { photoStore[gatePickupKey] = url; });
        var gatePickupBtn = document.createElement('button');
        gatePickupBtn.type = 'button';
        gatePickupBtn.className = 'btn btn-navy mt';
        gatePickupBtn.textContent = 'PICKED UP';
        gatePickupBtn.addEventListener('click', function () {
          var pickupPhoto = photoStore[gatePickupKey] || '';
          if (!pickupPhoto) { toast('Please add a photo of the picked food first.'); return; }
          api('/api/rider/orders/' + order.id + '/pickup', { method: 'POST', body: { photo: pickupPhoto } }).then(function () {
            delete photoStore[gatePickupKey];
            toast('Pickup done. Head to ' + order.dropPoint + '.');
            refreshMine();
          }).catch(function (e) { toast(e.message); });
        });
        card.appendChild(gatePickupBtn);
      } else if (order.status === 'accepted') {
        card.innerHTML = head +
          '<p class="small" style="font-weight:600;margin-top:10px">Buy the food at the shop with your own money, enter the amount you paid, and add a photo of the picked order. The customer sees the photo as proof the food is picked.</p>' +
          '<div class="charge-input-wrap mt"><span class="rs">Rs</span><input class="charge-input" type="number" inputmode="numeric" value="' + order.foodTotal + '" data-fronted></div>';
        var pickupKey = order.id + ':pickup';
        wirePhoto(card, 'ADD PICKUP PHOTO', photoStore[pickupKey] || '', function (url) { photoStore[pickupKey] = url; });
        var pickupBtn = document.createElement('button');
        pickupBtn.type = 'button';
        pickupBtn.className = 'btn btn-navy mt';
        pickupBtn.textContent = 'PICKED UP';
        pickupBtn.addEventListener('click', function () {
          var pickupPhoto = photoStore[pickupKey] || '';
          if (!pickupPhoto) { toast('Please add a photo of the picked order first.'); return; }
          var fronted = parseInt(card.querySelector('[data-fronted]').value, 10);
          api('/api/rider/orders/' + order.id + '/pickup', { method: 'POST', body: { fronted: fronted, photo: pickupPhoto } }).then(function () {
            delete photoStore[pickupKey];
            toast('Pickup done. Head to ' + order.dropPoint + '.');
            refreshMine();
          }).catch(function (e) { toast(e.message); });
        });
        card.appendChild(pickupBtn);
      } else if (order.status === 'picked') {
        card.innerHTML = head +
          '<p class="small" style="font-weight:600;margin-top:10px">Your live location is being shared. At the drop point, take a photo of the delivered order and tap Delivered.</p>' +
          '<div class="count-box mt" data-deadline="' + order.id + '">' + deadlineText(order) + '</div>';
        if (order.pickupPhoto) {
          var pp = document.createElement('img');
          pp.className = 'order-photo';
          pp.src = order.pickupPhoto;
          pp.alt = 'Pickup photo';
          card.appendChild(pp);
        }
        var deliveryKey = order.id + ':delivery';
        wirePhoto(card, 'ADD DELIVERY PHOTO', photoStore[deliveryKey] || '', function (url) { photoStore[deliveryKey] = url; });
        var deliverBtn = document.createElement('button');
        deliverBtn.type = 'button';
        deliverBtn.className = 'btn btn-green mt';
        deliverBtn.textContent = 'DELIVERED';
        deliverBtn.addEventListener('click', function () {
          var deliveryPhoto = photoStore[deliveryKey] || '';
          if (!deliveryPhoto) { toast('Please add a photo at the drop point first.'); return; }
          api('/api/rider/orders/' + order.id + '/deliver', { method: 'POST', body: { photo: deliveryPhoto } }).then(function (data) {
            delete photoStore[deliveryKey];
            toast('Delivered. Rs ' + data.settlement.total + ' releases in about 2 minutes if the customer does not raise an issue.');
            refreshMine();
          }).catch(function (e) { toast(e.message); });
        });
        card.appendChild(deliverBtn);
      } else if (order.status === 'confirming') {
        card.innerHTML = head +
          '<p class="small" style="font-weight:700;margin-top:10px;color:var(--amber)">Delivered. Money releases in about 2 minutes if the customer does not raise an issue.</p>';
        if (order.deliveryPhoto) {
          var dp = document.createElement('img');
          dp.className = 'order-photo';
          dp.src = order.deliveryPhoto;
          dp.alt = 'Delivery photo';
          card.appendChild(dp);
        }
      } else if (order.status === 'disputed') {
        card.innerHTML = head +
          '<p class="small" style="font-weight:700;margin-top:10px;color:var(--red)">The customer says the food was not received. Your money for this order is on hold while the Check Centre decides.</p>';
      }
      wrap.appendChild(card);
    });
  }
  function renderSettlements(settlements) {
    var wrap = $('settlement-list');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!settlements.length) { wrap.innerHTML = '<div class="empty on-dark">Nothing yet. Money you are owed will appear here after each delivery.</div>'; return; }
    settlements.forEach(function (s) {
      var card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = '<div class="bill-row"><span></span><span class="pill-tag"></span></div>' +
        '<div class="bill-row"><span>Food amount you paid</span><span>Rs ' + s.fronted + '</span></div>' +
        '<div class="bill-row"><span>Delivery charge</span><span>Rs ' + s.deliveryCharge + '</span></div>' +
        (s.deduction ? '<div class="bill-row"><span>Late deduction</span><span>Rs -' + s.deduction + '</span></div>' : '') +
        '<div class="bill-row total"><span>Total owed to you</span><span>Rs ' + s.total + '</span></div>';
      card.querySelector('.bill-row span').textContent = 'Order ' + s.orderNumber;
      var tag = card.querySelector('.pill-tag');
      if (s.status === 'settled') { tag.textContent = 'SETTLED'; tag.classList.add('green'); }
      else if (s.status === 'payable') { tag.textContent = 'PAYABLE'; tag.classList.add('amber'); }
      else if (s.status === 'confirming') { tag.textContent = 'RELEASING SOON'; tag.classList.add('amber'); }
      else if (s.status === 'disputed') { tag.textContent = 'ON HOLD'; tag.classList.add('red'); }
      else if (s.status === 'refunded') { tag.textContent = 'REFUNDED TO CUSTOMER'; tag.classList.add('red'); }
      wrap.appendChild(card);
    });
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  }
})();
