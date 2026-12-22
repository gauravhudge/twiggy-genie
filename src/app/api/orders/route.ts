import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { cartHash, dishAllowedForUser, getCartForUser } from "@/lib/commerce";
import { advanceOrderStatus } from "@/lib/orderSimulator";


export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const rows = await sql`
    SELECT * FROM orders WHERE user_id = ${user.id}
    ORDER BY created_at DESC LIMIT 20
  `;
  const out = [];
  for (const r of rows as any[]) {
    await advanceOrderStatus(r.id);
    const fresh = await sql`SELECT * FROM orders WHERE id = ${r.id} LIMIT 1`;
    out.push(fresh[0]);
  }
  return NextResponse.json({ orders: out });
}

export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const confirmationId = String(body.confirmation_id || "");
  const secondConfirm = Boolean(body.second_confirmation);

  if (!confirmationId) {
    return NextResponse.json(
      { error: "confirmation_id is required" },
      { status: 400 }
    );
  }

  const confRows = await sql`
    SELECT * FROM confirmations
    WHERE id = ${confirmationId} AND user_id = ${user.id}
    LIMIT 1
  `;
  if (!confRows.length) {
    return NextResponse.json(
      { error: "Invalid confirmation_id" },
      { status: 400 }
    );
  }
  const conf = confRows[0] as any;
  if (conf.used) {
    return NextResponse.json(
      { error: "Confirmation already used" },
      { status: 400 }
    );
  }
  if (new Date(conf.expires_at).getTime() < Date.now()) {
    return NextResponse.json(
      { error: "Confirmation expired" },
      { status: 400 }
    );
  }

  const cart = await getCartForUser(user);
  if (!cart.items.length || !cart.restaurant) {
    return NextResponse.json({ error: "Cart is empty" }, { status: 400 });
  }
  if (!cart.restaurant.is_open) {
    return NextResponse.json({ error: "Restaurant is closed" }, { status: 400 });
  }
  if (cartHash(cart.items) !== conf.cart_hash) {
    return NextResponse.json(
      { error: "Cart changed after preview. Preview again." },
      { status: 400 }
    );
  }
  if (cart.total > 2000 && !secondConfirm) {
    return NextResponse.json(
      { error: "Order above ₹2000 requires second_confirmation: true" },
      { status: 400 }
    );
  }
  for (const it of cart.items) {
    const guard = dishAllowedForUser(it, user);
    if (!guard.ok) {
      return NextResponse.json(
        { error: `Guardrail violation: ${guard.reasons.join(", ")}` },
        { status: 400 }
      );
    }
  }

  await sql`UPDATE confirmations SET used = TRUE WHERE id = ${confirmationId}`;

  const address = String(body.address || user.address || `${user.city} Central`);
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

  return NextResponse.json({ order, items: cart.items });
}
