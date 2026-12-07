import type { LatLng } from "@/lib/h3";
import type { MapZoneLayer, ZoneCircle, ZoneShapeKind } from "@/lib/zoneGeometry";

export type MapFocusShape = {
  kind: ZoneShapeKind;
  index: number;
};

export type DashboardMapState = {
  center: LatLng;
  zoom?: number;
  /** "polygon" — tap to add ring vertices. "circle" — tap once center, again radius. "h3" — tap to toggle h3 cell. "marker" — tap to set anchor. "none" — read-only */
  drawMode: "polygon" | "circle" | "h3" | "marker" | "none";
  draftRing: LatLng[];
  /** Validated communal / government polygons (all rings). */
  previewRings?: LatLng[][];
  draftCircle: ZoneCircle | null;
  draftMarker: LatLng | null;
  selectedH3Cells: string[];
  h3Resolution: number;
  savedLayers: MapZoneLayer[];
  /** Color of the active draft outline. */
  draftColor: string;
  /** When true the draft circle is drawn solid (resolved cluster). */
  draftCircleSolid?: boolean;
  /** Auto-fit the map to this token; bumps to re-trigger the fit. */
  fitDraftToken?: number;
  /** When bumped with focusLayerId, fit the map to that saved layer (incl. H3). */
  focusLayerToken?: number;
  focusLayerId?: string | null;
  /** When set with focusLayerId, fit only this piece of the layer. */
  focusShape?: MapFocusShape | null;
};

const ACCENT = "#2F80ED";
const DRAFT = "#FFD83D";

