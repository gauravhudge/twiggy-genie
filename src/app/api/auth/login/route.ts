import { NextResponse } from "next/server";
import sql from "@/lib/db";
import { signToken, verifyPassword } from "@/lib/auth";


export async function POST(req: Request) {
  try {
    const b = await req.json();
    const email = String(b.email || "").trim().toLowerCase();
    const password = String(b.password || "");
    const rows = await sql`
      SELECT id, email, password_hash FROM users WHERE email = ${email} LIMIT 1
    `;
    if (!rows.length) {
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }
    const u = rows[0] as any;
    const ok = await verifyPassword(password, u.password_hash);
    if (!ok) {
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }
    const token = signToken(u.id, u.email);
    return NextResponse.json({ token, userId: u.id });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Login failed" },
      { status: 500 }
    );
  }
}
