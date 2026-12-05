/* JustEat rider app. Fresh build. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var token = localStorage.getItem('je_rider_token') || '';
  var account = null;
  try { account = JSON.parse(localStorage.getItem('je_rider_account') || 'null'); } catch (e) { account = null; }
  var requestsCache = [];
  var mineCache = [];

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

  /* ---------- Login ---------- */
  $('toggle-customer').addEventListener('click', function () { window.location.href = '/'; });
  $('login-send').addEventListener('click', function () {
    $('login-error').textContent = '';
    api('/api/send-code', { method: 'POST', body: { name: $('login-name').value.trim(), mobile: $('login-mobile').value.trim(), role: 'rider' } }).then(function (data) {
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
      token = data.token; account = data.account;
      localStorage.setItem('je_rider_token', token);
      localStorage.setItem('je_rider_account', JSON.stringify(account));
      enter();
    }).catch(function (e) { $('login-error').textContent = e.message; });
  });
  $('rider-logout').addEventListener('click', function () {
    api('/api/logout', { method: 'POST', body: {} }).catch(function () {});
    token = ''; account = null;
    localStorage.removeItem('je_rider_token');
    localStorage.removeItem('je_rider_account');
    $('rider-main').classList.add('hidden');
    $('rider-login').classList.remove('hidden');
  });

  function enter() {
    $('rider-login').classList.add('hidden');
    $('rider-main').classList.remove('hidden');
    $('rider-name').textContent = account ? account.name : 'Rider';
    if (account) { riderMode = account.riderMode !== false; renderRiderMode(); }
    refreshMe();
    refreshRequests();
    refreshMine();
    refreshNotifs();
    requestLocation();
    setInterval(refreshRequests, 4000);
    setInterval(refreshMine, 6000);
    setInterval(refreshNotifs, 4000);
    setInterval(tickCountdowns, 500);
  }

  /* ---------- Rider mode: the online and offline switch ----------
     Sam's toggle at the top of the rider screen. On is bright green
     text with the green knob on the right; off is bright red text
     with the white knob on the left, both on the light grey pill.
     The state is stored on the rider account on the server, so it
     persists across sessions, and it defaults to on. While off, the
     server shows him no new requests, refuses accepts from him and
     sends him no notifications. */
  var riderMode = true;
  function renderRiderMode() {
    var b = $('rider-mode');
    if (!b) return;
    b.classList.toggle('on', riderMode);
    b.classList.toggle('off', !riderMode);
    b.setAttribute('aria-pressed', riderMode ? 'true' : 'false');
  }
  $('rider-mode').addEventListener('click', function () {
    var next = !riderMode;
    api('/api/rider/mode', { method: 'POST', body: { on: next } }).then(function (data) {
      riderMode = data.riderMode;
      renderRiderMode();
      toast(riderMode ? 'Rider mode is on. New requests will reach you.' : 'Rider mode is off. New requests will not reach you.');
      refreshRequests();
      refreshNotifs();
    }).catch(function (e) { toast(e.message); });
  });

  /* ---------- Notifications: the broadcast view ---------- */
  function notifTime(ts) {
    var d = new Date(ts);
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  }
  function renderRiderNotifs(list) {
    var wrap = $('rider-notif-list');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!list || !list.length) {
      wrap.innerHTML = '<div class="empty">No notifications yet. New food requests and main gate pickups will appear here while your rider mode is on.</div>';
      return;
    }
    list.forEach(function (n) {
      var row = document.createElement('div');
      row.className = 'notif-row';
      var p = document.createElement('p');
      p.className = 'small';
      p.style.cssText = 'font-weight:700;line-height:1.5';
      p.textContent = n.text;
      var t = document.createElement('p');
      t.className = 'small muted';
      t.style.cssText = 'font-weight:600;margin-top:2px';
      t.textContent = notifTime(n.createdAt);
      row.appendChild(p);
      row.appendChild(t);
      wrap.appendChild(row);
    });
  }
  function refreshNotifs() {
    if (!token) return;
    api('/api/notifications').then(function (data) {
      var b = $('rider-notif-badge');
      if (b) {
        b.textContent = data.unread;
        b.classList.toggle('hidden', !data.unread);
      }
      if (!$('rider-notif-panel').classList.contains('hidden')) renderRiderNotifs(data.notifications);
    }).catch(function () {});
  }
  $('rider-notif-bell').addEventListener('click', function () {
    var panel = $('rider-notif-panel');
    var opening = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !opening);
    if (opening) {
      api('/api/notifications').then(function (data) {
        renderRiderNotifs(data.notifications);
        return api('/api/notifications/seen', { method: 'POST', body: {} });
      }).then(function () {
        var b = $('rider-notif-badge');
        b.textContent = '0';
        b.classList.add('hidden');
      }).catch(function () {});
    }
  });

  /* ---------- Verification: documents plus selfie video ---------- */
  var recordedDuration = 0;
  function renderVerification(v) {
    var box = $('verify-status');
    if (!v) return;
    box.className = 'verify-status mt ' + v.status;
    if (v.status === 'none') box.textContent = 'Not submitted yet';
    if (v.status === 'pending') box.textContent = 'Sent. Waiting for a person on the team to check your documents and video.';
    if (v.status === 'approved') box.textContent = 'Approved. You can pick up orders now.';
    if (v.status === 'rejected') box.textContent = 'Not approved. Please check your documents and send them again.';
    var docs = $('verify-docs');
    if (v.documents) {
      docs.classList.remove('hidden');
      docs.className = 'small';
      docs.style.cssText = 'font-weight:600;margin-top:10px;line-height:1.6';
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
    $('verify-form').classList.toggle('hidden', v.status === 'approved');
  }
  function refreshMe() {
    api('/api/rider/me').then(function (data) {
      account = data.rider;
      localStorage.setItem('je_rider_account', JSON.stringify(account));
      locationAllowed = !!account.locationAllowed;
      riderMode = account.riderMode !== false;
      renderRiderMode();
      renderVerification(account.verification);
      renderLocationGate();
    }).catch(function () {});
  }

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
    var duration = recordedDuration || (account && account.verification && account.verification.clip ? account.verification.clip.duration : 0);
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
      if (account) account.verification = data.verification;
      renderVerification(data.verification);
      toast('Documents and video sent for checking.');
    }).catch(function (e) { $('verify-error').textContent = e.message; });
  });

  /* ---------- Live location (mandatory to take orders) ---------- */
  var locationAllowed = false;
  var lastPos = null;
  var activeOrdersCache = [];
  var shareTimer = null;
  function renderLocationGate() {
    var box = $('location-status');
    if (locationAllowed) {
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
      locationAllowed = !!data.locationAllowed;
      renderLocationGate();
      updateSharing();
    }).catch(function () {});
  }
  function requestLocation() {
    if (!navigator.geolocation) { postPermission(false); return; }
    navigator.geolocation.getCurrentPosition(
      function () { postPermission(true); },
      function () { postPermission(false); },
      { timeout: 8000 }
    );
  }
  $('location-allow').addEventListener('click', requestLocation);

  function shareOnce() {
    if (!navigator.geolocation || !locationAllowed) return;
    navigator.geolocation.getCurrentPosition(function (pos) {
      lastPos = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      activeOrdersCache.forEach(function (o) {
        api('/api/rider/orders/' + o.id + '/location', { method: 'POST', body: { lat: pos.coords.latitude, lng: pos.coords.longitude } }).catch(function () {});
      });
    }, function () {}, { timeout: 8000 });
  }
  function updateSharing() {
    var has = activeOrdersCache.length > 0;
    if (has && locationAllowed && !shareTimer) {
      shareOnce();
      shareTimer = setInterval(shareOnce, 8000);
    } else if ((!has || !locationAllowed) && shareTimer) {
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
  /* Chosen photos survive the periodic re-render of the delivery list. */
  var photoStore = {};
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

  /* ---------- Requests ---------- */
  function refreshRequests() {
    if (!token) return;
    api('/api/rider/requests').then(function (data) {
      requestsCache = data.requests;
      renderRequests();
    }).catch(function () {});
  }
  function countdownText(order) {
    var elapsed = Math.floor((Date.now() - order.roundStartedAt) / 1000);
    var left = Math.max(0, order.windowSeconds - elapsed);
    var mm = Math.floor(left / 60), ss = left % 60;
    return 'Respond within ' + mm + ':' + (ss < 10 ? '0' : '') + ss;
  }
  function tickCountdowns() {
    document.querySelectorAll('[data-countdown]').forEach(function (el) {
      var order = requestsCache.find(function (o) { return o.id === el.getAttribute('data-countdown'); });
      if (order) el.textContent = countdownText(order);
    });
    document.querySelectorAll('[data-deadline]').forEach(function (el) {
      var order = mineCache.find(function (o) { return o.id === el.getAttribute('data-deadline'); });
      if (order) el.textContent = deadlineText(order);
    });
  }
  /* The rider side of the drop deadline: countdown, then the late
     deduction growing, and the distance left to the 500 metre circle. */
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
  function renderRequests() {
    var wrap = $('request-list');
    wrap.innerHTML = '';
    if (!requestsCache.length) { wrap.innerHTML = '<div class="empty">No open requests right now. New orders will appear here.</div>'; return; }
    requestsCache.forEach(function (order) {
      /* A request with a rider already waiting for the customer
         shows as just that: no accept and no counter until the
         customer decides. */
      if (order.pendingCandidate) {
        var noteCard = document.createElement('div');
        noteCard.className = 'card';
        noteCard.innerHTML = '<h3></h3><p class="small" style="font-weight:600"></p>';
        noteCard.querySelector('h3').textContent = (order.kind === 'gate' ? 'Main Gate Pickup' : order.shopName) + ' · ' + order.number;
        noteCard.querySelector('p').textContent = order.pendingCandidate.riderName + ' is waiting for the customer to confirm. Drop at ' + order.dropPoint + ' · Fare Rs ' + order.pendingCandidate.charge;
        wrap.appendChild(noteCard);
        return;
      }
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
          var body = { extra: extra };
          if (lastPos) { body.lat = lastPos.lat; body.lng = lastPos.lng; }
          api('/api/rider/orders/' + order.id + '/counter', { method: 'POST', body: body }).then(function () {
            chip.classList.add('sent');
            chip.textContent = 'OFFERED RS ' + (order.deliveryCharge + extra);
            toast('Offer sent. You are now waiting for the customer to confirm you.');
            refreshRequests(); refreshMine();
          }).catch(function (e) { toast(e.message); });
        });
      });
      card.querySelector('[data-act="pass"]').addEventListener('click', function () {
        api('/api/rider/orders/' + order.id + '/pass', { method: 'POST', body: {} }).then(function () { refreshRequests(); }).catch(function (e) { toast(e.message); });
      });
      card.querySelector('[data-act="accept"]').addEventListener('click', function () {
        if (!locationAllowed) { toast('Live location must be on to take orders. Please allow live location first.'); renderLocationGate(); window.scrollTo(0, 0); return; }
        var body = {};
        if (lastPos) { body.lat = lastPos.lat; body.lng = lastPos.lng; }
        api('/api/rider/orders/' + order.id + '/accept', { method: 'POST', body: body }).then(function () {
          toast('Sent to the customer. You are locked in once he agrees.');
          refreshRequests(); refreshMine();
        }).catch(function (e) { toast(e.message); refreshRequests(); });
      });
      wrap.appendChild(card);
    });
  }

  /* ---------- My deliveries and settlements ---------- */
  function refreshMine() {
    if (!token) return;
    api('/api/rider/mine').then(function (data) {
      renderMine(data.orders);
      renderSettlements(data.settlements);
    }).catch(function () {});
  }
  function renderMine(orders) {
    mineCache = orders;
    var wrap = $('my-list');
    wrap.innerHTML = '';
    var active = orders.filter(function (o) { return ['accepted', 'picked', 'confirming', 'disputed'].indexOf(o.status) !== -1 || (o.status === 'broadcast' && (o.pendingCandidate || o.youWereDeclined)); });
    activeOrdersCache = orders.filter(function (o) { return o.status === 'accepted' || o.status === 'picked'; });
    updateSharing();
    if (!active.length) { wrap.innerHTML = '<div class="empty">No deliveries in hand right now.</div>'; return; }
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
      if (order.status === 'broadcast' && order.youWereDeclined) {
        card.innerHTML = head +
          '<div class="wait-banner">The customer did not confirm you for this order. It is open to other riders now.</div>';
      } else if (order.status === 'broadcast' && order.pendingCandidate) {
        card.innerHTML = head +
          '<div class="wait-banner">Waiting for ' + order.customerName + ' to confirm you. You are locked in only once he agrees.</div>';
        var withdrawBtn = document.createElement('button');
        withdrawBtn.type = 'button';
        withdrawBtn.className = 'btn btn-ghost mt';
        withdrawBtn.textContent = 'WITHDRAW';
        withdrawBtn.addEventListener('click', function () {
          api('/api/rider/orders/' + order.id + '/withdraw', { method: 'POST', body: {} }).then(function () {
            toast('You stepped back from this order.');
            refreshMine(); refreshRequests();
          }).catch(function (e) { toast(e.message); });
        });
        card.appendChild(withdrawBtn);
      } else if (order.status === 'accepted' && order.kind === 'gate') {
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
    wrap.innerHTML = '';
    if (!settlements.length) { wrap.innerHTML = '<div class="empty">Nothing yet. Money you are owed will appear here after each delivery.</div>'; return; }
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
      if (s.status === 'confirming') {
        var note = document.createElement('p');
        note.className = 'small';
        note.style.cssText = 'font-weight:600;margin-top:6px';
        note.textContent = 'Money releases in about 2 minutes if the customer does not raise an issue.';
        card.appendChild(note);
      }
      if (s.status === 'disputed') {
        var dnote = document.createElement('p');
        dnote.className = 'small';
        dnote.style.cssText = 'font-weight:600;margin-top:6px';
        dnote.textContent = 'The customer raised an issue on this delivery. The Check Centre is deciding.';
        card.appendChild(dnote);
      }
      wrap.appendChild(card);
    });
  }

  if (token && account) enter();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});
})();
