import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { advanceOrderStatus } from "@/lib/orderSimulator";


export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;

  const rows = await sql`
    SELECT * FROM orders WHERE id = ${id} AND user_id = ${user.id} LIMIT 1
  `;
  if (!rows.length) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  await advanceOrderStatus(id);
  const fresh = await sql`SELECT * FROM orders WHERE id = ${id} LIMIT 1`;
  const items = await sql`SELECT * FROM order_items WHERE order_id = ${id}`;
  const events = await sql`
    SELECT * FROM order_events WHERE order_id = ${id} ORDER BY created_at ASC
  `;

  return NextResponse.json({ order: fresh[0], items, events });
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;

  const rows = await sql`
    SELECT * FROM orders WHERE id = ${id} AND user_id = ${user.id} LIMIT 1
  `;
  if (!rows.length) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  await advanceOrderStatus(id);
  const fresh = await sql`SELECT * FROM orders WHERE id = ${id} LIMIT 1`;
  const order = fresh[0] as any;
  if (order.status === "CANCELLED") {
    return NextResponse.json(
      { error: "Order already cancelled" },
      { status: 400 }
    );
  }
  if (order.status !== "PLACED" && order.status !== "ACCEPTED") {
    return NextResponse.json(
      { error: `Cannot cancel order in status ${order.status}` },
      { status: 400 }
    );
  }

  await sql`
    UPDATE orders SET status = 'CANCELLED', status_updated_at = NOW()
    WHERE id = ${id}
  `;
  await sql`
    INSERT INTO order_events (order_id, status) VALUES (${id}, 'CANCELLED')
  `;
  return NextResponse.json({ order: { ...order, status: "CANCELLED" } });
}
