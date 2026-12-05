import { showToast } from "./utils.js";

let map = null;
let markers = { origin: null, stop: null, dest: null };
let points = { origin: null, stop: null, dest: null };
let routeLayer = null;
let pickMode = null; // 'origin' | 'stop' | 'dest' | null
let onRouteUpdatedCallback = null;
let userCenter = { lat: 4.711, lng: -74.0721 }; // Colombia por defecto hasta leer GPS

export function initMap(onRouteUpdated) {
  onRouteUpdatedCallback = onRouteUpdated;
  if (map) {
    setTimeout(() => map.invalidateSize(), 150);
    return;
  }

  map = L.map("map").setView([userCenter.lat, userCenter.lng], 13);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "© OpenStreetMap"
  }).addTo(map);

  if ("geolocation" in navigator) {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        userCenter = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        map.setView([userCenter.lat, userCenter.lng], 14);
      },
      () => {},
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  map.on("click", async (e) => {
    if (!pickMode) return;
    const { lat, lng } = e.latlng;
    const current = pickMode;
    pickMode = null;
    updatePickHint();

    const label = await reverseGeocode(lat, lng);
    setPoint(current, { lat, lng, address: label });

    const inputMap = { origin: "inputOrigin", stop: "inputStop", dest: "inputDest" };
    const el = document.getElementById(inputMap[current]);
    if (el) el.value = label;
  });

  setTimeout(() => map.invalidateSize(), 200);
}

export function enableMapPickMode(target) {
  pickMode = target;
  updatePickHint();
}

function updatePickHint() {
  const hint = document.getElementById("mapPickHint");
  if (!hint) return;
  const labels = {
    origin: "Toca el mapa para fijar el ORIGEN",
    stop: "Toca el mapa para fijar la PARADA",
    dest: "Toca el mapa para fijar el DESTINO"
  };
  hint.textContent = labels[pickMode] || "Busca dirección o pulsa 'Mapa' para marcar el punto";
}

export function setPoint(type, point) {
  points[type] = point;
  if (markers[type] && map) {
    map.removeLayer(markers[type]);
    markers[type] = null;
  }
  if (point && map) {
    const titles = { origin: "Origen", stop: "Parada", dest: "Destino" };
    markers[type] = L.marker([point.lat, point.lng]).addTo(map).bindPopup(titles[type]).openPopup();
  }
  recalculateRoute();
}

export function clearStopPoint() {
  setPoint("stop", null);
}

export function resetMapSelection() {
  ["origin", "stop", "dest"].forEach((k) => {
    points[k] = null;
    if (markers[k] && map) {
      map.removeLayer(markers[k]);
      markers[k] = null;
    }
  });
  if (routeLayer && map) {
    map.removeLayer(routeLayer);
    routeLayer = null;
  }
  if (onRouteUpdatedCallback) onRouteUpdatedCallback(null);
}

export function getMapState() {
  return { ...points };
}

export async function searchAddress(query) {
  if (!query || query.trim().length < 3) return [];
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(query.trim())}&lat=${userCenter.lat}&lon=${userCenter.lng}&limit=7`;

  try {
    const res = await fetch(url);
    if (!res.ok) return [];
    const data = await res.json();
    const raw = data.features || [];

    // Prioriza resultados dentro de Colombia
    const coOnly = raw.filter((f) => f.properties?.countrycode === "CO");
    const list = (coOnly.length ? coOnly : raw).slice(0, 5);

    return list.map((f) => {
      const p = f.properties || {};
      const parts = [p.name, p.street, p.district, p.city || p.state].filter(Boolean);
      return {
        address: [...new Set(parts)].join(", ") || "Ubicación seleccionada",
        lat: f.geometry.coordinates[1],
        lng: f.geometry.coordinates[0]
      };
    });
  } catch {
    return [];
  }
}

async function reverseGeocode(lat, lng) {
  try {
    const res = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}`);
    const data = await res.json();
    const p = data.features?.[0]?.properties;
    if (p) {
      return [p.name, p.street, p.city].filter(Boolean).join(", ") || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    }
  } catch {}
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

async function recalculateRoute() {
  if (routeLayer && map) {
    map.removeLayer(routeLayer);
    routeLayer = null;
  }
  if (!points.origin || !points.dest) {
    if (onRouteUpdatedCallback) onRouteUpdatedCallback(null);
    return;
  }

  const waypoints = [points.origin];
  if (points.stop) waypoints.push(points.stop);
  waypoints.push(points.dest);

  const coordsStr = waypoints.map((w) => `${w.lng},${w.lat}`).join(";");
  try {
    const res = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=full&geometries=geojson`
    );
    const data = await res.json();
    const route = data.routes?.[0];
    if (!route) throw new Error("No se encontró ruta");

    routeLayer = L.geoJSON(route.geometry, {
      style: { color: "#10b981", weight: 5 }
    }).addTo(map);
    map.fitBounds(routeLayer.getBounds(), { padding: [30, 30] });

    const distanceKm = Number((route.distance / 1000).toFixed(2));
    const durationMin = Math.max(1, Math.round(route.duration / 60));

    if (onRouteUpdatedCallback) {
      onRouteUpdatedCallback({
        distanceKm,
        durationMin,
        stopsCount: points.stop ? 1 : 0
      });
    }
  } catch {
    showToast("Error calculando ruta en el mapa", true);
    if (onRouteUpdatedCallback) onRouteUpdatedCallback(null);
  }
}