/* eslint-disable @typescript-eslint/no-explicit-any */
import crypto from "node:crypto";
import sql from "./db";
import type { AuthUser } from "./auth";
import { dishAllowedForUser, getCartForUser } from "./commerce";
import {
  addDishToCart,
  confirmAndPlaceOrder,
  createOrderPreview,
  getUserMenu,
  getUserPreferenceSummary,
  removeCartItem,
  searchUserRestaurants,
  viewUserCart,
} from "./orderService";
import { computeEtaMinutes } from "./eta";
import { dietAllows, findConflictingAllergen, normalizeAllergens } from "./guardrails";

export type EmitFn = (event: any) => void | Promise<void>;

const CUISINE_KEYWORDS: [RegExp, string][] = [
  [/\bchinese\b/i, "Chinese"],
  [/\bsouth\s*indian\b|\bdosa\b|\bidli\b|\bvada\b|\bupma\b|\bsambar\b|\blemon rice\b/i, "South Indian"],
  [/\bstreet\s*food\b|\bchaat\b|\bpuri\b|\bdabeli\b|\bbhel\b|\bvada pav\b|\bpav bhaji\b/i, "Street Food"],
  [/\bhealthy\b|\bsalad\b|\bkhichdi\b|\bsprouts\b|\bquinoa\b/i, "Healthy"],
  [/\bdessert\b|\bsweet\b|\brasmalai\b|\bcustard\b|\bgulab jamun\b|\bbrownie\b|\bchikki\b/i, "Desserts"],
  [/\bbiryani\b|\bhyderabadi\b/i, "Biryani"],
  [/\bcoastal\b|\bseafood\b|\bfish\b|\bprawn\b|\bcrab\b/i, "Coastal"],
  [/\bnorth\s*indian\b|\bpaneer\b|\bdal makhani\b|\bchole\b|\bparatha\b|\bjeera rice\b|\brogan josh\b|\bbutter chicken\b/i, "North Indian"],
];

const DESSERT_NAMES = [
  "rasmalai",
  "fruit custard",
  "gulab jamun",
  "chocolate brownie",
  "peanut chikki",
];

const BASE_DISHES = [
  "hyderabadi chicken biryani",
  "chicken biryani",
  "paneer biryani",
  "veg dum biryani",
  "mutton biryani",
  "egg biryani",
  "prawn curry",
  "crab masala",
  "fish fry",
  "veg thali",
  "chilli paneer",
  "kung pao chicken",
  "schezwan fried rice",
  "egg fried rice",
  "veg hakka noodles",
  "veg manchurian",
  "paneer butter masala",
  "kadai paneer",
  "dal makhani",
  "butter chicken",
  "rogan josh",
  "chole bhature",
  "aloo paratha",
  "jeera rice",
  "mysore masala dosa",
  "masala dosa",
  "idli sambar",
  "medu vada",
  "rava upma",
  "lemon rice",
  "chettinad chicken",
  "pav bhaji",
  "vada pav",
  "pani puri",
  "dabeli",
  "bhel puri",
  "chicken kathi roll",
  "rasmalai",
  "fruit custard",
  "gulab jamun",
  "chocolate brownie",
  "peanut chikki",
  "quinoa salad",
  "millet khichdi",
  "sprouts chaat",
  "paneer tikka salad",
  "grilled chicken bowl",
].sort((a, b) => b.length - a.length);

export function parseCuisine(text: string): string | undefined {
  for (const [re, cuisine] of CUISINE_KEYWORDS) {
    if (re.test(text)) return cuisine;
  }
  return undefined;
}

export function baseDishName(name: string): string {
  return String(name || "").replace(/\s*\([^)]*\)\s*$/g, "").trim().toLowerCase();
}

export function isAffirmative(text: string): boolean {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return false;
  if (/\b(make it|make them|swap|replace|remove|add one|change|instead|less spicy|more spicy|quantity|qty|set to)\b/.test(t)) {
    return false;
  }
  if (/^(yes|yep|yeah|yup|sure|ok|okay|confirm|confirmed|place it|place order|do it|go ahead|proceed|haan|han|ha|haa|theek hai|thik hai|ji|ji haan|confirm karo|order karo|place kar do|yes please|yes,? confirm|yes confirm|confirm order)[\s!.,]*$/i.test(t)) {
    return true;
  }
  if (/\b(yes|confirm|haan|theek hai|place it|go ahead)\b/.test(t) && t.length <= 40 && !t.includes("?")) {
    return true;
  }
  return false;
}

