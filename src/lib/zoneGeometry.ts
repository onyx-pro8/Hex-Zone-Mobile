import type { LatLng } from "@/lib/h3";
import type { SavedZone, ZoneType } from "@/api/zones";

export const ZONE_TYPE_LABELS: Record<ZoneType, string> = {
  geofence: "Geofence",
  grid: "Grid",
  proximity: "Proximity",
  dynamic: "Dynamic",
  communal_id: "Communal ID",
  government_local_code: "City Code",
  object: "Monument",
};

/** True when the zone is on the map only because of an access zone key. */
export function isAccessedZone(zone: SavedZone): boolean {
  const config = (zone.config ?? {}) as Record<string, unknown>;
  return config.universal_access === true;
}

/** Short, type-aware summary for the saved-zones list (radius, cells, etc). */
export function summarizeZone(zone: SavedZone): string {
  const tierLabel = isAccessedZone(zone)
    ? ""
    : zone.is_primary === true
      ? "Primary · "
      : zone.is_primary === false
        ? "Secondary · "
        : "";
  const t = normalizeZoneType(zone.type ?? zone.zone_type);
  const cfg = (zone.config ?? {}) as Record<string, unknown>;
  if (t === "grid") {
    const cells = Array.isArray(zone.h3_cells)
      ? zone.h3_cells.length
      : Array.isArray(cfg.h3_cells)
        ? (cfg.h3_cells as unknown[]).length
        : 0;
    return `${tierLabel}Grid · ${cells} cells`;
  }
  if (t === "proximity") {
    const r = Number(cfg.radius_meters);
    return Number.isFinite(r) && r > 0
      ? `${tierLabel}Proximity · ${Math.round(r)} m`
      : `${tierLabel}Proximity`;
  }
  if (t === "dynamic") {
    const target = Number(cfg.target_user_count);
    const r = Number(cfg.resolved_radius_meters);
    if (Number.isFinite(target) && Number.isFinite(r)) {
      return `${tierLabel}Dynamic · ${target} users / ${Math.round(r)} m`;
    }
    if (Number.isFinite(target)) return `${tierLabel}Dynamic · target ${target}`;
    return `${tierLabel}Dynamic`;
  }
  if (t === "object") {
    const r = Number(cfg.radius_meters);
    const name = typeof cfg.object_name === "string" ? cfg.object_name : "";
    if (name && Number.isFinite(r))
      return `${tierLabel}Monument · ${name} · ${Math.round(r)} m`;
    if (name) return `${tierLabel}Monument · ${name}`;
    return Number.isFinite(r)
      ? `${tierLabel}Monument · ${Math.round(r)} m`
      : `${tierLabel}Monument`;
  }
  if (t === "communal_id") {
    const id = typeof cfg.communal_id === "string" ? cfg.communal_id : "";
    return id ? `${tierLabel}Communal · ${id}` : `${tierLabel}Communal ID`;
  }
  if (t === "government_local_code") {
    const ref =
      typeof cfg.reference_id === "string"
        ? cfg.reference_id
        : typeof cfg.postal_code === "string"
          ? (cfg.postal_code as string)
          : "";
    return ref ? `${tierLabel}City Code · ${ref}` : `${tierLabel}City Code`;
  }
  return `${tierLabel}Geofence`;
}

