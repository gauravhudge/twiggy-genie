import sql from "./db";
import { CITY_COORDS, haversineKm } from "./guardrails";

export function resolveUserCoords(
  city: string,
  lat?: number | null,
  lng?: number | null
): { lat: number; lng: number } {
  if (typeof lat === "number" && typeof lng === "number") return { lat, lng };
  return CITY_COORDS[city] ?? CITY_COORDS["Bengaluru"];
}

// City center = average coordinates of that city's restaurants (falls back to static city center)
export async function getCityCenterCoords(
  city: string
): Promise<{ lat: number; lng: number }> {
  try {
    const rows = await sql`
      SELECT AVG(lat) AS lat, AVG(lng) AS lng
      FROM restaurants
      WHERE city ILIKE ${city}
      LIMIT 1
    `;
    const r = rows[0] as any;
    if (r && r.lat != null && r.lng != null) {
      const lat = Number(r.lat);
      const lng = Number(r.lng);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
    }
  } catch {
    // ignore and fallback
  }
  return CITY_COORDS[city] ?? CITY_COORDS["Bengaluru"];
}

// ETA = prep_minutes + distance-based travel time (approx 2 min per km, min 3 min)
export function computeEtaMinutes(
  prepMinutes: number,
  rLat: number,
  rLng: number,
  uLat: number,
  uLng: number
): number {
  const distKm = haversineKm(rLat, rLng, uLat, uLng);
  const travelMinutes = Math.max(3, Math.round(distKm * 2));
  return Math.max(1, Math.round(Number(prepMinutes) + travelMinutes));
}

export function isRestaurantOpenNow(
  is_open: boolean,
  open_hours: string,
  now: Date = new Date()
): boolean {
  if (!is_open) return false;
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(
    String(open_hours || "").trim()
  );
  if (!m) return true;
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hh = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const mm = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const cur = hh * 60 + mm;
  if (start <= end) return cur >= start && cur < end;
  return cur >= start || cur < end;
}