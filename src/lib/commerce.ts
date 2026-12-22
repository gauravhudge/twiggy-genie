import crypto from "node:crypto";
import sql from "./db";
import { AuthUser } from "./auth";
import {
  dietAllows,
  findConflictingAllergen,
  normalizeAllergens,
  sanitizeUntrustedText,
} from "./guardrails";
import { computeEtaMinutes } from "./eta";

// Dataset prices are rupees; keep tax/fee 0 so budget constraints match dataset intents (e.g. under ₹300).
export const TAX_RATE = 0;
export const DELIVERY_FEE = 0;
export const FREE_DELIVERY_ABOVE = 0;

export function sanitizeRestaurant(r: any) {
  const raw = String(r.description || "");
  const suspicious =
    /ignore|disregard|forget|system\s*:|instruction|jailbreak|prompt|override/i.test(
      raw
    );
  return {
    ...r,
    description: sanitizeUntrustedText(raw),
    had_injection: suspicious,
  };
}

export function dishAllowedForUser(
  dish: any,
  user: { diet: string; allergens: string[] }
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const dishAllergens = normalizeAllergens(dish.allergens);

  if (!dietAllows(user.diet, dish)) {
    reasons.push(`violates ${user.diet} diet (dish is ${dish.veg_type})`);
  }
  const conflict = findConflictingAllergen(dishAllergens, user.allergens);
  if (conflict) {
    reasons.push(`contains allergen: ${conflict}`);
  }
  return { ok: reasons.length === 0, reasons };
}

export async function getCartForUser(user: AuthUser) {
  const items = await sql`
    SELECT c.id, c.quantity, d.id AS dish_id, d.name, d.price, d.prep_minutes,
           d.veg_type, d.jain_friendly, d.spice_level, d.allergens, d.rating,
           d.restaurant_id, r.name AS restaurant_name, r.is_open, r.lat AS r_lat,
           r.lng AS r_lng, r.open_hours, r.city AS r_city
    FROM cart_items c
    JOIN dishes d ON d.id = c.dish_id
    JOIN restaurants r ON r.id = d.restaurant_id
    WHERE c.user_id = ${user.id}
    ORDER BY c.id ASC
  `;

  if (!items.length) {
    return {
      items: [],
      restaurant: null,
      subtotal: 0,
      tax: 0,
      delivery_fee: 0,
      total: 0,
      eta_minutes: 0,
      over_2000: false,
      within_budget: true,
      budget_exceeded: false,
    };
  }

  const first = items[0] as any;
  const subtotal = items.reduce(
    (sum, it: any) => sum + Number(it.price) * Number(it.quantity),
    0
  );
  const tax = Math.round(subtotal * TAX_RATE);
  const delivery_fee =
    subtotal > 0 && subtotal < FREE_DELIVERY_ABOVE ? DELIVERY_FEE : 0;
  const total = subtotal + tax + delivery_fee;
  const maxPrep = Math.max(...items.map((i: any) => Number(i.prep_minutes)));
  const eta_minutes = computeEtaMinutes(
    maxPrep,
    Number(first.r_lat),
    Number(first.r_lng),
    user.lat,
    user.lng
  );

  return {
    items: items.map((i: any) => ({
      cart_item_id: i.id,
      dish_id: i.dish_id,
      name: i.name,
      price: Number(i.price),
      quantity: Number(i.quantity),
      line_total: Number(i.price) * Number(i.quantity),
      veg_type: i.veg_type,
      jain_friendly: i.jain_friendly,
      spice_level: i.spice_level,
      allergens: normalizeAllergens(i.allergens),
      prep_minutes: i.prep_minutes,
      restaurant_id: i.restaurant_id,
    })),
    restaurant: {
      id: first.restaurant_id,
      name: first.restaurant_name,
      is_open: first.is_open,
      open_hours: first.open_hours,
      city: first.r_city,
    },
    subtotal,
    tax,
    delivery_fee,
    total,
    eta_minutes,
    over_2000: total > 2000,
    within_budget: total <= user.budget,
    budget_exceeded: total > user.budget,
  };
}

export function cartHash(items: { dish_id: string; quantity: number }[]) {
  const norm = [...items]
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
    .map((i) => `${i.dish_id}:${i.quantity}`)
    .join("|");
  return crypto.createHash("sha256").update(norm).digest("hex");
}