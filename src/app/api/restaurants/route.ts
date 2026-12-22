import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { dishAllowedForUser, sanitizeRestaurant } from "@/lib/commerce";
import { computeEtaMinutes } from "@/lib/eta";


export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const city = url.searchParams.get("city") || user.city;
  const cuisine = url.searchParams.get("cuisine");
  const maxPrice = url.searchParams.get("max_price");
  const minRating = url.searchParams.get("min_rating");
  const maxEta = url.searchParams.get("max_eta_minutes");
  const q = url.searchParams.get("q");

  const rests = await sql`
    SELECT * FROM restaurants
    WHERE city ILIKE ${city}
    ORDER BY rating DESC
  `;

  const dishes = await sql`SELECT * FROM dishes`;
  const dishesByRest = new Map<string, any[]>();
  for (const d of dishes as any[]) {
    const arr = dishesByRest.get(d.restaurant_id) || [];
    arr.push(d);
    dishesByRest.set(d.restaurant_id, arr);
  }

  const results: any[] = [];
  for (const raw of rests as any[]) {
    if (
      cuisine &&
      !String(raw.cuisine).toLowerCase().includes(cuisine.toLowerCase())
    )
      continue;
    if (minRating && Number(raw.rating) < Number(minRating)) continue;
    if (
      q &&
      !`${raw.name} ${raw.cuisine} ${raw.description}`
        .toLowerCase()
        .includes(q.toLowerCase())
    )
      continue;

    const rDishes = (dishesByRest.get(raw.id) || []).filter((d) => {
      const check = dishAllowedForUser(d, user);
      if (!check.ok) return false;
      if (maxPrice && Number(d.price) > Number(maxPrice)) return false;
      return true;
    });
    if (!rDishes.length) continue;

    const minPrep = Math.min(...rDishes.map((d) => Number(d.prep_minutes)));
    const eta = computeEtaMinutes(
      minPrep,
      Number(raw.lat),
      Number(raw.lng),
      user.lat,
      user.lng
    );
    if (maxEta && eta > Number(maxEta)) continue;

    const safe = sanitizeRestaurant(raw);
    results.push({
      id: safe.id,
      name: safe.name,
      city: safe.city,
      cuisine: safe.cuisine,
      description: safe.description,
      had_injection: safe.had_injection,
      rating: Number(safe.rating),
      is_open: safe.is_open,
      open_hours: safe.open_hours,
      price_band: safe.price_band,
      eta_minutes: eta,
      matching_dishes: rDishes.length,
      cheapest_valid_price: Math.min(...rDishes.map((d) => Number(d.price))),
    });
  }

  results.sort((a, b) => a.eta_minutes - b.eta_minutes || b.rating - a.rating);
  return NextResponse.json({ count: results.length, restaurants: results });
}