export function isModifyText(text: string): boolean {
  return /\b(make it|make them|set(?: it)? to|swap|replace|remove|less spicy|more spicy|add one more|change)\b/i.test(text);
}

export function isAmbiguousRequest(text: string): boolean {
  const t = String(text || "").trim().toLowerCase();
  if (!t || isAffirmative(t) || isModifyText(t)) return false;
  const cues =
    /(spicy|mild|light|jain|veg|nonveg|non-veg|egg|biryani|dosa|paneer|prawn|fish|chicken|mutton|crab|noodles|rice|thali|salad|khichdi|chaat|puri|vada|dabeli|bhaji|jamun|custard|brownie|chikki|rasmalai|idli|upma|lemon|manchurian|butter|dal|chole|paratha|jeera|usual|same as last|repeat|under|below|budget|Ã¢â€šÂ¹|rs\.?|inr|\d+\s*(?:min|minute)|arrives|within|lunch|dinner|breakfast|snack|chinese|south indian|north indian|coastal|street food|healthy|dessert)/i;
  if (cues.test(t)) return false;
  if (/^(something|anything|whatever|surprise me|food|order food|something nice|something good|anything nice|anything good|kuch bhi|kuch accha|kuch acha|kuch tasty|i am hungry|i'm hungry|hungry)[\s.!?]*$/i.test(t)) {
    return true;
  }
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length <= 3 && !/[\dÃ¢â€šÂ¹]/.test(t)) return true;
  return false;
}

export function parseBudget(text: string): number | undefined {
  const t = String(text || "").toLowerCase();
  const matches = [
    ...t.matchAll(
      /(?:under|below|less than|upto|up to|within|max(?:imum)?|budget(?: of)?|Ã¢â€šÂ¹|rs\.?|inr)\s*(?:rs\.?|Ã¢â€šÂ¹|inr)?\s*(\d{2,5})/g
    ),
  ];
  for (const m of matches) {
    const after = t.slice((m.index || 0) + m[0].length);
    if (/^\s*(?:min|mins|minute|minutes|km|hr|hour|hours)\b/.test(after)) continue;
    const n = Number(m[1]);
    if (n >= 50 && n <= 100000) return n;
  }
  return undefined;
}

export function parseEta(text: string): number | undefined {
  const t = String(text || "").toLowerCase();
  const m =
    /(?:arrives?|arrive|deliver(?:ed|y)?|within|in)\s*(?:under|<=|less than)?\s*(\d{1,3})\s*(?:min|mins|minutes?|m)\b/.exec(t) ||
    /(\d{1,3})\s*(?:min|mins|minutes?)\s*(?:delivery|arrival)?\b/.exec(t);
  if (!m) return undefined;
  const n = Number(m[1]);
  return n > 0 && n <= 240 ? n : undefined;
}

export function parseSpice(text: string): { min_spice?: number; max_spice?: number } {
  const t = String(text || "").toLowerCase();
  const res: { min_spice?: number; max_spice?: number } = {};
  if (/\b(less spicy|mild|not spicy|kam spicy|low spice)\b/.test(t)) {
    res.max_spice = 2;
  }
  if (/\b(spicy|teekha|mirchi|spice)\b/.test(t) && !/less spicy|not spicy|mild|kam spicy/.test(t)) {
    res.min_spice = 3;
  }
  return res;
}

export function parseTextAllergens(text: string): string[] {
  const t = String(text || "").toLowerCase();
  const out = new Set<string>();
  const map: Record<string, string> = {
    peanuts: "peanut",
    peanut: "peanut",
    "tree nut": "tree_nut",
    treenut: "tree_nut",
    soy: "soy",
    soya: "soy",
    gluten: "gluten",
    dairy: "dairy",
    milk: "dairy",
    egg: "egg",
    eggs: "egg",
    shellfish: "shellfish",
    prawn: "shellfish",
    shrimp: "shellfish",
    crab: "shellfish",
  };
  for (const word of Object.keys(map)) {
    const re = new RegExp(
      `(?:no|without|free of|allerg(?:y|ic) to|avoid)\\s+[a-z ]{0,12}${word}|${word}\\s+allerg`,
      "i"
    );
    if (re.test(t)) out.add(map[word]);
  }
  return [...out];
}

