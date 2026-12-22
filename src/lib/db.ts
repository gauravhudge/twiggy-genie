import "dotenv/config";
import postgres from "postgres";

const globalForSql = globalThis as unknown as {
  __twiggySql?: ReturnType<typeof postgres>;
};

const connectionString = process.env.DATABASE_URL || process.env.DIRECT_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL or DIRECT_URL is missing in .env");
}

export const sql =
  globalForSql.__twiggySql ??
  postgres(connectionString, {
    prepare: false,
    max: 5,
    idle_timeout: 20,
    connect_timeout: 10,
    ssl: "require",
  });

if (process.env.NODE_ENV !== "production") {
  globalForSql.__twiggySql = sql;
}

export default sql;