import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { requireUser, getUserById } from "@/lib/auth";
import { normalizeAllergens } from "@/lib/guardrails";
import { getCityCenterCoords } from "@/lib/eta";
import { getRecentOrders, getUserPreferenceSummary } from "@/lib/orderService";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const usual = await getUserPreferenceSummary(user.id);
  const recentOrders = await getRecentOrders(user.id, 5);
  return NextResponse.json({ user, usual, recentOrders });
}

export async function PUT(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const b = await req.json();
    const diet = String(b.diet || user.diet).toLowerCase();
    if (!["veg", "jain", "eggetarian", "nonveg"].includes(diet)) {
      return NextResponse.json({ error: "Invalid diet" }, { status: 400 });
    }
    const allergens =
      b.allergens !== undefined ? normalizeAllergens(b.allergens) : user.allergens;
    const city = String(b.city || user.city);
    const budget = Number(b.budget ?? user.budget);
    const address = String(b.address || user.address);
    const coords = await getCityCenterCoords(city);

    await sql`
      UPDATE profiles
      SET diet = ${diet}, allergens = ${allergens}, city = ${city},
          budget = ${budget}, address = ${address}, lat = ${coords.lat}, lng = ${coords.lng}
      WHERE user_id = ${user.id}
    `;

    const updated = await getUserById(user.id);
    const usual = await getUserPreferenceSummary(user.id);
    return NextResponse.json({ user: updated, usual });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Profile update failed" }, { status: 400 });
  }
}