/* Foodent shared map helper.
   Leaflet (self hosted) with the free Esri World Dark Gray Canvas
   basemap: dark, less detailed, subdued roads and almost no labels,
   with its matching sparse reference layer on top for road and place
   names. No API key and no billing are involved. (The CARTO dark
   basemap specified earlier now serves an "API KEY REQUIRED"
   watermark tile to anonymous requests, so it cannot be used without
   a key; Esri's dark canvas is the free keyless equivalent.)
   If Leaflet is missing or the tiles cannot load, create() reports the
   failure and the caller keeps the styled CSS map graphic instead, so
   no screen is ever broken by the map. */
(function () {
  'use strict';

  var TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';
  var REF_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}';
  var ATTRIBUTION = 'Esri, HERE, Garmin, &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, and the GIS user community';

  function hasLeaflet() { return typeof window.L !== 'undefined'; }

  /* Pins in the app's own style, drawn as divIcons so no marker image
     files are needed. Colours: blue for points and shops, green for the
     drop point, amber for the rider, sky for the user's own position. */
  function pinIcon(color, label, selected) {
    /* Build the pin in a scratch element and set the label as text, so
       a shop name can never break the markup. */
    var tmp = document.createElement('div');
    var pin = document.createElement('div');
    pin.className = 'je-pin ' + color + (selected ? ' selected' : '');
    var dot = document.createElement('div');
    dot.className = 'je-pin-dot';
    pin.appendChild(dot);
    if (label) {
      var name = document.createElement('div');
      name.className = 'je-pin-name';
      name.textContent = label;
      pin.appendChild(name);
    }
    tmp.appendChild(pin);
    return window.L.divIcon({
      className: 'je-pin-wrap',
      html: tmp.innerHTML,
      iconSize: [90, 44],
      iconAnchor: [45, 24],
    });
  }

  /* create(el, { center, zoom, onReady, onFail })
     Builds the map and watches the first tiles. onReady fires once at
     least one real tile has loaded. onFail fires if Leaflet is absent
     (returns null instead) or no tile loads within the wait, and the
     caller should then destroy the handle and show the fallback. */
  function create(el, opts) {
    opts = opts || {};
    if (!hasLeaflet()) return null;
    var map = window.L.map(el, {
      zoomControl: true,
      attributionControl: true,
      scrollWheelZoom: true,
    });
    if (map.attributionControl) map.attributionControl.setPrefix(false);
    map.setView(opts.center || [0, 0], opts.zoom || 15);

    var settled = false;
    var handle = {
      map: map,
      destroy: function () {
        clearTimeout(timer);
        try { map.remove(); } catch (e) { /* already gone */ }
      },
    };
    var layer = window.L.tileLayer(TILE_URL, {
      maxZoom: 16,
      attribution: ATTRIBUTION,
    });
    layer.on('tileload', function () {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (opts.onReady) opts.onReady(handle);
    });
    layer.addTo(map);
    /* Sparse labels only (roads and places), nothing else. If this
       layer fails the dark base still carries the map. */
    window.L.tileLayer(REF_URL, { maxZoom: 16 }).addTo(map);
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      if (opts.onFail) opts.onFail(handle);
    }, opts.timeoutMs || 5000);
    return handle;
  }

  window.JEMaps = { create: create, pinIcon: pinIcon, hasLeaflet: hasLeaflet };
})();