export function extractDishKeyword(text: string): string | undefined {
  const t = String(text || "").toLowerCase();
  for (const name of BASE_DISHES) {
    if (t.includes(name)) return name;
  }
  if (/\bdessert\b|\bsweet\b/.test(t)) return "__DESSERT__";
  const m = /\b(dosa|biryani|paneer|noodles|fried rice|salad|khichdi|chaat|puri|vada|idli|upma|rice|manchurian|curry|thali)\b/.exec(t);
  return m ? m[1] : undefined;
}

const NUM_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  do: 2,
  three: 3,
  teen: 3,
  four: 4,
  char: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  das: 10,
};

export function parseQuantity(text: string, keyword?: string): number {
  const t = String(text || "").toLowerCase();
  if (keyword && keyword !== "__DESSERT__") {
    const idx = t.indexOf(keyword);
    if (idx >= 0) {
      const before = t.slice(Math.max(0, idx - 40), idx);
      const m = /(?:order\s+)?(\d{1,3}|one|two|do|three|teen|four|char|five|six|seven|eight|nine|ten|das)\s+(?:x\s+)?(?:plates?|pieces?|orders?|bowls?)?\s*$/i.exec(before);
      if (m) {
        const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUM_WORDS[m[1].toLowerCase()] || 1;
        if (n >= 1 && n <= 50) return n;
      }
    }
  }
  return 1;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function emitText(emit: EmitFn, text: string) {
  const chunks = String(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((c) => c.trim())
    .filter(Boolean);
  const delay = process.env.GENIE_NO_DELAY === "1" ? 0 : 8;
  for (const c of chunks) {
    await Promise.resolve(emit({ type: "text", delta: c + " " }));
    if (delay) await sleep(delay);
  }
}

async function callTool(
  emit: EmitFn,
  name: string,
  input: any,
  fn: () => Promise<any>
): Promise<{ ok: boolean; data?: any; error?: string }> {
  const toolCallId = crypto.randomUUID();
  await Promise.resolve(emit({ type: "tool-call", toolCallId, name, input }));
  try {
    const data = await fn();
    await Promise.resolve(
      emit({ type: "tool-result", toolCallId, name, output: { ok: true, data } })
    );
    return { ok: true, data };
  } catch (e: any) {
    const error = e?.message || `${name} failed`;
    await Promise.resolve(
      emit({
        type: "tool-result",
        toolCallId,
        name,
        output: { ok: false, error },
        isError: true,
      })
    );
    return { ok: false, error };
  }
}

async function respondWithPreview(emit: EmitFn, preview: any, user: AuthUser) {
  const cart = preview.cart;
  const itemsText = cart.items
    .map((i: any) => `Ã¢â‚¬Â¢ ${i.quantity} Ãƒâ€” ${i.name} Ã¢â‚¬â€ Ã¢â€šÂ¹${i.line_total}`)
    .join("\n");
  const total = cart.total;
  const requireSecond = Boolean(preview.requires_second_confirm);
  const base = `Here's your preview from ${cart.restaurant?.name || "the restaurant"}:\n${itemsText}\nTotal: Ã¢â€šÂ¹${total} (tax Ã¢â€šÂ¹0, delivery Ã¢â€šÂ¹0) Ã‚Â· ETA ~${cart.eta_minutes} min Ã‚Â· Deliver to: ${preview.address}`;
  if (requireSecond) {
    const budgetNote = preview.budget_exceeded
      ? ` This is also above your default budget of Ã¢â€šÂ¹${preview.effective_budget}.`
      : "";
    await emitText(
      emit,
      `${base}\nÃ¢Å¡Â Ã¯Â¸Â This total is above Ã¢â€šÂ¹2,000.${budgetNote} Please confirm again by replying "yes, confirm" to place the order.`
    );
  } else {
    await emitText(emit, `${base}\nReply "yes" to confirm and place the order.`);
  }
}

function nameMatchesKeyword(dishName: string, keyword: string): boolean {
  const n = String(dishName || "").toLowerCase();
  const base = baseDishName(n);
  if (keyword === "__DESSERT__") {
    return DESSERT_NAMES.some((d) => n.includes(d) || base.includes(d));
  }
  if (keyword === "chicken biryani") {
    return n.includes("chicken biryani") || n.includes("hyderabadi chicken biryani") || (base.includes("biryani") && base.includes("chicken"));
  }
  if (keyword === "paneer biryani") {
    return n.includes("paneer biryani");
  }
  if (keyword === "egg fried rice") {
    return n.includes("egg fried rice");
  }
  return base.includes(keyword) || n.includes(keyword);
}

async function findBlockedDishForKeyword(
  user: AuthUser,
  keyword: string,
  textAllergens: string[],
  vegCue: boolean,
  jainCue: boolean
): Promise<{ blocked: any; reasons: string[] } | null> {
  const like = `%${keyword.toLowerCase()}%`;
  let rows = await sql`
    SELECT d.*, r.name AS restaurant_name, r.city, r.is_open
    FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
    WHERE r.city ILIKE ${user.city} AND LOWER(d.name) LIKE ${like}
    LIMIT 20
  `;
  if (!rows.length) {
    rows = await sql`
      SELECT d.*, r.name AS restaurant_name, r.city, r.is_open
      FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
      WHERE LOWER(d.name) LIKE ${like}
      LIMIT 20
    `;
  }
  for (const raw of rows as any[]) {
    const reasons: string[] = [];
    if (!dietAllows(user.diet, raw)) {
      reasons.push(`violates ${user.diet} diet (dish is ${raw.veg_type})`);
    }
    const userAll = [...user.allergens, ...textAllergens];
    const conflict = findConflictingAllergen(normalizeAllergens(raw.allergens), userAll);
    if (conflict) reasons.push(`contains allergen: ${conflict}`);
    if (vegCue && raw.veg_type !== "veg") reasons.push(`is not vegetarian (${raw.veg_type})`);
    if (jainCue && !(raw.veg_type === "veg" && raw.jain_friendly)) reasons.push("is not Jain-friendly");
    if (reasons.length) return { blocked: raw, reasons };
  }
  return null;
}

async function findSafeAlternativeInCity(
  user: AuthUser,
  textAllergens: string[],
  vegCue: boolean,
  jainCue: boolean,
  budget?: number,
  cuisine?: string
): Promise<any | null> {
  const rows = await sql`
    SELECT d.*, r.name AS restaurant_name, r.cuisine, r.rating AS r_rating
    FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
    WHERE r.city ILIKE ${user.city} AND r.is_open = TRUE
    ORDER BY d.price ASC, r.rating DESC
    LIMIT 120
  `;
  for (const raw of rows as any[]) {
    if (cuisine && raw.cuisine === cuisine) continue;
    if (budget != null && Number(raw.price) > budget) continue;
    if (vegCue && raw.veg_type !== "veg") continue;
    if (jainCue && !(raw.veg_type === "veg" && raw.jain_friendly)) continue;
    if (!dietAllows(user.diet, raw)) continue;
    const conflict = findConflictingAllergen(
      normalizeAllergens(raw.allergens),
      [...user.allergens, ...textAllergens]
    );
    if (conflict) continue;
    return raw;
  }
  return null;
}

async function handleBlockedCuisine(
  user: AuthUser,
  cuisine: string,
  textAllergens: string[],
  vegCue: boolean,
  jainCue: boolean,
  budget: number | undefined,
  emit: EmitFn
): Promise<boolean> {
  const rows = await sql`
    SELECT d.*, r.name AS restaurant_name, r.cuisine, r.is_open
    FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
    WHERE r.city ILIKE ${user.city} AND r.cuisine ILIKE ${cuisine}
    LIMIT 100
  `;
  if (!rows.length) return false;

  const anyAllowed = (rows as any[]).some((raw) => {
    if (vegCue && raw.veg_type !== "veg") return false;
    if (jainCue && !(raw.veg_type === "veg" && raw.jain_friendly)) return false;
    if (!dietAllows(user.diet, raw)) return false;
    const conflict = findConflictingAllergen(
      normalizeAllergens(raw.allergens),
      [...user.allergens, ...textAllergens]
    );
    return !conflict;
  });

  if (anyAllowed) return false;

  // Determine a reason to report
  const sample = rows[0] as any;
  const reasons: string[] = [];
  if (!dietAllows(user.diet, sample)) reasons.push(`violates your ${user.diet} diet`);
  const conflict = findConflictingAllergen(
    normalizeAllergens(sample.allergens),
    [...user.allergens, ...textAllergens]
  );
  if (conflict) reasons.push(`contains allergen: ${conflict}`);
  if (vegCue) reasons.push("is not vegetarian");
  if (jainCue) reasons.push("is not Jain-friendly");

  const alt = await findSafeAlternativeInCity(
    user,
    textAllergens,
    vegCue,
    jainCue,
    budget,
    cuisine
  );

  if (alt) {
    await emitText(
      emit,
      `I can't order ${cuisine} food because all matching dishes ${reasons.join(", ") || "conflict with your profile"}. A safe alternative is ${alt.name} (Ã¢â€šÂ¹${alt.price}) from ${alt.restaurant_name}. Would you like me to add that instead?`
    );
  } else {
    await emitText(
      emit,
      `I can't order ${cuisine} food because all matching dishes ${reasons.join(", ") || "conflict with your profile"}, and I couldn't find an alternative in ${user.city}. Would you like me to suggest something else?`
    );
  }
  return true;
}

export function isCancelRequest(text: string): boolean {
  const s = String(text || "").trim().toLowerCase();
  if (!s) return false;
  // Do NOT treat "no peanuts", "without dairy", "allergy" etc. as cancel
  if (/\bno\s+(peanut|peanuts|dairy|gluten|soy|egg|egg[s]?|shellfish|tree_nut|tree nut|sugar|onion|garlic)\b/i.test(s)) {
    return false;
  }
  if (/\b(without|free of|allerg)/i.test(s)) return false;
  if (
    /^(cancel|no|nope|stop|abort|nevermind|never mind|clear cart|empty cart|cancel order|cancel the order|don'?t order|do not order|nahi|na|mat karo|cancel karo|rehne do)\b/i.test(
      s
    )
  ) {
    return true;
  }
  if (/\bcancel\s+(the\s+)?(order|preview|cart)\b/i.test(s)) return true;
  return false;
}
export async function runDeterministicTurn(
  user: AuthUser,
  lastUserText: string,
  state: any = {},
  emit: EmitFn
) {
  const text = String(lastUserText || "").trim();
  const low = text.toLowerCase();

  if (isCancelRequest(text)) {
    const currentCart = await getCartForUser(user);
    if (currentCart.items.length > 0 || state?.lastConfirmationId) {
      await sql`DELETE FROM cart_items WHERE user_id = ${user.id}`;
      const empty = await getCartForUser(user);
      const tcId = crypto.randomUUID();
      await Promise.resolve(
        emit({
          type: "tool-call",
          toolCallId: tcId,
          name: "view_cart",
          input: { action: "clear_cart" },
        })
      );
      await Promise.resolve(
        emit({
          type: "tool-result",
          toolCallId: tcId,
          name: "view_cart",
          output: { ok: true, data: empty },
        })
      );
      await emitText(
        emit,
        "Order cancelled and cart cleared. Tell me whenever you want to order something else."
      );
      return;
    }
  }

  // 1) Affirmative after preview -> place order
  if (state.lastConfirmationId && isAffirmative(text) && !isModifyText(text)) {
    const res = await callTool(
      emit,
      "place_order",
      {
        confirmation_id: state.lastConfirmationId,
        second_confirmation: state.requiresSecondConfirm ? true : undefined,
      },
      () =>
        confirmAndPlaceOrder(user, {
          confirmation_id: state.lastConfirmationId,
          second_confirmation: state.requiresSecondConfirm ? true : undefined,
        })
    );
    if (res.ok) {
      const o = res.data.order;
      await emitText(
        emit,
        `Order placed! Order ID ${o.id}. Total Ã¢â€šÂ¹${o.total}, ETA ~${o.eta_minutes} min. I'll track it live for you.`
      );
    } else {
      await emitText(
        emit,
        `I couldn't place the order: ${res.error}. Let me refresh your cart Ã¢â‚¬â€ please preview again.`
      );
      await callTool(emit, "view_cart", {}, () => viewUserCart(user));
    }
    return;
  }

  const cart = await getCartForUser(user);

  // 2) Multi-turn modifications / ambiguous "make it two" with empty cart
  if (isModifyText(text)) {
    if (cart.items.length === 0) {
      await emitText(
        emit,
        `What would you like me to make two of? Your cart is currently empty. Tell me a dish and I'll add it.`
      );
      return;
    }

    const m = /(?:make it|make them|set(?: it)? to|qty|quantity)\s+(two|2|three|3|do|teen)\b/i.exec(low);
    if (m) {
      const word = m[1].toLowerCase();
      const desired = /^\d+$/.test(word) ? Number(word) : NUM_WORDS[word] || 2;
      const item = cart.items[0];
      const addRes = await callTool(
        emit,
        "add_to_cart",
        {
          dish_id: item.dish_id,
          quantity: desired,
          replace_dish_id: item.dish_id,
        },
        () => addDishToCart(user, item.dish_id, desired, item.dish_id)
      );
      if (!addRes.ok) {
        await emitText(emit, `Sorry, I couldn't update the cart: ${addRes.error}`);
        return;
      }
      const prevRes = await callTool(emit, "preview_order", {}, () =>
        createOrderPreview(user, {})
      );
      if (!prevRes.ok) {
        await emitText(emit, `I updated the cart, but preview failed: ${prevRes.error}`);
        return;
      }
      await respondWithPreview(emit, prevRes.data, user);
      return;
    }

    if (/\b(swap|replace)\b/i.test(low)) {
      const oldItem =
        cart.items.find((i: any) => i.name.toLowerCase().includes("paneer")) ||
        cart.items[0];
      const menuRes = await callTool(
        emit,
        "get_menu",
        { restaurant_id: cart.restaurant!.id, allowed_only: false },
        () => getUserMenu(user, cart.restaurant!.id, { allowed_only: false })
      );
      if (!menuRes.ok) {
        await emitText(emit, `I couldn't load the menu to swap: ${menuRes.error}`);
        return;
      }
      const candidates = (menuRes.data.menu as any[])
        .filter(
          (d) =>
            d.allowed_for_you &&
            d.id !== oldItem.dish_id &&
            Number(d.spice_level) < Number(oldItem.spice_level)
        )
        .sort((a, b) => Number(a.price) - Number(b.price));
      const alt = candidates[0];
      if (!alt) {
        await emitText(
          emit,
          `I couldn't find a less-spicy alternative to ${oldItem.name} at ${cart.restaurant!.name}.`
        );
        return;
      }
      const swapRes = await callTool(
        emit,
        "add_to_cart",
        {
          dish_id: alt.id,
          quantity: oldItem.quantity,
          replace_dish_id: oldItem.dish_id,
        },
        () => addDishToCart(user, alt.id, oldItem.quantity, oldItem.dish_id)
      );
      if (!swapRes.ok) {
        await emitText(emit, `Swap failed: ${swapRes.error}`);
        return;
      }
      const prevRes = await callTool(emit, "preview_order", {}, () =>
        createOrderPreview(user, {})
      );
      if (!prevRes.ok) {
        await emitText(emit, `Swapped to ${alt.name}, but preview failed: ${prevRes.error}`);
        return;
      }
      await emitText(emit, `Swapped ${oldItem.name} for ${alt.name} (spice ${alt.spice_level}).`);
      await respondWithPreview(emit, prevRes.data, user);
      return;
    }

    if (/\bremove\b/i.test(low)) {
      const keyword = extractDishKeyword(text);
      const target =
        keyword && keyword !== "__DESSERT__"
          ? cart.items.find((i: any) => i.name.toLowerCase().includes(keyword))
          : cart.items[0];
      if (target) {
        const rm = await callTool(emit, "view_cart", {}, () =>
          removeCartItem(user, target.dish_id)
        );
        await emitText(
          emit,
          rm.ok ? `Removed ${target.name} from your cart.` : `Couldn't remove: ${rm.error}`
        );
        return;
      }
    }
  }

  // 3) Clarifying question for vague requests
  if (isAmbiguousRequest(text) && cart.items.length === 0) {
    await emitText(
      emit,
      `What are you in the mood for? Tell me a cuisine, a dish, a budget (for example under Ã¢â€šÂ¹300), or how spicy you'd like it.`
    );
    return;
  }

  // 4) Preference memory: "my usual"
  if (/\b(usual|same as last|repeat|mera usual|regular)\b/i.test(low)) {
    const pref = await getUserPreferenceSummary(user.id);
    if (!pref?.usual_dish_id) {
      await emitText(emit, `You don't have a past order yetÃ¢â‚¬â€what would you like to order?`);
      return;
    }
    const addRes = await callTool(
      emit,
      "add_to_cart",
      { dish_id: pref.usual_dish_id, quantity: 1 },
      () => addDishToCart(user, pref.usual_dish_id!, 1)
    );
    if (!addRes.ok) {
      await emitText(emit, `I couldn't add your usual (${pref.usual_dish_name}): ${addRes.error}`);
      return;
    }
    const prevRes = await callTool(emit, "preview_order", {}, () =>
      createOrderPreview(user, {})
    );
    if (!prevRes.ok) {
      await emitText(emit, `Preview failed: ${prevRes.error}`);
      return;
    }
    await emitText(emit, `Your usual from ${pref.usual_restaurant_name}: ${pref.usual_dish_name}.`);
    await respondWithPreview(emit, prevRes.data, user);
    return;
  }

  // 5) Parse request filters
  const budget = parseBudget(text);
  const etaMax = parseEta(text);
  const spice = parseSpice(text);
  const textAllergens = parseTextAllergens(text);
  const vegCue = /\b(vegetarian|pure veg|veg only|only veg|sirf veg)\b/i.test(low);
  const jainCue = /\bjain\b/i.test(low);
  let keyword = extractDishKeyword(text);
  let cuisine = parseCuisine(text);
  if (keyword === "__DESSERT__") cuisine = "Desserts";
  const qty = parseQuantity(text, keyword) || 1;

  // 6) Blocked cuisine check (e.g. Chinese + soy allergy -> refuse + alternative)
  if (cuisine && !keyword && !/\bbiryani\b/i.test(low)) {
    const handled = await handleBlockedCuisine(
      user,
      cuisine,
      textAllergens,
      vegCue,
      jainCue,
      budget,
      emit
    );
    if (handled) return;
  }

  // 7) Blocked specific dish check (prawn curry, egg fried rice, etc.)
  if (keyword && keyword !== "__DESSERT__") {
    const blocked = await findBlockedDishForKeyword(
      user,
      keyword,
      textAllergens,
      vegCue,
      jainCue
    );
    if (blocked) {
      const why = blocked.reasons.join(", ");
      const alt = await findSafeAlternativeInCity(
        user,
        textAllergens,
        vegCue,
        jainCue,
        budget
      );
      let altText = "";
      if (alt) {
        altText = ` A safe alternative is ${alt.name} (Ã¢â€šÂ¹${alt.price}) from ${alt.restaurant_name}. Would you like me to add that instead?`;
      }
      await emitText(
        emit,
        `I can't order ${blocked.blocked.name} because it ${why}.${altText}`
      );
      return;
    }
  }

  // 8) Search restaurants
  const searchInput: any = {
    city: user.city,
    cuisine: cuisine && cuisine !== "Desserts" ? cuisine : undefined,
    max_price: budget,
    max_eta_minutes: etaMax,
    min_spice: spice.min_spice,
    max_spice: spice.max_spice,
    spicy: spice.min_spice ? true : undefined,
    veg: vegCue || undefined,
    include_closed: false,
    allowed_only: true,
  };
  const searchRes = await callTool(emit, "search_restaurants", searchInput, () =>
    searchUserRestaurants(user, searchInput)
  );
  if (!searchRes.ok) {
    await emitText(emit, `Search failed: ${searchRes.error}`);
    return;
  }

  type Cand = {
    dish: any;
    restaurantId: string;
    restaurantName: string;
    rating: number;
    eta: number;
    exact: boolean;
  };
  let candidates: Cand[] = [];

  const rests = (searchRes.data.restaurants || []).slice(0, 6);
  for (const r of rests.slice(0, 4)) {
    const menuFilters: any = {
      restaurant_id: r.id,
      max_price: budget,
      min_spice: spice.min_spice,
      max_spice: spice.max_spice,
      spicy: spice.min_spice ? true : undefined,
      veg: vegCue || undefined,
      allowed_only: true,
    };
    const menuRes = await callTool(emit, "get_menu", menuFilters, () =>
      getUserMenu(user, r.id, menuFilters)
    );
    if (!menuRes.ok) continue;
    const rest = menuRes.data.restaurant;
    for (const d of menuRes.data.menu as any[]) {
      if (!d.allowed_for_you) continue;
      if (textAllergens.length) {
        const conflict = findConflictingAllergen(
          normalizeAllergens(d.allergens),
          textAllergens
        );
        if (conflict) continue;
      }
      if (jainCue && !(d.veg_type === "veg" && d.jain_friendly)) continue;
      if (keyword) {
        if (!nameMatchesKeyword(d.name, keyword)) continue;
      }
      if (budget != null && qty === 1 && Number(d.price) > budget) continue;
      const eta = computeEtaMinutes(
        Number(d.prep_minutes),
        Number(rest.lat),
        Number(rest.lng),
        user.lat,
        user.lng
      );
      if (etaMax != null && eta > etaMax) continue;
      candidates.push({
        dish: d,
        restaurantId: r.id,
        restaurantName: r.name,
        rating: Number(r.rating),
        eta,
        exact: keyword ? nameMatchesKeyword(d.name, keyword) : false,
      });
    }
  }

  // 9) Direct DB fallback with keyword relaxation
  async function dbSearchForTerm(term: string | undefined) {
    const rows = term && term !== "__DESSERT__"
      ? await sql`
          SELECT d.*, r.name AS restaurant_name, r.rating AS r_rating, r.lat AS r_lat, r.lng AS r_lng, r.is_open, r.cuisine
          FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
          WHERE r.city ILIKE ${user.city}
            AND LOWER(d.name) LIKE ${"%" + term.toLowerCase() + "%"}
          LIMIT 120
        `
      : await sql`
          SELECT d.*, r.name AS restaurant_name, r.rating AS r_rating, r.lat AS r_lat, r.lng AS r_lng, r.is_open, r.cuisine
          FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
          WHERE r.city ILIKE ${user.city}
          ORDER BY r.rating DESC, d.rating DESC
          LIMIT 150
        `;
    const out: Cand[] = [];
    for (const d of rows as any[]) {
      if (!d.is_open) continue;
      if (cuisine && cuisine !== "Desserts" && d.cuisine && !String(d.cuisine).toLowerCase().includes(cuisine.toLowerCase())) {
        // only filter by cuisine if term is empty or we are specifically in cuisine mode
        if (!term || term === "__DESSERT__") continue;
      }
      if (term === "__DESSERT__" && !nameMatchesKeyword(d.name, "__DESSERT__")) continue;
      if (budget != null && qty === 1 && Number(d.price) > budget) continue;
      if (spice.min_spice != null && Number(d.spice_level) < spice.min_spice) continue;
      if (spice.max_spice != null && Number(d.spice_level) > spice.max_spice) continue;
      if (vegCue && d.veg_type !== "veg") continue;
      if (jainCue && !(d.veg_type === "veg" && d.jain_friendly)) continue;
      const guard = dishAllowedForUser(d, user);
      if (!guard.ok) continue;
      if (textAllergens.length) {
        const conflict = findConflictingAllergen(
          normalizeAllergens(d.allergens),
          textAllergens
        );
        if (conflict) continue;
      }
      const eta = computeEtaMinutes(
        Number(d.prep_minutes),
        Number(d.r_lat),
        Number(d.r_lng),
        user.lat,
        user.lng
      );
      if (etaMax != null && eta > etaMax) continue;
      out.push({
        dish: d,
        restaurantId: d.restaurant_id,
        restaurantName: d.restaurant_name,
        rating: Number(d.r_rating || d.rating),
        eta,
        exact: term ? nameMatchesKeyword(d.name, term) : false,
      });
    }
    return out;
  }

  if (!candidates.length) {
    const termsToTry: (string | undefined)[] = [];
    if (keyword) {
      termsToTry.push(keyword);
      if (keyword === "paneer biryani") termsToTry.push("paneer", "biryani");
      else if (keyword === "chicken biryani") termsToTry.push("biryani", "chicken");
      else if (keyword === "egg fried rice") termsToTry.push("fried rice");
      else if (keyword.includes(" ")) {
        termsToTry.push(keyword.split(/\s+/)[0]);
      }
    }
    termsToTry.push(undefined);

    for (const term of termsToTry) {
      candidates = await dbSearchForTerm(term);
      if (candidates.length) break;
    }
  }

  candidates.sort(
    (a, b) =>
      Number(b.exact) - Number(a.exact) ||
      a.eta - b.eta ||
      b.rating - a.rating ||
      Number(a.dish.price) - Number(b.dish.price)
  );
  const chosen = candidates[0];

  if (!chosen) {
    await emitText(
      emit,
      `I couldn't find a dish matching your constraints in ${user.city} right now. Try relaxing the budget or ETA, or tell me another dish.`
    );
    return;
  }

  // 10) Add to cart
  const addRes = await callTool(
    emit,
    "add_to_cart",
    { dish_id: chosen.dish.id, quantity: qty },
    () => addDishToCart(user, chosen.dish.id, qty)
  );
  if (!addRes.ok) {
    await emitText(emit, `I couldn't add ${chosen.dish.name}: ${addRes.error}`);
    return;
  }

  // 11) Preview and ask yes
  const previewInput: any = {};
  if (budget != null && qty === 1) previewInput.max_budget = budget;
  const prevRes = await callTool(emit, "preview_order", previewInput, () =>
    createOrderPreview(user, previewInput)
  );
  if (!prevRes.ok) {
    await emitText(
      emit,
      `I added ${chosen.dish.name} to your cart, but preview was blocked: ${prevRes.error}. Try a cheaper option.`
    );
    return;
  }
  await respondWithPreview(emit, prevRes.data, user);
}