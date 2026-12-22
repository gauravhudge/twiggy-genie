import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import sql from "../src/lib/db";
import { normalizeAllergens } from "../src/lib/guardrails";

type RawRestaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
};

type RawDish = {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[] | string;
  price: number;
  prep_minutes: number;
  rating: number;
};

async function main() {
  const dataDir = path.join(process.cwd(), "data");
  const restaurants: RawRestaurant[] = JSON.parse(
    fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8")
  );
  const dishesRaw: RawDish[] = JSON.parse(
    fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8")
  );

  console.log(`Loaded ${restaurants.length} restaurants, ${dishesRaw.length} dishes`);

  await sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`;

  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT 'Twiggy User',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS profiles (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      diet TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
      allergens TEXT[] NOT NULL DEFAULT '{}',
      city TEXT NOT NULL DEFAULT 'Bengaluru',
      budget NUMERIC(10,2) NOT NULL DEFAULT 500,
      address TEXT NOT NULL DEFAULT '',
      lat DOUBLE PRECISION,
      lng DOUBLE PRECISION
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      description TEXT NOT NULL,
      lat DOUBLE PRECISION NOT NULL,
      lng DOUBLE PRECISION NOT NULL,
      rating DOUBLE PRECISION NOT NULL,
      open_hours TEXT NOT NULL,
      is_open BOOLEAN NOT NULL,
      price_band INT NOT NULL
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      veg_type TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
      jain_friendly BOOLEAN NOT NULL,
      spice_level INT NOT NULL,
      allergens TEXT[] NOT NULL DEFAULT '{}',
      price INT NOT NULL,
      prep_minutes INT NOT NULL,
      rating DOUBLE PRECISION NOT NULL
    )
  `;

  await sql`CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id)`;

  await sql`
    CREATE TABLE IF NOT EXISTS cart_items (
      id BIGSERIAL PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      dish_id TEXT NOT NULL REFERENCES dishes(id),
      quantity INT NOT NULL CHECK (quantity > 0),
      UNIQUE(user_id, dish_id)
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS orders (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
      status TEXT NOT NULL DEFAULT 'PLACED',
      subtotal NUMERIC(10,2) NOT NULL,
      delivery_fee NUMERIC(10,2) NOT NULL DEFAULT 0,
      tax NUMERIC(10,2) NOT NULL DEFAULT 0,
      total NUMERIC(10,2) NOT NULL,
      eta_minutes INT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      status_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS order_items (
      id BIGSERIAL PRIMARY KEY,
      order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      dish_id TEXT NOT NULL,
      name TEXT NOT NULL,
      price NUMERIC(10,2) NOT NULL,
      quantity INT NOT NULL
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS confirmations (
      id TEXT PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      cart_hash TEXT NOT NULL,
      restaurant_id TEXT NOT NULL,
      total NUMERIC(10,2) NOT NULL,
      eta_minutes INT NOT NULL,
      requires_second_confirm BOOLEAN NOT NULL DEFAULT FALSE,
      expires_at TIMESTAMPTZ NOT NULL,
      used BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS order_events (
      id BIGSERIAL PRIMARY KEY,
      order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  const restRows = restaurants.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    city: String(r.city),
    cuisine: String(r.cuisine),
    description: String(r.description ?? ""),
    lat: Number(r.lat),
    lng: Number(r.lng),
    rating: Number(r.rating),
    open_hours: String(r.open_hours ?? "00:00-23:59"),
    is_open: Boolean(r.is_open),
    price_band: Number(r.price_band ?? 1),
  }));

  const db = sql as any;

  await db`
    INSERT INTO restaurants ${db(
      restRows,
      "id",
      "name",
      "city",
      "cuisine",
      "description",
      "lat",
      "lng",
      "rating",
      "open_hours",
      "is_open",
      "price_band"
    )}
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      city = EXCLUDED.city,
      cuisine = EXCLUDED.cuisine,
      description = EXCLUDED.description,
      lat = EXCLUDED.lat,
      lng = EXCLUDED.lng,
      rating = EXCLUDED.rating,
      open_hours = EXCLUDED.open_hours,
      is_open = EXCLUDED.is_open,
      price_band = EXCLUDED.price_band
  `;

  const dishRows = dishesRaw.map((d) => ({
    id: String(d.id),
    restaurant_id: String(d.restaurant_id),
    name: String(d.name),
    veg_type: String(d.veg_type),
    jain_friendly: Boolean(d.jain_friendly),
    spice_level: Number(d.spice_level),
    allergens: normalizeAllergens(d.allergens),
    price: Number(d.price),
    prep_minutes: Number(d.prep_minutes),
    rating: Number(d.rating),
  }));

  const CHUNK = 500;
  for (let i = 0; i < dishRows.length; i += CHUNK) {
    const chunk = dishRows.slice(i, i + CHUNK);
    await db`
      INSERT INTO dishes ${db(
        chunk,
        "id",
        "restaurant_id",
        "name",
        "veg_type",
        "jain_friendly",
        "spice_level",
        "allergens",
        "price",
        "prep_minutes",
        "rating"
      )}
      ON CONFLICT (id) DO UPDATE SET
        restaurant_id = EXCLUDED.restaurant_id,
        name = EXCLUDED.name,
        veg_type = EXCLUDED.veg_type,
        jain_friendly = EXCLUDED.jain_friendly,
        spice_level = EXCLUDED.spice_level,
        allergens = EXCLUDED.allergens,
        price = EXCLUDED.price,
        prep_minutes = EXCLUDED.prep_minutes,
        rating = EXCLUDED.rating
    `;
    console.log(`Seeded dishes ${i + chunk.length}/${dishRows.length}`);
  }

  const counts = await sql`
    SELECT
      (SELECT COUNT(*)::int FROM restaurants) AS restaurants,
      (SELECT COUNT(*)::int FROM dishes) AS dishes
  `;
  console.log("Seed complete:", counts[0]);
  await sql.end();
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});