/* Foodent Check Centre. Fresh build. Rider checks, orders and money only. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var token = localStorage.getItem('je_admin_token') || '';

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
    if (token) headers['Authorization'] = 'Bearer ' + token;
    return fetch(path, { method: options.method || 'GET', headers: headers, body: options.body ? JSON.stringify(options.body) : undefined })
      .then(function (r) { return r.json().then(function (data) { if (!r.ok) throw new Error(data.error || 'Something went wrong'); return data; }); });
  }

  $('admin-go').addEventListener('click', function () {
    $('admin-error').textContent = '';
    api('/api/admin/login', { method: 'POST', body: { pin: $('admin-pin').value.trim() } }).then(function (data) {
      token = data.token;
      localStorage.setItem('je_admin_token', token);
      enter();
    }).catch(function (e) { $('admin-error').textContent = e.message; });
  });
  $('admin-logout').addEventListener('click', function () {
    api('/api/logout', { method: 'POST', body: {} }).catch(function () {});
    token = '';
    localStorage.removeItem('je_admin_token');
    $('admin-main').classList.add('hidden');
    $('admin-login').classList.remove('hidden');
  });

  document.querySelectorAll('.tabs button').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('.tabs button').forEach(function (x) { x.classList.toggle('active', x === b); });
      ['checks', 'orders', 'money', 'settings'].forEach(function (t) { $('tab-' + t).classList.toggle('hidden', t !== b.getAttribute('data-tab')); });
    });
  });

  var settingsLoaded = false;
  function renderSettings(settings) {
    if (!settings || settingsLoaded) return;
    settingsLoaded = true;
    $('set-gate-open').value = settings.gateOpen;
    $('set-gate-close').value = settings.gateClose;
    $('set-drop-limit').value = settings.dropLimitMinutes;
  }

  $('settings-save').addEventListener('click', function () {
    $('settings-error').textContent = '';
    api('/api/admin/settings', {
      method: 'POST',
      body: {
        gateOpen: $('set-gate-open').value,
        gateClose: $('set-gate-close').value,
        dropLimitMinutes: parseInt($('set-drop-limit').value, 10),
      },
    }).then(function () {
      toast('Settings saved.');
      refresh();
    }).catch(function (e) { $('settings-error').textContent = e.message; });
  });

  function enter() {
    $('admin-login').classList.add('hidden');
    $('admin-main').classList.remove('hidden');
    refresh();
    setInterval(refresh, 8000);
  }

  function statusTag(status) {
    var map = { broadcast: ['LOOKING FOR RIDER', 'blue'], accepted: ['RIDER ACCEPTED', 'amber'], picked: ['ON THE WAY', 'amber'], confirming: ['DELIVERED, CONFIRMING', 'amber'], delivered: ['DELIVERED', 'green'], disputed: ['DISPUTE RAISED', 'red'], refunded: ['REFUNDED', 'red'], cancelled: ['CANCELLED', 'red'] };
    var m = map[status] || [status.toUpperCase(), ''];
    return '<span class="pill-tag ' + m[1] + '">' + m[0] + '</span>';
  }

  function docsLine(r) {
    var v = r.verification || {};
    if (!v.documents) return '';
    return 'Student ID: ' + v.documents.studentId + ' · Aadhaar: ' + v.documents.aadhaar + ' · PAN: ' + v.documents.pan +
      (v.clip ? ' · Selfie video: ' + v.clip.duration + ' seconds' : '');
  }

  function refresh() {
    if (!token) return;
    api('/api/admin/overview').then(function (data) {
      $('stat-held').textContent = 'Rs ' + data.totals.held;
      $('stat-payable').textContent = 'Rs ' + data.totals.payable;
      $('stat-settled').textContent = 'Rs ' + data.totals.settled;
      renderChecks(data.riders);
      renderOrders(data.orders);
      renderMoney(data.settlements);
      renderSettings(data.settings);
    }).catch(function () {});
  }

  function renderChecks(riders) {
    var wrap = $('tab-checks');
    wrap.innerHTML = '';
    var pending = riders.filter(function (r) { return r.verification.status === 'pending'; });
    var others = riders.filter(function (r) { return r.verification.status !== 'pending'; });
    if (pending.length) {
      var h = document.createElement('h3');
      h.style.cssText = 'font-size:16px;margin-bottom:10px';
      h.textContent = 'Waiting for your check';
      wrap.appendChild(h);
    }
    pending.forEach(function (r) {
      var card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = '<h3></h3><p class="small muted" style="font-weight:600"></p>' +
        '<p class="small" style="font-weight:700;margin-top:6px" data-docs></p>' +
        '<p class="small" style="font-weight:600;margin-top:6px">Selfie video recorded by the rider. Approve only after you have confirmed the documents belong to this student.</p>' +
        '<div class="action-row mt"><button type="button" class="btn btn-red" data-dec="rejected">REJECT</button><button type="button" class="btn btn-green" data-dec="approved">APPROVE</button></div>';
      card.querySelector('h3').textContent = r.name;
      card.querySelector('p').textContent = 'Mobile ' + r.mobile;
      card.querySelector('[data-docs]').textContent = docsLine(r);
      card.querySelectorAll('[data-dec]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          api('/api/admin/verify', { method: 'POST', body: { riderId: r.id, decision: btn.getAttribute('data-dec') } }).then(function () {
            toast(btn.getAttribute('data-dec') === 'approved' ? r.name + ' approved for pickups.' : r.name + ' rejected. The rider can correct the documents and send them again.');
            refresh();
          }).catch(function (e) { toast(e.message); });
        });
      });
      wrap.appendChild(card);
    });
    if (!riders.length) { wrap.innerHTML = '<div class="empty">No riders have signed up yet.</div>'; return; }
    var h2 = document.createElement('h3');
    h2.style.cssText = 'font-size:16px;margin:14px 0 10px';
    h2.textContent = 'All riders';
    wrap.appendChild(h2);
    others.concat(pending).forEach(function (r) {
      var card = document.createElement('div');
      card.className = 'card';
      var tag = { none: ['NOTHING SENT YET', ''], pending: ['WAITING FOR CHECK', 'amber'], approved: ['APPROVED', 'green'], rejected: ['REJECTED', 'red'] }[r.verification.status];
      card.innerHTML = '<div class="bill-row"><span style="font-weight:800"></span><span class="pill-tag ' + tag[1] + '">' + tag[0] + '</span></div><p class="small muted" style="font-weight:600"></p><p class="small" style="font-weight:600;margin-top:4px" data-docs></p>';
      card.querySelector('.bill-row span').textContent = r.name;
      card.querySelector('p').textContent = 'Mobile ' + r.mobile;
      card.querySelector('[data-docs]').textContent = docsLine(r);
      wrap.appendChild(card);
    });
  }

  function renderOrders(orders) {
    var wrap = $('tab-orders');
    wrap.innerHTML = '';
    if (!orders.length) { wrap.innerHTML = '<div class="empty">No orders yet.</div>'; return; }
    orders.forEach(function (o) {
      var card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = '<div class="bill-row"><span style="font-weight:800"></span>' + statusTag(o.status) + '</div>' +
        '<p class="small muted" style="font-weight:600"></p>' +
        '<div class="bill-row"><span>Food</span><span>Rs ' + o.foodTotal + '</span></div>' +
        '<div class="bill-row"><span>Delivery charge</span><span>Rs ' + o.deliveryCharge + '</span></div>' +
        '<div class="bill-row total"><span>Customer paid</span><span>Rs ' + o.paidAmount + '</span></div>' +
        (o.riderName ? '<p class="small" style="font-weight:700;margin-top:6px">Rider: ' + o.riderName + (o.fronted ? ' · Fronted Rs ' + o.fronted : '') + '</p>' : '');
      card.querySelector('.bill-row span').textContent = o.number + ' · ' + o.shopName;
      card.querySelector('p').textContent = o.customerName + ' · Drop at ' + o.dropPoint +
        (o.kind === 'gate' ? (o.note ? ' · Arriving: ' + o.note : ' · Food from Zomato or Swiggy') : ' · ' + o.items.map(function (i) { return i.name + ' × ' + i.qty; }).join(', '));
      if (o.kind === 'gate') {
        var sizeLine = document.createElement('p');
        sizeLine.className = 'small';
        sizeLine.style.cssText = 'font-weight:700;margin-top:6px';
        sizeLine.textContent = (o.itemType === 'parcel' ? 'Parcel' : 'Food') +
          ' · Declared size: ' + (o.declaredSize || 'small') +
          (o.actualSize ? ' · Actual size at the gate: ' + o.actualSize : ' · Actual size not recorded yet') +
          (o.fragile ? ' · Fragile' : '');
        card.appendChild(sizeLine);
        (o.gateDeclines || []).forEach(function (d) {
          var dl = document.createElement('p');
          dl.className = 'small';
          dl.style.cssText = 'font-weight:700;margin-top:4px;color:var(--amber)';
          dl.textContent = 'Declined at the gate by ' + d.riderName + ': ' + d.label + '. Actual size recorded: ' + d.actualSize + '. The request went back to broadcast.';
          card.appendChild(dl);
        });
        if (o.askMore) {
          var am = document.createElement('p');
          am.className = 'small';
          am.style.cssText = 'font-weight:700;margin-top:4px;color:var(--amber)';
          am.textContent = o.askMore.status === 'pending'
            ? 'Ask more is waiting on the customer: extra Rs ' + o.askMore.extra + ' for actual size ' + o.askMore.actualSize + '.'
            : o.askMore.status === 'paid'
              ? 'Ask more paid by the customer: extra Rs ' + o.askMore.extra + '. Final charge Rs ' + o.deliveryCharge + '.'
              : 'Ask more refused by the customer. Order closed, Rs ' + (o.effortFee || 5) + ' effort fee to the rider, Rs ' + (o.refundAmount || 0) + ' refunded.';
          card.appendChild(am);
        }
      }
      if (o.status === 'disputed') {
        var dn = document.createElement('p');
        dn.className = 'small';
        dn.style.cssText = 'font-weight:700;margin-top:6px;color:var(--red)';
        dn.textContent = 'Customer says the food was not received. The rider money for this order is on hold. Decide it in the Money tab.';
        card.appendChild(dn);
      }
      if (o.riderLocation && (o.status === 'picked' || o.status === 'confirming')) {
        mountOrderMap(card, o);
      }
      wrap.appendChild(card);
    });
    pruneOrderMaps(orders);
  }

  /* The styled CSS strip, kept as the fallback whenever the real map
     cannot load. */
  function cssStrip(o) {
    var t = typeof o.riderLocation.progress === 'number' ? o.riderLocation.progress : 0;
    var strip = document.createElement('div');
    strip.className = 'map-graphic';
    strip.style.cssText = 'height:104px;border-radius:12px;margin-top:10px';
    strip.innerHTML =
      '<div class="map-pin" style="left:14%;top:64%"><div class="dot"></div><div class="pin-name">Shop</div></div>' +
      '<div class="map-pin me" style="left:86%;top:64%"><div class="dot"></div><div class="pin-name">Drop</div></div>' +
      '<div class="map-pin rider-pin" style="left:' + (14 + 72 * t) + '%;top:64%"><div class="dot"></div><div class="pin-name">Rider</div></div>' +
      '<div class="map-label" style="left:10px;bottom:8px">RIDER LIVE · ABOUT ' + (o.riderLocation.remainingKm != null ? o.riderLocation.remainingKm : '') + ' KM FROM DROP</div>';
    return strip;
  }

  /* Real dark map strips for live orders. The Orders tab re-renders on
     a timer, so each order's map element is kept in a registry and
     moved into the fresh card instead of being rebuilt every time. */
  var orderMaps = {};
  function mountOrderMap(card, o) {
    var reg = orderMaps[o.id];
    if (reg) {
      card.appendChild(reg.el);
      reg.handle.map.invalidateSize();
      drawOrderMap(o, reg);
      return;
    }
    if (!window.JEMaps || typeof o.shopLat !== 'number' || !o.riderLocation || typeof o.riderLocation.lat !== 'number') {
      card.appendChild(cssStrip(o));
      return;
    }
    var el = document.createElement('div');
    el.className = 'gmap admin';
    card.appendChild(el);
    var entry = { el: el, handle: null, shopMarker: null, dropMarker: null, riderMarker: null, line: null };
    var handle = window.JEMaps.create(el, {
      center: [(o.shopLat + o.dropLat) / 2, (o.shopLng + o.dropLng) / 2],
      zoom: 14,
      onReady: function () { handle.map.invalidateSize(); },
      onFail: function (h) {
        if (orderMaps[o.id] === entry) delete orderMaps[o.id];
        if (h) h.destroy();
        if (el.isConnected) el.replaceWith(cssStrip(o));
      },
    });
    if (!handle) {
      el.replaceWith(cssStrip(o));
      return;
    }
    entry.handle = handle;
    orderMaps[o.id] = entry;
    drawOrderMap(o, entry);
  }
  function drawOrderMap(o, reg) {
    if (!reg.handle) return;
    var map = reg.handle.map;
    var shop = [o.shopLat, o.shopLng];
    var drop = [o.dropLat, o.dropLng];
    if (!reg.shopMarker) {
      reg.shopMarker = window.L.marker(shop, { icon: window.JEMaps.pinIcon('blue', 'Shop') }).addTo(map);
      reg.dropMarker = window.L.marker(drop, { icon: window.JEMaps.pinIcon('green', 'Drop') }).addTo(map);
      reg.line = window.L.polyline([shop, drop], { color: '#7db4ff', weight: 3, opacity: 0.9 }).addTo(map);
      map.fitBounds(window.L.latLngBounds([shop, drop]).pad(0.3));
    }
    if (o.riderLocation && typeof o.riderLocation.lat === 'number') {
      var pos = [o.riderLocation.lat, o.riderLocation.lng];
      if (reg.riderMarker) { reg.riderMarker.setLatLng(pos); }
      else { reg.riderMarker = window.L.marker(pos, { icon: window.JEMaps.pinIcon('amber', 'Rider') }).addTo(map); }
    }
  }
  function pruneOrderMaps(orders) {
    var live = {};
    orders.forEach(function (o) {
      if (o.riderLocation && (o.status === 'picked' || o.status === 'confirming')) live[o.id] = true;
    });
    Object.keys(orderMaps).forEach(function (id) {
      if (!live[id]) {
        if (orderMaps[id].handle) orderMaps[id].handle.destroy();
        delete orderMaps[id];
      }
    });
  }

  function renderMoney(settlements) {
    var wrap = $('tab-money');
    wrap.innerHTML = '';
    if (!settlements.length) { wrap.innerHTML = '<div class="empty">No settlements yet. Money owed to riders appears here after deliveries.</div>'; return; }
    settlements.forEach(function (s) {
      var card = document.createElement('div');
      card.className = 'card';
      var tagMap = {
        confirming: ['RELEASING SOON', 'amber'],
        payable: ['PAYABLE', 'amber'],
        settled: ['SETTLED', 'green'],
        disputed: ['DISPUTED', 'red'],
        refunded: ['REFUNDED TO CUSTOMER', 'red'],
      };
      var tg = tagMap[s.status] || [String(s.status).toUpperCase(), ''];
      card.innerHTML = '<div class="bill-row"><span style="font-weight:800"></span><span class="pill-tag ' + tg[1] + '">' + tg[0] + '</span></div>' +
        '<div class="bill-row"><span>Food amount fronted</span><span>Rs ' + s.fronted + '</span></div>' +
        '<div class="bill-row"><span>Delivery charge</span><span>Rs ' + s.deliveryCharge + '</span></div>' +
        '<div class="bill-row total"><span>Total</span><span>Rs ' + s.total + '</span></div>';
      card.querySelector('.bill-row span').textContent = s.riderName + ' · ' + s.orderNumber;
      if (s.status === 'confirming') {
        var cn = document.createElement('p');
        cn.className = 'small';
        cn.style.cssText = 'font-weight:600;margin-top:6px';
        cn.textContent = 'Delivered just now. This becomes payable when the short safety window ends, unless the customer raises an issue.';
        card.appendChild(cn);
      }
      if (s.status === 'disputed') {
        var dn = document.createElement('p');
        dn.className = 'small';
        dn.style.cssText = 'font-weight:700;margin-top:6px;color:var(--red)';
        dn.textContent = 'The customer says the food was not received. This money is on hold until you decide.';
        card.appendChild(dn);
        var row = document.createElement('div');
        row.className = 'action-row mt';
        var payBtn = document.createElement('button');
        payBtn.type = 'button'; payBtn.className = 'btn btn-green'; payBtn.textContent = 'PAY THE RIDER';
        payBtn.addEventListener('click', function () {
          api('/api/admin/dispute', { method: 'POST', body: { settlementId: s.id, action: 'pay-rider' } }).then(function () { toast('Dispute closed. Rs ' + s.total + ' is payable to ' + s.riderName + '.'); refresh(); }).catch(function (e) { toast(e.message); });
        });
        var refBtn = document.createElement('button');
        refBtn.type = 'button'; refBtn.className = 'btn btn-red'; refBtn.textContent = 'REFUND THE CUSTOMER';
        refBtn.addEventListener('click', function () {
          api('/api/admin/dispute', { method: 'POST', body: { settlementId: s.id, action: 'refund-customer' } }).then(function () { toast('Dispute closed. The customer has been refunded for ' + s.orderNumber + '.'); refresh(); }).catch(function (e) { toast(e.message); });
        });
        row.appendChild(payBtn);
        row.appendChild(refBtn);
        card.appendChild(row);
      }
      if (s.disputeResolution) {
        var rn = document.createElement('p');
        rn.className = 'small muted';
        rn.style.cssText = 'font-weight:600;margin-top:6px';
        rn.textContent = s.disputeResolution.action === 'pay-rider' ? 'Dispute decided by the Check Centre: rider paid.' : 'Dispute decided by the Check Centre: customer refunded.';
        card.appendChild(rn);
      }
      if (s.status === 'payable') {
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'btn btn-green mt'; b.textContent = 'MARK SETTLED';
        b.addEventListener('click', function () {
          api('/api/admin/settle', { method: 'POST', body: { settlementId: s.id } }).then(function () { toast('Settled Rs ' + s.total + ' to ' + s.riderName + '.'); refresh(); }).catch(function (e) { toast(e.message); });
        });
        card.appendChild(b);
      }
      wrap.appendChild(card);
    });
  }

  if (token) enter();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});
})();
