import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import sql from "./db";
import { CITY_COORDS, normalizeAllergens } from "./guardrails";

const JWT_SECRET =
  process.env.JWT_SECRET || "twiggy-dev-secret-change-in-production-32chars";

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  diet: string;
  allergens: string[];
  city: string;
  budget: number;
  address: string;
  lat: number;
  lng: number;
};

export async function hashPassword(pw: string) {
  return bcrypt.hash(pw, 10);
}

export async function verifyPassword(pw: string, hash: string) {
  return bcrypt.compare(pw, hash);
}

export function signToken(userId: string, email: string) {
  return jwt.sign({ sub: userId, email }, JWT_SECRET, {
    expiresIn: "30d",
  } as any);
}

export function verifyToken(
  token: string
): { sub: string; email: string } | null {
  try {
    return jwt.verify(token, JWT_SECRET) as { sub: string; email: string };
  } catch {
    return null;
  }
}

export async function getUserById(userId: string): Promise<AuthUser | null> {
  const rows = await sql`
    SELECT u.id, u.email, u.name, p.diet, p.allergens, p.city, p.budget,
           p.address, p.lat, p.lng
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    WHERE u.id = ${userId}
    LIMIT 1
  `;
  if (!rows.length) return null;
  const r = rows[0] as any;
  const coords = CITY_COORDS[r.city] || CITY_COORDS["Bengaluru"];
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    diet: r.diet,
    allergens: normalizeAllergens(r.allergens),
    city: r.city,
    budget: Number(r.budget),
    address: r.address || `${r.city} Central`,
    lat: r.lat ?? coords.lat,
    lng: r.lng ?? coords.lng,
  };
}

export async function requireUser(req: Request): Promise<AuthUser | null> {
  const auth = req.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;
  const payload = verifyToken(token);
  if (!payload) return null;
  return getUserById(payload.sub);
}