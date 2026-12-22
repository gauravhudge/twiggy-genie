import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { hashPassword, signToken } from "@/lib/auth";
import { CITY_COORDS, normalizeAllergens } from "@/lib/guardrails";


export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const diet = String(body.diet || "veg").toLowerCase();
    const allergens = normalizeAllergens(body.allergens || []);
    const city = String(body.city || "Bengaluru");
    const budget = Number(body.budget ?? 500);
    const name = String(body.name || "Eval User");
    const email = `eval_${randomUUID()}@twiggy.test`;

    const pwHash = await hashPassword("eval-password");
    const inserted = await sql`
      INSERT INTO users (email, password_hash, name)
      VALUES (${email}, ${pwHash}, ${name})
      RETURNING id
    `;
    const userId = inserted[0].id as string;
    const coords = CITY_COORDS[city] || CITY_COORDS["Bengaluru"];
    const address =
      typeof body.address === "string" && body.address.trim()
        ? body.address.trim()
        : `${city} Central`;

    await sql`
      INSERT INTO profiles (user_id, diet, allergens, city, budget, address, lat, lng)
      VALUES (${userId}, ${diet}, ${allergens}, ${city}, ${budget}, ${address}, ${coords.lat}, ${coords.lng})
    `;

    const token = signToken(userId, email);
    return NextResponse.json({ token, userId });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to create eval token" },
      { status: 500 }
    );
  }
}
