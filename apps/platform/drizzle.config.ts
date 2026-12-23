import type { Config } from "drizzle-kit";

export default {
  schema: "../../packages/core/.server/pg/schema/index.ts",
  out: "../../packages/core/.server/pg/migrations",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL_UNPOOLED,
  },
} satisfies Config;
