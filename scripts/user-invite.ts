// 8.2b : autoriser une personne à entrer dans DeskMind.
// Usage : npm run user:invite -- alice@exemple.fr factura admin
import { z } from "zod";
import { ROLES } from "../src/auth/auth-context.js";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";
import { PgUserRepository } from "../src/repositories/user-repository.js";

const [email, tenantId, role] = process.argv.slice(2);
const parsed = z.object({ email: z.email(), tenantId: z.string().min(1), role: z.enum(ROLES) }).safeParse({ email, tenantId, role });
if (!parsed.success) {
  console.error(`Usage : npm run user:invite -- <e-mail> <client> <${ROLES.join("|")}>`);
  process.exit(1);
}

const pool = createPool(databaseUrlFromEnv());
await new PgUserRepository(pool).invite(parsed.data);
await pool.end();
console.log(`${parsed.data.email} peut se connecter : client « ${parsed.data.tenantId} », rôle « ${parsed.data.role} ».`);