export function buildDashboardMapHtml(zoomControlTop = 96): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=0" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <style>
    html, body, #map { height: 100%; margin: 0; padding: 0; background: #E6ECF3; }
    .leaflet-container { background: #E6ECF3 !important; }
    .leaflet-control-attribution { font-size: 9px; background: rgba(255,255,255,0.75); color: #566784; }
    .leaflet-control-attribution a { color: ${ACCENT}; }
    /* Clear status bar + Zones header so +/- isn't covered */
    .leaflet-top.leaflet-left {
      top: ${zoomControlTop}px;
      left: 10px;
    }
    .leaflet-control-zoom {
      border: none !important;
      margin-top: 0 !important;
    }
    .leaflet-control-zoom a {
      background: rgba(255,255,255,0.92) !important;
      color: #0F2C5C !important;
      border: 1px solid rgba(15,44,92,0.12) !important;
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <script src="https://unpkg.com/h3-js@4.1.0/dist/h3-js.umd.js" onerror="window.__h3LoadFailed=true"></script>
  <script>
    (function () {
      var ACCENT = '${ACCENT}';
      var DRAFT = '${DRAFT}';
      var map = null;
      var draftLayer = null;
      var savedLayerGroup = null;
      var h3DraftLayer = null;
      var markerLayer = null;
      var draftCircleObj = null;
      var draftCircleCenterMarker = null;
      var state = null;

      function post(msg) {
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify(msg));
        }
      }

      function debug(label, payload) {
        try { post({ type: 'debug', label: String(label), payload: payload }); } catch (e) {}
      }

      function getH3() {
        if (typeof window.h3 === 'object' && window.h3) return window.h3;
        if (typeof window.h3js === 'object' && window.h3js) return window.h3js;
        return null;
      }

      function ensureH3Loaded(cb, attempt) {
        attempt = attempt || 0;
        var lib = getH3();
        if (lib && typeof lib.latLngToCell === 'function') return cb(lib);
        if (window.__h3LoadFailed) {
          debug('h3-load-failed', null);
          return cb(null);
        }
        if (attempt > 50) {
          debug('h3-load-timeout', null);
          return cb(null);
        }
        setTimeout(function () { ensureH3Loaded(cb, attempt + 1); }, 100);
      }

      var H3 = null;
      ensureH3Loaded(function (lib) {
        H3 = lib;
        if (state) {
          // h3-js arrived after the first state push: allow the pending fit /
          // focus to re-run now that cell boundaries can be computed.
          lastFitToken = 0;
          lastFocusToken = 0;
          applyState(state);
        }
      });

      function clearGroup(g) { if (g) g.clearLayers(); }

      function renderDraftPolygon(points, color) {
        if (!points || points.length === 0) return;
        var latlngs = points.map(function (p) { return [p[0], p[1]]; });
        if (latlngs.length >= 2) {
          L.polyline(latlngs, { color: color, weight: 2, dashArray: '6 8' }).addTo(draftLayer);
        }
        if (latlngs.length >= 3) {
          var closed = latlngs.length >= 4 &&
            Math.abs(latlngs[0][0] - latlngs[latlngs.length - 1][0]) < 1e-7 &&
            Math.abs(latlngs[0][1] - latlngs[latlngs.length - 1][1]) < 1e-7;
          L.polygon(latlngs, {
            color: color,
            weight: 2,
            fillColor: color,
            fillOpacity: closed ? 0.22 : 0.12,
            dashArray: closed ? null : '8 6'
          }).addTo(draftLayer);
        }
        latlngs.forEach(function (ll, i) {
          L.circleMarker(ll, {
            radius: i === 0 ? 7 : 5,
            color: i === 0 ? color : ACCENT,
            fillColor: i === 0 ? color : '#fff',
            fillOpacity: 1,
            weight: 2
          }).addTo(draftLayer);
        });
      }

      function renderDraftCircle(circle, color, opts) {
        if (!circle || !circle.center) return;
        var solid = !!(opts && opts.solid);
        var r = Number(circle.radiusMeters) || 0;
        if (r > 0) {
          L.circle(circle.center, {
            radius: r,
            color: color,
            weight: solid ? 3 : 2,
            dashArray: solid ? null : '6 8',
            fillColor: color,
            fillOpacity: solid ? 0.22 : 0.16
          }).addTo(draftLayer);
        }
        L.circleMarker(circle.center, {
          radius: solid ? 7 : 6,
          color: '#fff',
          fillColor: color,
          fillOpacity: 1,
          weight: 2
        }).addTo(draftLayer);
      }

      function renderDraftMarker(marker, color) {
        if (!marker) return;
        L.circleMarker(marker, {
          radius: 8,
          color: color,
          fillColor: color,
          fillOpacity: 0.9,
          weight: 2
        }).addTo(draftLayer);
      }

      function renderH3Draft(cells, color) {
        clearGroup(h3DraftLayer);
        if (!cells || cells.length === 0) return;
        var lib = H3 || getH3();
        if (!lib || typeof lib.cellToBoundary !== 'function') {
          debug('h3-render-missing', { count: cells.length });
          return;
        }
        cells.forEach(function (cell) {
          try {
            var boundary = lib.cellToBoundary(cell);
            var ring = boundary.map(function (p) { return [p[0], p[1]]; });
            L.polygon(ring, {
              color: color,
              weight: 2,
              fillColor: color,
              fillOpacity: 0.42
            }).addTo(h3DraftLayer);
          } catch (e) {
            debug('h3-render-error', { cell: cell, err: String(e && e.message || e) });
          }
        });
      }

      // Tapping a saved zone while not drawing tells the app which zone it was.
      // While drawing, the tap still reaches the map click handler as before.
      function addSavedShape(shape, layerId) {
        shape.on('click', function () {
          if (!state || state.drawMode !== 'none') return;
          post({ type: 'layerTap', id: String(layerId) });
        });
        shape.addTo(savedLayerGroup);
      }

      function renderSavedLayers(layers) {
        clearGroup(savedLayerGroup);
        if (!layers || !layers.length) return;
        layers.forEach(function (layer) {
          var col = layer.color || ACCENT;
          (layer.rings || []).forEach(function (ring) {
            if (!ring || ring.length < 3) return;
            addSavedShape(L.polygon(ring.map(function (p) { return [p[0], p[1]]; }), {
              color: col,
              weight: 2,
              fillColor: col,
              fillOpacity: 0.14
            }), layer.id);
          });
          (layer.circles || []).forEach(function (c) {
            if (!c || !c.center) return;
            addSavedShape(L.circle(c.center, {
              radius: c.radiusMeters,
              color: col,
              weight: 2,
              fillColor: col,
              fillOpacity: 0.14
            }), layer.id);
          });
          var lib = H3 || getH3();
          if (lib && lib.cellToBoundary && (layer.h3Cells || []).length) {
            layer.h3Cells.forEach(function (cell) {
              try {
                var boundary = lib.cellToBoundary(cell);
                addSavedShape(L.polygon(boundary.map(function (p) { return [p[0], p[1]]; }), {
                  color: col,
                  weight: 1,
                  fillColor: col,
                  fillOpacity: 0.22
                }), layer.id);
              } catch (e) {}
            });
          }
          if (layer.marker) {
            addSavedShape(L.circleMarker(layer.marker, {
              radius: 6,
              color: col,
              fillColor: col,
              fillOpacity: 1,
              weight: 2
            }), layer.id);
          }
        });
      }

      function renderPreviewRings(rings, color) {
        if (!rings || !rings.length) return;
        rings.forEach(function (ring) {
          if (!ring || ring.length < 3) return;
          var latlngs = ring.map(function (p) { return [p[0], p[1]]; });
          L.polygon(latlngs, {
            color: color,
            weight: 2,
            dashArray: '8 6',
            fillColor: color,
            fillOpacity: 0.18
          }).addTo(draftLayer);
        });
      }

      function collectContentBounds(next) {
        var pts = [];
        var lib = H3 || getH3();
        if (lib && typeof lib.cellToBoundary === 'function') {
          (next.selectedH3Cells || []).forEach(function (cell) {
            try {
              lib.cellToBoundary(cell).forEach(function (p) { pts.push([p[0], p[1]]); });
            } catch (e) {}
          });
        }
        (next.previewRings || []).forEach(function (ring) {
          (ring || []).forEach(function (p) { pts.push([p[0], p[1]]); });
        });
        (next.draftRing || []).forEach(function (p) { pts.push([p[0], p[1]]); });
        (next.savedLayers || []).forEach(function (layer) {
          (layer.rings || []).forEach(function (ring) {
            (ring || []).forEach(function (p) { pts.push([p[0], p[1]]); });
          });
          if (lib && lib.cellToBoundary) {
            (layer.h3Cells || []).forEach(function (cell) {
              try {
                lib.cellToBoundary(cell).forEach(function (p) { pts.push([p[0], p[1]]); });
              } catch (e) {}
            });
          }
        });
        if (next.draftMarker) pts.push([next.draftMarker[0], next.draftMarker[1]]);
        if (!pts.length) return null;
        try {
          return L.latLngBounds(pts);
        } catch (e) {
          return null;
        }
      }

      function boundsForSavedLayer(layer) {
        if (!layer) return null;
        var pts = [];
        var lib = H3 || getH3();
        (layer.rings || []).forEach(function (ring) {
          (ring || []).forEach(function (p) { pts.push([p[0], p[1]]); });
        });
        (layer.circles || []).forEach(function (c) {
          if (!c || !c.center || !(Number(c.radiusMeters) > 0)) return;
          try {
            var circleBounds = L.latLng(c.center[0], c.center[1]).toBounds(
              Math.max(Number(c.radiusMeters) * 2.2, 120)
            );
            pts.push([circleBounds.getSouthWest().lat, circleBounds.getSouthWest().lng]);
            pts.push([circleBounds.getNorthEast().lat, circleBounds.getNorthEast().lng]);
          } catch (e) {
            pts.push([c.center[0], c.center[1]]);
          }
        });
        if (lib && typeof lib.cellToBoundary === 'function') {
          (layer.h3Cells || []).forEach(function (cell) {
            try {
              lib.cellToBoundary(cell).forEach(function (p) { pts.push([p[0], p[1]]); });
            } catch (e) {}
          });
        }
        if (layer.marker) pts.push([layer.marker[0], layer.marker[1]]);
        if (!pts.length) return null;
        try {
          return L.latLngBounds(pts);
        } catch (e) {
          return null;
        }
      }

      function boundsForFocusShape(layer, shape) {
        if (!layer || !shape) return null;
        var kind = String(shape.kind || '');
        var index = Number(shape.index);
        if (!Number.isFinite(index) || index < 0) return null;
        var pts = [];
        var lib = H3 || getH3();
        if (kind === 'h3') {
          var cell = (layer.h3Cells || [])[index];
          if (!cell || !lib || typeof lib.cellToBoundary !== 'function') return null;
          try {
            lib.cellToBoundary(cell).forEach(function (p) { pts.push([p[0], p[1]]); });
          } catch (e) {
            return null;
          }
        } else if (kind === 'ring') {
          var ring = (layer.rings || [])[index];
          (ring || []).forEach(function (p) { pts.push([p[0], p[1]]); });
        } else if (kind === 'circle') {
          var c = (layer.circles || [])[index];
          if (!c || !c.center || !(Number(c.radiusMeters) > 0)) return null;
          try {
            var circleBounds = L.latLng(c.center[0], c.center[1]).toBounds(
              Math.max(Number(c.radiusMeters) * 2.2, 120)
            );
            pts.push([circleBounds.getSouthWest().lat, circleBounds.getSouthWest().lng]);
            pts.push([circleBounds.getNorthEast().lat, circleBounds.getNorthEast().lng]);
          } catch (e) {
            pts.push([c.center[0], c.center[1]]);
          }
        } else if (kind === 'marker' && layer.marker) {
          pts.push([layer.marker[0], layer.marker[1]]);
        }
        if (!pts.length) return null;
        try {
          return L.latLngBounds(pts);
        } catch (e) {
          return null;
        }
      }

      var lastFitToken = 0;
      var lastFocusToken = 0;
      function applyState(next) {
        if (!map) return;
        var prev = state;
        state = next;
        var center = next.center || [40.7527, -73.9772];
        var zoom = next.zoom || 13;
        var centerChanged =
          !prev ||
          Math.abs((prev.center && prev.center[0]) - center[0]) > 0.0001 ||
          Math.abs((prev.center && prev.center[1]) - center[1]) > 0.0001;
        if (centerChanged) {
          map.setView(center, zoom, { animate: true });
        }
        renderSavedLayers(next.savedLayers || []);

        clearGroup(draftLayer);
        var color = next.draftColor || ACCENT;
        if (next.previewRings && next.previewRings.length) {
          renderPreviewRings(next.previewRings, color);
        } else if (next.drawMode === 'polygon' || (next.draftRing && next.draftRing.length)) {
          renderDraftPolygon(next.draftRing || [], color);
        }
        if (next.drawMode === 'circle' || next.draftCircle) {
          renderDraftCircle(next.draftCircle, color, { solid: !!next.draftCircleSolid });
        }
        if (next.drawMode === 'marker' || next.draftMarker) {
          renderDraftMarker(next.draftMarker, color);
        }
        renderH3Draft(next.selectedH3Cells || [], color);

        if (next.focusLayerToken && next.focusLayerToken !== lastFocusToken) {
          lastFocusToken = next.focusLayerToken;
          try {
            var focusId = next.focusLayerId != null ? String(next.focusLayerId) : '';
            var focusLayer = (next.savedLayers || []).find(function (layer) {
              return String(layer.id) === focusId;
            });
            if (!focusLayer) {
              // An opened community: fit every neighbourhood in the group.
              var group = (next.savedLayers || []).filter(function (layer) {
                return layer.groupId != null && String(layer.groupId) === focusId;
              });
              if (group.length) {
                focusLayer = { rings: [], circles: [], h3Cells: [], marker: group[0].marker };
                group.forEach(function (layer) {
                  focusLayer.rings = focusLayer.rings.concat(layer.rings || []);
                  focusLayer.circles = focusLayer.circles.concat(layer.circles || []);
                  focusLayer.h3Cells = focusLayer.h3Cells.concat(layer.h3Cells || []);
                });
              }
            }
            var focusBounds = next.focusShape
              ? boundsForFocusShape(focusLayer, next.focusShape)
              : boundsForSavedLayer(focusLayer);
            if (!focusBounds || !focusBounds.isValid()) {
              focusBounds = boundsForSavedLayer(focusLayer);
            }
            if (focusBounds && focusBounds.isValid()) {
              map.fitBounds(focusBounds, { padding: [48, 48], maxZoom: 17, animate: true });
            }
          } catch (e) {
            debug('focus-layer-error', { err: String(e && e.message || e) });
          }
        }

        if (next.fitDraftToken && next.fitDraftToken !== lastFitToken) {
          lastFitToken = next.fitDraftToken;
          try {
            if (
              next.draftCircle &&
              next.draftCircle.center &&
              Number(next.draftCircle.radiusMeters) > 0
            ) {
              var c = L.latLng(next.draftCircle.center[0], next.draftCircle.center[1]);
              var bounds = c.toBounds(Math.max(Number(next.draftCircle.radiusMeters) * 2.4, 200));
              map.fitBounds(bounds, { padding: [40, 40], maxZoom: 17, animate: true });
            } else {
              var contentBounds = collectContentBounds(next);
              if (contentBounds && contentBounds.isValid()) {
                map.fitBounds(contentBounds, { padding: [40, 40], maxZoom: 17, animate: true });
              }
            }
          } catch (e) {
            debug('fit-bounds-error', { err: String(e && e.message || e) });
          }
        }
      }

      window.__applyMapState = applyState;

      var deviceLocationWatchId = null;

      function postDeviceLocation(pos) {
        post({
          type: 'location',
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy
        });
      }

      function postDeviceLocationError(err) {
        var msg = (err && err.message) ? err.message : 'Location permission denied or unavailable.';
        post({ type: 'locationError', message: msg });
      }

      window.__stopDeviceLocationWatch = function () {
        if (deviceLocationWatchId != null && navigator.geolocation) {
          navigator.geolocation.clearWatch(deviceLocationWatchId);
        }
        deviceLocationWatchId = null;
      };

      window.__requestDeviceLocation = function () {
        if (!navigator.geolocation) {
          post({ type: 'locationError', message: 'Geolocation is not available in this WebView.' });
          return;
        }
        navigator.geolocation.getCurrentPosition(
          postDeviceLocation,
          postDeviceLocationError,
          { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 }
        );
      };

      window.__startDeviceLocationWatch = function () {
        if (!navigator.geolocation) {
          post({ type: 'locationError', message: 'Geolocation is not available in this WebView.' });
          return;
        }
        window.__stopDeviceLocationWatch();
        deviceLocationWatchId = navigator.geolocation.watchPosition(
          postDeviceLocation,
          postDeviceLocationError,
          { enableHighAccuracy: true, timeout: 20000, maximumAge: 1000 }
        );
      };

      function initMap() {
        map = L.map('map', { zoomControl: true, attributionControl: true })
          .setView([40.7527, -73.9772], 13);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; OpenStreetMap',
          maxZoom: 19
        }).addTo(map);

        savedLayerGroup = L.layerGroup().addTo(map);
        h3DraftLayer = L.layerGroup().addTo(map);
        draftLayer = L.layerGroup().addTo(map);
        markerLayer = L.layerGroup().addTo(map);

        function handleTap(e) {
          if (!state) return;
          if (state.drawMode === 'none') return;
          var lat = e.latlng.lat, lng = e.latlng.lng;
          if (state.drawMode === 'h3') {
            var lib = H3 || getH3();
            if (!lib || typeof lib.latLngToCell !== 'function') {
              debug('h3-click-no-lib', null);
              post({ type: 'h3LoadError' });
              return;
            }
            try {
              var cell = lib.latLngToCell(lat, lng, state.h3Resolution || 9);
              post({ type: 'h3Toggle', cell: cell });
            } catch (err) {
              debug('h3-click-error', { err: String(err && err.message || err) });
            }
            return;
          }
          post({ type: 'mapClick', lat: lat, lng: lng });
        }
        map.on('click', handleTap);
        map.on('dragend', function () {
          post({ type: 'userMovedMap' });
        });

        post({ type: 'ready' });
      }

      initMap();
    })();
  </script>
</body>
</html>`;
}
