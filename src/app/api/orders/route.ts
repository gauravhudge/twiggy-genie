import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { confirmAndPlaceOrder } from "@/lib/orderService";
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
  try {
    const body = await req.json().catch(() => ({}));
    const result = await confirmAndPlaceOrder(user, body);
    return NextResponse.json(result);
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Order failed" }, { status: 400 });
  }
}