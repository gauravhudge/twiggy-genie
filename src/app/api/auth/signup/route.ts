import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { hashPassword, signToken } from "@/lib/auth";
import { CITY_COORDS, normalizeAllergens } from "@/lib/guardrails";


export async function POST(req: Request) {
  try {
    const b = await req.json();
    const email = String(b.email || "").trim().toLowerCase();
    const password = String(b.password || "");
    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password required" },
        { status: 400 }
      );
    }
    const diet = String(b.diet || "veg").toLowerCase();
    const allergens = normalizeAllergens(b.allergens || []);
    const city = String(b.city || "Bengaluru");
    const budget = Number(b.budget ?? 500);
    const address = String(b.address || `${city} Central`);
    const name = String(b.name || email.split("@")[0]);

    const existing = await sql`
      SELECT id FROM users WHERE email = ${email} LIMIT 1
    `;
    if (existing.length) {
      return NextResponse.json(
        { error: "Email already registered" },
        { status: 409 }
      );
    }

    const pwHash = await hashPassword(password);
    const ins = await sql`
      INSERT INTO users (email, password_hash, name)
      VALUES (${email}, ${pwHash}, ${name})
      RETURNING id
    `;
    const userId = ins[0].id as string;
    const coords = CITY_COORDS[city] || CITY_COORDS["Bengaluru"];

    await sql`
      INSERT INTO profiles (user_id, diet, allergens, city, budget, address, lat, lng)
      VALUES (${userId}, ${diet}, ${allergens}, ${city}, ${budget}, ${address}, ${coords.lat}, ${coords.lng})
    `;

    const token = signToken(userId, email);
    return NextResponse.json({ token, userId });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Signup failed" },
      { status: 500 }
    );
  }
}
