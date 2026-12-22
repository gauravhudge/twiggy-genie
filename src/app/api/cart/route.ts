import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { dishAllowedForUser, getCartForUser } from "@/lib/commerce";


export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await getCartForUser(user));
}

export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const b = await req.json();
  const dishId = String(b.dish_id || "");
  const qty = Number(b.quantity ?? 1);
  if (!dishId || qty < 1) {
    return NextResponse.json(
      { error: "Invalid dish_id or quantity" },
      { status: 400 }
    );
  }

  const dRows = await sql`
    SELECT d.*, r.is_open FROM dishes d
    JOIN restaurants r ON r.id = d.restaurant_id
    WHERE d.id = ${dishId} LIMIT 1
  `;
  if (!dRows.length) {
    return NextResponse.json({ error: "Dish not found" }, { status: 404 });
  }
  const dish = dRows[0] as any;
  if (!dish.is_open) {
    return NextResponse.json(
      { error: "Restaurant is currently closed" },
      { status: 400 }
    );
  }

  const guard = dishAllowedForUser(dish, user);
  if (!guard.ok) {
    return NextResponse.json(
      { error: `Blocked by guardrail: ${guard.reasons.join(", ")}` },
      { status: 400 }
    );
  }

  const existingCart = await sql`
    SELECT d.restaurant_id FROM cart_items c
    JOIN dishes d ON d.id = c.dish_id
    WHERE c.user_id = ${user.id} LIMIT 1
  `;
  if (
    existingCart.length &&
    existingCart[0].restaurant_id !== dish.restaurant_id
  ) {
    return NextResponse.json(
      { error: "Cart contains items from another restaurant. Clear cart first." },
      { status: 400 }
    );
  }

  await sql`
    INSERT INTO cart_items (user_id, dish_id, quantity)
    VALUES (${user.id}, ${dishId}, ${qty})
    ON CONFLICT (user_id, dish_id)
    DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity
  `;
  return NextResponse.json(await getCartForUser(user));
}

export async function DELETE(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const dishId = url.searchParams.get("dish_id");
  if (dishId) {
    await sql`
      DELETE FROM cart_items WHERE user_id = ${user.id} AND dish_id = ${dishId}
    `;
  } else {
    await sql`DELETE FROM cart_items WHERE user_id = ${user.id}`;
  }
  return NextResponse.json(await getCartForUser(user));
}
