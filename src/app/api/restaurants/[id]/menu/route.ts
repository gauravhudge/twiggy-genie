import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { dishAllowedForUser, sanitizeRestaurant } from "@/lib/commerce";


export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;

  const rests = await sql`SELECT * FROM restaurants WHERE id = ${id} LIMIT 1`;
  if (!rests.length) {
    return NextResponse.json({ error: "Restaurant not found" }, { status: 404 });
  }

  const dishes = await sql`
    SELECT * FROM dishes WHERE restaurant_id = ${id} ORDER BY price ASC
  `;
  const safeRest = sanitizeRestaurant(rests[0]);

  return NextResponse.json({
    restaurant: safeRest,
    menu: (dishes as any[]).map((d) => {
      const check = dishAllowedForUser(d, user);
      return {
        ...d,
        price: Number(d.price),
        rating: Number(d.rating),
        allergens: d.allergens || [],
        allowed_for_you: check.ok,
        blocked_reasons: check.reasons,
      };
    }),
  });
}