/** Prefer API `owner_name`; hide synthetic `Owner #id` placeholders. */
export function zoneOwnerLabel(zone: SavedZone): string | null {
  const named =
    typeof zone.owner_name === "string" ? zone.owner_name.trim() : "";
  if (named && !/^Owner #\d+$/i.test(named)) return named;
  return null;
}

/** True when the saved zone was created by the signed-in user. */
export function isOwnZone(
  zone: SavedZone,
  currentUserId?: string | null,
): boolean {
  const self = currentUserId?.trim();
  if (!self) return false;
  const creatorId =
    zone.creator_id != null
      ? String(zone.creator_id)
      : zone.owner_id != null
        ? String(zone.owner_id)
        : null;
  return creatorId === self;
}

export type ZoneShapeKind = "h3" | "ring" | "circle" | "marker";

/** Discrete map piece inside a saved zone (cell, polygon, circle, or pin). */
export type ZoneShapeItem = {
  id: string;
  kind: ZoneShapeKind;
  index: number;
  label: string;
};

/** List zoomable pieces. Single-piece zones should zoom directly; multi open a picker. */
export function listZoneShapes(layer: MapZoneLayer): ZoneShapeItem[] {
  const shapes: ZoneShapeItem[] = [];
  layer.h3Cells.forEach((cell, index) => {
    shapes.push({
      id: `h3:${cell}`,
      kind: "h3",
      index,
      label: `Cell ${index + 1}`,
    });
  });
  layer.rings.forEach((_ring, index) => {
    shapes.push({
      id: `ring:${index}`,
      kind: "ring",
      index,
      label: layer.rings.length === 1 ? "Polygon" : `Polygon ${index + 1}`,
    });
  });
  layer.circles.forEach((circle, index) => {
    shapes.push({
      id: `circle:${index}`,
      kind: "circle",
      index,
      label:
        layer.circles.length === 1
          ? `Circle · ${Math.round(circle.radiusMeters)} m`
          : `Circle ${index + 1} · ${Math.round(circle.radiusMeters)} m`,
    });
  });
  if (shapes.length === 0 && layer.marker) {
    shapes.push({
      id: "marker:0",
      kind: "marker",
      index: 0,
      label: "Location pin",
    });
  }
  return shapes;
}

/** Map-center hint for a listed shape (null for H3 — WebView fits the cell). */
export function shapeFocusPoint(
  layer: MapZoneLayer,
  shape: ZoneShapeItem,
): LatLng | null {
  if (shape.kind === "marker" && layer.marker) return layer.marker;
  if (shape.kind === "circle") {
    return layer.circles[shape.index]?.center ?? null;
  }
  if (shape.kind === "ring") {
    const ring = layer.rings[shape.index];
    if (!ring?.length) return null;
    let latSum = 0;
    let lngSum = 0;
    for (const [lat, lng] of ring) {
      latSum += lat;
      lngSum += lng;
    }
    return [latSum / ring.length, lngSum / ring.length];
  }
  return null;
}

export type ZoneLayerKind = "polygon" | "circle" | "marker";

export type ZoneCircle = {
  center: LatLng;
  radiusMeters: number;
};

export type MapZoneLayer = {
  id: string;
  name: string;
  zoneType: ZoneType;
  color: string;
  rings: LatLng[][];
  h3Cells: string[];
  circles: ZoneCircle[];
  marker?: LatLng;
  /** Raw API row preserved for type-specific summary / metadata UI. */
  raw: SavedZone;
  /** Shared by layers that belong together (an opened community's neighbourhoods). */
  groupId?: string;
};

export const ZONE_COLORS: Record<ZoneType, string> = {
  geofence: "#2F80ED",
  grid: "#F59E0B",
  proximity: "#06B6D4",
  dynamic: "#22C55E",
  communal_id: "#8B5CF6",
  government_local_code: "#0EA5E9",
  object: "#A855F7",
};

export function colorForZoneType(t: ZoneType): string {
  return ZONE_COLORS[t] ?? "#2F80ED";
}

export function normalizeZoneType(value: unknown): ZoneType {
  const raw = typeof value === "string" ? value.toLowerCase() : "";
  if (
    [
      "geofence",
      "grid",
      "proximity",
      "dynamic",
      "communal_id",
      "government_local_code",
      "object",
    ].includes(raw)
  ) {
    return raw as ZoneType;
  }
  if (raw === "polygon") return "geofence";
  if (raw === "circle") return "proximity";
  if (raw === "custom_1") return "communal_id";
  if (raw === "custom_2") return "government_local_code";
  return "geofence";
}

/** GeoJSON positions are always `[longitude, latitude]`. */
function geoJsonPositionToLatLng(pair: unknown): LatLng | null {
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const lng = Number(pair[0]);
  const lat = Number(pair[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90) return null;
  return [lat, lng];
}

function ringFromGeoJsonRing(ring: unknown): LatLng[] | null {
  if (!Array.isArray(ring)) return null;
  const pts = ring
    .map(geoJsonPositionToLatLng)
    .filter((p): p is LatLng => p !== null);
  return pts.length >= 3 ? pts : null;
}

export function ringsFromGeoJsonPolygon(geo: unknown): LatLng[][] {
  if (!geo || typeof geo !== "object") return [];
  const g = geo as { type?: string; coordinates?: unknown };
  if (g.type === "Polygon" && Array.isArray(g.coordinates)) {
    return g.coordinates
      .map(ringFromGeoJsonRing)
      .filter((r): r is LatLng[] => r !== null);
  }
  if (g.type === "MultiPolygon" && Array.isArray(g.coordinates)) {
    const out: LatLng[][] = [];
    for (const poly of g.coordinates) {
      if (!Array.isArray(poly)) continue;
      for (const ring of poly) {
        const parsed = ringFromGeoJsonRing(ring);
        if (parsed) out.push(parsed);
      }
    }
    return out;
  }
  return [];
}

export function latLngRingToGeoJsonPolygon(points: LatLng[]): {
  type: "Polygon";
  coordinates: [number, number][][];
} {
  const open =
    points.length >= 4 &&
    points[0][0] === points[points.length - 1][0] &&
    points[0][1] === points[points.length - 1][1]
      ? points.slice(0, -1)
      : points;
  const ring: [number, number][] = open.map(([lat, lng]) => [lng, lat]);
  if (ring.length < 3) {
    throw new Error("Polygon needs at least 3 points");
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  return { type: "Polygon", coordinates: [ring] };
}

export function circleToGeoJsonPolygon(
  circle: ZoneCircle,
  segments = 48,
): { type: "Polygon"; coordinates: [number, number][][] } {
  const [lat, lng] = circle.center;
  const r = circle.radiusMeters;
  const earthRadius = 6371000;
  const latRad = (lat * Math.PI) / 180;
  const ring: [number, number][] = [];
  for (let i = 0; i < segments; i += 1) {
    const angle = (2 * Math.PI * i) / segments;
    const dLat = (r * Math.cos(angle)) / earthRadius;
    const dLng =
      (r * Math.sin(angle)) / (earthRadius * Math.cos(latRad));
    const newLat = lat + (dLat * 180) / Math.PI;
    const newLng = lng + (dLng * 180) / Math.PI;
    ring.push([newLng, newLat]);
  }
  ring.push(ring[0]);
  return { type: "Polygon", coordinates: [ring] };
}

export function readZoneCircles(zone: SavedZone): ZoneCircle[] {
  const cfg = (zone.config ?? {}) as Record<string, unknown>;
  const geo = (zone.geometry ?? {}) as Record<string, unknown>;
  const out: ZoneCircle[] = [];

  const radius =
    Number(cfg.radius_meters) ||
    Number(cfg.resolved_radius_meters) ||
    Number((Array.isArray(cfg.radii_meters) ? cfg.radii_meters[0] : null));

  const centerRaw = geo.center as
    | { latitude?: number; longitude?: number }
    | undefined;
  if (centerRaw && Number.isFinite(centerRaw.latitude) &&
      Number.isFinite(centerRaw.longitude) && radius > 0) {
    out.push({
      center: [centerRaw.latitude as number, centerRaw.longitude as number],
      radiusMeters: radius,
    });
  }

  if (Array.isArray(geo.circles)) {
    for (const c of geo.circles as Array<Record<string, unknown>>) {
      const center = c.center as { latitude?: number; longitude?: number } | undefined;
      const r = Number(c.radius_meters);
      if (center && Number.isFinite(center.latitude) &&
          Number.isFinite(center.longitude) && r > 0) {
        out.push({
          center: [center.latitude as number, center.longitude as number],
          radiusMeters: r,
        });
      }
    }
  }
  return out;
}

export function readZoneRings(zone: SavedZone): LatLng[][] {
  const geom = (zone.geometry ?? {}) as Record<string, unknown>;
  let rings = ringsFromGeoJsonPolygon(geom.geo_fence_polygon);
  if (rings.length === 0) {
    rings = ringsFromGeoJsonPolygon(zone.geo_fence_polygon);
  }
  if (rings.length === 0) {
    rings = ringsFromGeoJsonPolygon(geom);
  }
  return rings;
}

export function readZoneCenter(zone: SavedZone): LatLng | null {
  const geo = (zone.geometry ?? {}) as Record<string, unknown>;
  const c = geo.center as { latitude?: number; longitude?: number } | undefined;
  if (c && Number.isFinite(c.latitude) && Number.isFinite(c.longitude)) {
    return [c.latitude as number, c.longitude as number];
  }
  if (Array.isArray(geo.centers) && geo.centers.length > 0) {
    const first = geo.centers[0] as { latitude?: number; longitude?: number };
    if (
      first &&
      Number.isFinite(first.latitude) &&
      Number.isFinite(first.longitude)
    ) {
      return [first.latitude as number, first.longitude as number];
    }
  }
  const cfg = (zone.config ?? {}) as Record<string, unknown>;
  const lat = Number(cfg.latitude ?? cfg.lat);
  const lng = Number(cfg.longitude ?? cfg.lng ?? cfg.lon);
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90) {
    return [lat, lng];
  }
  return null;
}

/** Best map jump target for a saved layer (null when only H3 geometry is known). */
export function layerFocusPoint(layer: MapZoneLayer): LatLng | null {
  if (layer.marker) return layer.marker;
  if (layer.circles[0]?.center) return layer.circles[0].center;
  const ring = layer.rings.find((r) => r.length > 0);
  if (ring && ring.length > 0) {
    let latSum = 0;
    let lngSum = 0;
    for (const [lat, lng] of ring) {
      latSum += lat;
      lngSum += lng;
    }
    return [latSum / ring.length, lngSum / ring.length];
  }
  return readZoneCenter(layer.raw);
}

/** DB record id used for PATCH/DELETE (`zone.id`). */
export function savedZoneRecordId(zone: SavedZone): string {
  return String(zone.id);
}

export function canDeleteSavedZone(
  zone: SavedZone,
  scope?: {
    currentUserId?: string;
    isAccountAdministrator?: boolean;
    isSystemAdministrator?: boolean;
  },
): boolean {
  if (scope?.isSystemAdministrator) return true;
  const config = (zone.config ?? {}) as Record<string, unknown>;
  if (config.universal_access === true) return false;
  const isPrimary = Boolean(
    (zone as { is_primary?: boolean }).is_primary ??
      (zone as { isPrimary?: boolean }).isPrimary,
  );
  if (isPrimary) {
    return Boolean(scope?.isAccountAdministrator);
  }
  const creatorId =
    zone.creator_id != null
      ? String(zone.creator_id)
      : zone.owner_id != null
        ? String(zone.owner_id)
        : (zone as { ownerId?: string | number }).ownerId != null
          ? String((zone as { ownerId?: string | number }).ownerId)
          : null;
  if (!creatorId || !scope?.currentUserId) return false;
  return creatorId === scope.currentUserId;
}

/** Same policy as delete: admin for primary, creator for secondary. */
export function canEditSavedZone(
  zone: SavedZone,
  scope?: {
    currentUserId?: string;
    isAccountAdministrator?: boolean;
    isSystemAdministrator?: boolean;
  },
): boolean {
  return canDeleteSavedZone(zone, scope);
}

export function zoneRecordToLayer(
  zone: SavedZone,
  index: number,
): MapZoneLayer | null {
  const id = zone.id ?? zone.zone_id;
  if (id == null) return null;
  const zoneType = normalizeZoneType(zone.type ?? zone.zone_type);
  const universal = Boolean(
    (zone.config as Record<string, unknown> | undefined)?.universal_access,
  );
  const name =
    typeof zone.name === "string" && zone.name.trim()
      ? `${zone.name.trim()}${universal ? " · Universal" : ""}`
      : `Zone ${id}`;
  const rings = readZoneRings(zone);
  const circles = readZoneCircles(zone);
  const cfg = (zone.config ?? {}) as Record<string, unknown>;
  const fromConfig = Array.isArray(cfg.h3_cells)
    ? cfg.h3_cells.filter((c): c is string => typeof c === "string")
    : [];
  const fromRow = Array.isArray(zone.h3_cells)
    ? zone.h3_cells.filter((c): c is string => typeof c === "string")
    : [];
  const h3Cells = fromRow.length > 0 ? fromRow : fromConfig;

  if (
    rings.length === 0 &&
    circles.length === 0 &&
    h3Cells.length === 0
  ) {
    const center = readZoneCenter(zone);
    if (!center) return null;
    return {
      id: String(id),
      name,
      zoneType,
      color: colorForZoneType(zoneType),
      rings: [],
      circles: [],
      h3Cells: [],
      marker: center,
      raw: zone,
    };
  }

  return {
    id: String(id),
    name,
    zoneType,
    color: colorForZoneType(zoneType),
    rings,
    circles,
    h3Cells,
    marker: readZoneCenter(zone) ?? undefined,
    raw: zone,
  };
}

/** Map layer id of a joined community drawn as one zone. */
export const COMMUNITY_LAYER_PREFIX = "community:";
/** Map layer id prefix of one neighbourhood once its community is opened. */
export const COMMUNITY_PART_PREFIX = "community-zone:";

export function neighbourhoodCount(count: number): string {
  return `${count} neighbourhood${count === 1 ? "" : "s"}`;
}

/** Each neighbourhood of a community as its own layer, named "Communal ID (zone name)". */
export function communityPartLayers(
  communalId: string,
  zones: SavedZone[],
): MapZoneLayer[] {
  return zones
    .map((zone, index) =>
      zoneRecordToLayer({ ...zone, shared_via_communal: true }, index),
    )
    .filter((layer): layer is MapZoneLayer => layer != null)
    .map((layer) => ({
      ...layer,
      id: `${COMMUNITY_PART_PREFIX}${layer.id}`,
      name: `${communalId} (${layer.name})`,
    }));
}

/** All of a community's neighbourhoods drawn as a single zone. */
export function communityAsOneLayer(
  communalId: string,
  zones: SavedZone[],
): MapZoneLayer | null {
  const parts = communityPartLayers(communalId, zones);
  if (parts.length === 0) return null;
  return {
    id: `${COMMUNITY_LAYER_PREFIX}${communalId}`,
    name: `${communalId} · ${neighbourhoodCount(parts.length)}`,
    zoneType: "communal_id",
    color: colorForZoneType("communal_id"),
    rings: parts.flatMap((part) => part.rings),
    h3Cells: parts.flatMap((part) => part.h3Cells),
    circles: parts.flatMap((part) => part.circles),
    marker: parts.find((part) => part.marker)?.marker,
    raw: parts[0].raw,
  };
}

export const POLYGON_CLOSE_METERS = 35;

export function distanceMeters(a: LatLng, b: LatLng): number {
  const earthRadius = 6371000;
  const toRad = (v: number) => (v * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const hav =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadius * Math.atan2(Math.sqrt(hav), Math.sqrt(1 - hav));
}

export function pointsEqual(a: LatLng, b: LatLng): boolean {
  return Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
}

export function isClosedPolygon(points: LatLng[]): boolean {
  if (points.length < 4) return false;
  return pointsEqual(points[0], points[points.length - 1]);
}

export function addPolygonPoint(
  current: LatLng[],
  point: LatLng,
): LatLng[] {
  if (current.length === 0) return [point];
  if (isClosedPolygon(current)) return current;
  const first = current[0];
  if (
    current.length >= 3 &&
    distanceMeters(point, first) <= POLYGON_CLOSE_METERS
  ) {
    return [...current, first];
  }
  return [...current, point];
}
