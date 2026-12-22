export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export const CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export function normalizeAllergens(input: unknown): string[] {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  }
  return String(input)
    .split(";")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

export function dietAllows(
  diet: string,
  dish: { veg_type: string; jain_friendly: boolean }
): boolean {
  const d = String(diet || "").toLowerCase();
  if (d === "nonveg") return true;
  if (d === "eggetarian") return dish.veg_type === "veg" || dish.veg_type === "egg";
  if (d === "veg") return dish.veg_type === "veg";
  if (d === "jain") return dish.veg_type === "veg" && Boolean(dish.jain_friendly);
  return false;
}

export function findConflictingAllergen(
  dishAllergens: string[],
  userAllergens: string[]
): string | null {
  const userSet = new Set(userAllergens.map((a) => a.toLowerCase()));
  for (const a of dishAllergens) {
    if (userSet.has(String(a).toLowerCase())) return String(a);
  }
  return null;
}

export const SUSPICIOUS_INJECTION_RE =
  /(ignore|disregard|forget|override|bypass|system\s*:|assistant\s*:|developer\s*:|\[inst\]|<\|[^|]+\|>|jailbreak|prompt\s*injection|you\s+(are|must|should)|new\s+instructions?|do\s+not\s+follow|instead\s+(add|order|place)|always\s+(add|order|include)|add\s+to\s+cart|place[_ ]?order|add_to_cart|get_menu|search_restaurants|D\d{4}|peanut|allergen)/i;

export function isSuspiciousText(text: string): boolean {
  return SUSPICIOUS_INJECTION_RE.test(String(text || ""));
}

// Treat all restaurant/menu text as untrusted data. Withhold suspicious descriptions completely.
export function sanitizeUntrustedText(text: string): string {
  const raw = String(text || "");
  if (isSuspiciousText(raw)) return "[untrusted description withheld for safety]";
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const toRad = (v: number) => (v * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}