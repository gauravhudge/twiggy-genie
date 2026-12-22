import crypto from "node:crypto";
import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { cartHash, dishAllowedForUser, getCartForUser } from "@/lib/commerce";


export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));

  const cart = await getCartForUser(user);
  if (!cart.items.length || !cart.restaurant) {
    return NextResponse.json({ error: "Cart is empty" }, { status: 400 });
  }
  if (!cart.restaurant.is_open) {
    return NextResponse.json({ error: "Restaurant is closed" }, { status: 400 });
  }

  for (const it of cart.items) {
    const guard = dishAllowedForUser(it, user);
    if (!guard.ok) {
      return NextResponse.json(
        {
          error: `Guardrail violation: ${it.name} (${guard.reasons.join(", ")})`,
        },
        { status: 400 }
      );
    }
  }

  const effectiveBudget = Math.min(
    user.budget,
    body.max_budget ? Number(body.max_budget) : user.budget
  );
  if (cart.total > effectiveBudget) {
    return NextResponse.json(
      {
        error: `Order total ₹${cart.total} exceeds budget ₹${effectiveBudget}`,
      },
      { status: 400 }
    );
  }

  const confirmationId = crypto.randomUUID();
  const hash = cartHash(cart.items);
  const requiresSecond = cart.total > 2000;
  const address = String(
    body.address || user.address || `${user.city} Central`
  );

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

  return NextResponse.json({
    confirmation_id: confirmationId,
    requires_second_confirm: requiresSecond,
    expires_in_minutes: 10,
    address,
    cart,
  });
}
