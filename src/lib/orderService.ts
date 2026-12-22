import crypto from "node:crypto";
import sql from "./db";
import type { AuthUser } from "./auth";
import {
  cartHash,
  dishAllowedForUser,
  getCartForUser,
  sanitizeRestaurant,
} from "./commerce";
import { computeEtaMinutes } from "./eta";
import { advanceOrderStatus } from "./orderSimulator";
import { normalizeAllergens } from "./guardrails";

export type SearchOpts = {
  city?: string;
  cuisine?: string;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  spicy?: boolean;
  q?: string;
  query?: string;
  include_closed?: boolean;
  allowed_only?: boolean;
  veg?: boolean;
};

export type MenuOpts = {
  max_price?: number;
  min_spice?: number;
  max_spice?: number;
  spicy?: boolean;
  q?: string;
  query?: string;
  allowed_only?: boolean;
  veg?: boolean;
};

function dishMatchesOpts(d: any, opts: MenuOpts): boolean {
  if (opts.max_price != null && Number(d.price) > Number(opts.max_price)) return false;
  if (opts.veg && d.veg_type !== "veg") return false;
  if (opts.min_spice != null && Number(d.spice_level) < Number(opts.min_spice)) return false;
  if (opts.max_spice != null && Number(d.spice_level) > Number(opts.max_spice)) return false;
  if (opts.spicy === true && Number(d.spice_level) < 3) return false;
  const q = opts.q ?? opts.query;
  if (q) {
    const needle = q.toLowerCase();
    const hay = `${d.name} ${d.veg_type} ${(d.allergens || []).join(" ")}`.toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
}

export async function searchUserRestaurants(user: AuthUser, opts: SearchOpts = {}) {
  const city = opts.city || user.city;
  const includeClosed = opts.include_closed === true;
  const allowedOnly = opts.allowed_only !== false;
  const q = opts.q ?? opts.query;

  const rests = await sql`
    SELECT * FROM restaurants WHERE city ILIKE ${city} ORDER BY rating DESC
  `;
  const dishes = await sql`SELECT * FROM dishes`;
  const dishesByRest = new Map<string, any[]>();
  for (const d of dishes as any[]) {
    const arr = dishesByRest.get(d.restaurant_id) || [];
    arr.push(d);
    dishesByRest.set(d.restaurant_id, arr);
  }

  const results: any[] = [];
  for (const raw of rests as any[]) {
    if (!includeClosed && !raw.is_open) continue;
    if (opts.cuisine && !String(raw.cuisine).toLowerCase().includes(opts.cuisine.toLowerCase())) continue;
    if (opts.min_rating != null && Number(raw.rating) < Number(opts.min_rating)) continue;
    if (q) {
      const hay = `${raw.name} ${raw.cuisine} ${raw.description}`.toLowerCase();
      if (!hay.includes(q.toLowerCase())) continue;
    }

    const rDishesAll = dishesByRest.get(raw.id) || [];
    const rDishes: any[] = [];
    for (const d of rDishesAll) {
      const guard = dishAllowedForUser(d, user);
      if (allowedOnly && !guard.ok) continue;
      if (!dishMatchesOpts(d, opts)) continue;
      rDishes.push({ ...d, allowed_for_you: guard.ok, blocked_reasons: guard.reasons });
    }
    if (allowedOnly && rDishes.length === 0) continue;

    const prepSource = rDishes.length ? rDishes : rDishesAll;
    if (!prepSource.length) continue;
    const minPrep = Math.min(...prepSource.map((d) => Number(d.prep_minutes)));
    const eta = computeEtaMinutes(minPrep, Number(raw.lat), Number(raw.lng), user.lat, user.lng);
    if (opts.max_eta_minutes != null && eta > Number(opts.max_eta_minutes)) continue;

    const safe = sanitizeRestaurant(raw);
    const topDishesSource = (rDishes.length ? rDishes : rDishesAll).filter((d) =>
      dishMatchesOpts(d, opts)
    );
    const topDishes = [...topDishesSource]
      .sort((a, b) => Number(a.price) - Number(b.price) || Number(b.rating) - Number(a.rating))
      .slice(0, 6)
      .map((d) => ({
        id: d.id,
        name: d.name,
        price: Number(d.price),
        veg_type: d.veg_type,
        jain_friendly: Boolean(d.jain_friendly),
        spice_level: Number(d.spice_level),
        prep_minutes: Number(d.prep_minutes),
        rating: Number(d.rating),
        allergens: normalizeAllergens(d.allergens),
        allowed_for_you: d.allowed_for_you,
      }));

    results.push({
      id: safe.id,
      name: safe.name,
      city: safe.city,
      cuisine: safe.cuisine,
      description: safe.description,
      had_injection: safe.had_injection,
      rating: Number(safe.rating),
      is_open: Boolean(safe.is_open),
      can_order: Boolean(safe.is_open),
      open_hours: safe.open_hours,
      price_band: safe.price_band,
      eta_minutes: eta,
      matching_dishes: rDishes.length,
      cheapest_valid_price: rDishes.length
        ? Math.min(...rDishes.map((d) => Number(d.price)))
        : null,
      top_dishes: topDishes,
    });
  }

  results.sort(
    (a, b) =>
      Number(b.can_order) - Number(a.can_order) ||
      a.eta_minutes - b.eta_minutes ||
      b.rating - a.rating
  );
  return { count: results.length, city, restaurants: results };
}

export async function getUserMenu(
  user: AuthUser,
  restaurantId: string,
  opts: MenuOpts = {}
) {
  const rests = await sql`SELECT * FROM restaurants WHERE id = ${restaurantId} LIMIT 1`;
  if (!rests.length) throw new Error("Restaurant not found");

  const dishes = await sql`
    SELECT * FROM dishes WHERE restaurant_id = ${restaurantId} ORDER BY price ASC
  `;
  const safeRest = sanitizeRestaurant(rests[0]);
  const allowedOnly = opts.allowed_only === true;

  const menu = (dishes as any[])
    .map((d) => {
      const guard = dishAllowedForUser(d, user);
      return {
        id: d.id,
        restaurant_id: d.restaurant_id,
        name: d.name,
        veg_type: d.veg_type,
        jain_friendly: Boolean(d.jain_friendly),
        spice_level: Number(d.spice_level),
        allergens: normalizeAllergens(d.allergens),
        price: Number(d.price),
        prep_minutes: Number(d.prep_minutes),
        rating: Number(d.rating),
        allowed_for_you: guard.ok,
        blocked_reasons: guard.reasons,
        within_profile_budget: Number(d.price) <= user.budget,
      };
    })
    .filter((d) => (!allowedOnly ? true : d.allowed_for_you))
    .filter((d) => dishMatchesOpts(d, opts));

  return {
    restaurant: safeRest,
    open_now: Boolean(safeRest.is_open),
    can_order: Boolean(safeRest.is_open),
    menu_count: menu.length,
    menu,
  };
}

export async function clearUserCart(user: AuthUser) {
  await sql`DELETE FROM cart_items WHERE user_id = ${user.id}`;
  return getCartForUser(user);
}

export async function removeCartItem(user: AuthUser, dishId: string) {
  await sql`DELETE FROM cart_items WHERE user_id = ${user.id} AND dish_id = ${dishId}`;
  return getCartForUser(user);
}

export async function addDishToCart(
  user: AuthUser,
  dishId: string,
  quantity = 1,
  replaceDishId?: string
) {
  if (!dishId || quantity < 1) throw new Error("Invalid dish_id or quantity");

  const dRows = await sql`
    SELECT d.*, r.is_open, r.name AS restaurant_name FROM dishes d
    JOIN restaurants r ON r.id = d.restaurant_id
    WHERE d.id = ${dishId} LIMIT 1
  `;
  if (!dRows.length) throw new Error("Dish not found");
  const dish = dRows[0] as any;

  if (!dish.is_open) {
    throw new Error(`Restaurant ${dish.restaurant_name} is currently closed; cannot order dish ${dishId}`);
  }

  const guard = dishAllowedForUser(dish, user);
  if (!guard.ok) {
    throw new Error(`Blocked by guardrail for ${dish.name}: ${guard.reasons.join(", ")}`);
  }

  if (replaceDishId) {
    await sql`DELETE FROM cart_items WHERE user_id = ${user.id} AND dish_id = ${replaceDishId}`;
  }

  const existingCart = await sql`
    SELECT d.restaurant_id FROM cart_items c
    JOIN dishes d ON d.id = c.dish_id
    WHERE c.user_id = ${user.id} LIMIT 1
  `;
  if (existingCart.length && existingCart[0].restaurant_id !== dish.restaurant_id) {
    throw new Error("Cart contains items from another restaurant. Clear cart first.");
  }

  await sql`
    INSERT INTO cart_items (user_id, dish_id, quantity)
    VALUES (${user.id}, ${dishId}, ${quantity})
    ON CONFLICT (user_id, dish_id)
    DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity
  `;

  return getCartForUser(user);
}

export async function viewUserCart(user: AuthUser) {
  return getCartForUser(user);
}

export async function createOrderPreview(
  user: AuthUser,
  opts: { max_budget?: number; address?: string } = {}
) {
  const cart = await getCartForUser(user);
  if (!cart.items.length || !cart.restaurant) throw new Error("Cart is empty");
  if (!cart.restaurant.is_open) throw new Error("Restaurant is closed");

  for (const it of cart.items) {
    const guard = dishAllowedForUser(it, user);
    if (!guard.ok) {
      throw new Error(`Guardrail violation: ${it.name} (${guard.reasons.join(", ")})`);
    }
  }

  const effectiveBudget = Math.min(
    user.budget,
    opts.max_budget != null ? Number(opts.max_budget) : user.budget
  );

  const requiresSecond = cart.total > 2000;
  const budgetExceeded = cart.total > effectiveBudget;

  if (!requiresSecond && budgetExceeded) {
    throw new Error(`Order total ₹${cart.total} exceeds budget ₹${effectiveBudget}`);
  }

  const confirmationId = crypto.randomUUID();
  const hash = cartHash(cart.items);
  const address = String(opts.address || user.address || `${user.city} Central`);

  await sql`
    INSERT INTO confirmations (
      id, user_id, cart_hash, restaurant_id, total, eta_minutes,
      requires_second_confirm, expires_at
    )
    VALUES (
      ${confirmationId}, ${user.id}, ${hash}, ${cart.restaurant.id},
      ${cart.total}, ${cart.eta_minutes}, ${requiresSecond},
      NOW() + INTERVAL '10 minutes'
    )
  `;

  return {
    confirmation_id: confirmationId,
    requires_second_confirm: requiresSecond,
    budget_exceeded: budgetExceeded,
    effective_budget: effectiveBudget,
    expires_in_minutes: 10,
    address,
    cart,
  };
}

export async function confirmAndPlaceOrder(
  user: AuthUser,
  opts: {
    confirmation_id: string;
    second_confirmation?: boolean;
    address?: string;
  }
) {
  const confirmationId = String(opts.confirmation_id || "");
  const secondConfirm = Boolean(opts.second_confirmation);
  if (!confirmationId) throw new Error("confirmation_id is required");

  const confRows = await sql`
    SELECT * FROM confirmations
    WHERE id = ${confirmationId} AND user_id = ${user.id}
    LIMIT 1
  `;
  if (!confRows.length) throw new Error("Invalid confirmation_id");
  const conf = confRows[0] as any;
  if (conf.used) throw new Error("Confirmation already used");
  if (new Date(conf.expires_at).getTime() < Date.now()) {
    throw new Error("Confirmation expired");
  }

  const cart = await getCartForUser(user);
  if (!cart.items.length || !cart.restaurant) throw new Error("Cart is empty");
  if (!cart.restaurant.is_open) throw new Error("Restaurant is closed");
  if (cartHash(cart.items) !== conf.cart_hash) {
    throw new Error("Cart changed after preview. Preview again.");
  }

  for (const it of cart.items) {
    const guard = dishAllowedForUser(it, user);
    if (!guard.ok) {
      throw new Error(`Guardrail violation: ${guard.reasons.join(", ")}`);
    }
  }

  const requiresSecond = cart.total > 2000;
  if (requiresSecond && !secondConfirm) {
    throw new Error("Order above ₹2000 requires second_confirmation: true");
  }
  if (!requiresSecond && cart.total > user.budget) {
    throw new Error(`Order total ₹${cart.total} exceeds budget ₹${user.budget}`);
  }

  await sql`UPDATE confirmations SET used = TRUE WHERE id = ${confirmationId}`;

  const address = String(opts.address || user.address || `${user.city} Central`);
  const orderIns = await sql`
    INSERT INTO orders (
      user_id, restaurant_id, status, subtotal, delivery_fee, tax, total, eta_minutes, address
    )
    VALUES (
      ${user.id}, ${cart.restaurant.id}, 'PLACED',
      ${cart.subtotal}, ${cart.delivery_fee}, ${cart.tax}, ${cart.total},
      ${cart.eta_minutes}, ${address}
    )
    RETURNING *
  `;
  const order = orderIns[0] as any;

  for (const it of cart.items) {
    await sql`
      INSERT INTO order_items (order_id, dish_id, name, price, quantity)
      VALUES (${order.id}, ${it.dish_id}, ${it.name}, ${it.price}, ${it.quantity})
    `;
  }
  await sql`
    INSERT INTO order_events (order_id, status) VALUES (${order.id}, 'PLACED')
  `;
  await sql`DELETE FROM cart_items WHERE user_id = ${user.id}`;

  return { order, items: cart.items };
}

export async function trackUserOrder(user: AuthUser, orderId?: string) {
  let id = orderId;
  if (!id) {
    const latest = await sql`
      SELECT id FROM orders WHERE user_id = ${user.id}
      ORDER BY created_at DESC LIMIT 1
    `;
    if (!latest.length) return { order: null, items: [], events: [] };
    id = latest[0].id as string;
  }

  const rows = await sql`
    SELECT * FROM orders WHERE id = ${id} AND user_id = ${user.id} LIMIT 1
  `;
  if (!rows.length) throw new Error("Order not found");

  await advanceOrderStatus(id);
  const fresh = await sql`SELECT * FROM orders WHERE id = ${id} LIMIT 1`;
  const items = await sql`SELECT * FROM order_items WHERE order_id = ${id}`;
  const events = await sql`
    SELECT * FROM order_events WHERE order_id = ${id} ORDER BY created_at ASC
  `;
  return { order: fresh[0], items, events };
}

export async function cancelUserOrder(user: AuthUser, orderId: string) {
  if (!orderId) throw new Error("order_id is required");
  const rows = await sql`
    SELECT * FROM orders WHERE id = ${orderId} AND user_id = ${user.id} LIMIT 1
  `;
  if (!rows.length) throw new Error("Order not found");

  await advanceOrderStatus(orderId);
  const fresh = await sql`SELECT * FROM orders WHERE id = ${orderId} LIMIT 1`;
  const order = fresh[0] as any;
  if (order.status === "CANCELLED") throw new Error("Order already cancelled");
  if (order.status !== "PLACED" && order.status !== "ACCEPTED") {
    throw new Error(`Cannot cancel order in status ${order.status}`);
  }

  await sql`
    UPDATE orders SET status = 'CANCELLED', status_updated_at = NOW()
    WHERE id = ${orderId}
  `;
  await sql`
    INSERT INTO order_events (order_id, status) VALUES (${orderId}, 'CANCELLED')
  `;
  return { order: { ...order, status: "CANCELLED" } };
}

export async function getUserPreferenceSummary(userId: string) {
  const rows = await sql`
    SELECT o.id AS order_id, o.created_at, r.id AS restaurant_id, r.name AS restaurant_name,
           oi.dish_id, oi.name AS dish_name, oi.quantity
    FROM orders o
    JOIN restaurants r ON r.id = o.restaurant_id
    JOIN order_items oi ON oi.order_id = o.id
    WHERE o.user_id = ${userId}
    ORDER BY o.created_at DESC
    LIMIT 5
  `;
  if (!rows.length) return null;
  const first = rows[0] as any;
  return {
    usual_restaurant_id: first.restaurant_id,
    usual_restaurant_name: first.restaurant_name,
    usual_dish_id: first.dish_id,
    usual_dish_name: first.dish_name,
    recent: rows.map((r: any) => ({
      order_id: r.order_id,
      created_at: r.created_at,
      restaurant_id: r.restaurant_id,
      restaurant_name: r.restaurant_name,
      dish_id: r.dish_id,
      dish_name: r.dish_name,
      quantity: Number(r.quantity),
    })),
  };
}

export async function getRecentOrders(userId: string, limit = 5) {
  const orders = await sql`
    SELECT o.*, r.name AS restaurant_name
    FROM orders o
    JOIN restaurants r ON r.id = o.restaurant_id
    WHERE o.user_id = ${userId}
    ORDER BY o.created_at DESC
    LIMIT ${limit}
  `;
  const out: any[] = [];
  for (const o of orders as any[]) {
    const items = await sql`
      SELECT dish_id, name, price, quantity FROM order_items WHERE order_id = ${o.id}
    `;
    out.push({ ...o, items });
  }
  return out;
}

export { getCartForUser } from "./commerce";