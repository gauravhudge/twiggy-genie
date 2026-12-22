import sql from "./db";

export const STATUS_FLOW = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

const STAGE_SECONDS = Math.max(1, Number(process.env.ORDER_SIM_STAGE_SECONDS || 2));

// Deterministic serverless-safe simulator: 2s per stage => delivered in ~8s
export async function advanceOrderStatus(orderId: string) {
  const rows = await sql`
    SELECT id, status, created_at FROM orders WHERE id = ${orderId} LIMIT 1
  `;
  if (!rows.length) return null;
  const order = rows[0] as any;
  if (order.status === "CANCELLED") return order;

  const createdMs = new Date(order.created_at).getTime();
  const elapsedSec = Math.floor((Date.now() - createdMs) / 1000);
  const idx = Math.min(
    STATUS_FLOW.length - 1,
    Math.floor(elapsedSec / STAGE_SECONDS)
  );
  const nextStatus = STATUS_FLOW[idx];

  if (nextStatus !== order.status) {
    await sql`
      UPDATE orders
      SET status = ${nextStatus}, status_updated_at = NOW()
      WHERE id = ${orderId}
    `;
    await sql`
      INSERT INTO order_events (order_id, status)
      VALUES (${orderId}, ${nextStatus})
    `;
  }
  return { ...order, status: nextStatus };
}