import { ROLES, isRole } from "../src/auth/auth-context.js";
import { signDevToken } from "../src/auth/jwt.js";

// Usage : npm run token -- <tenantId> [userId] [role]
const [tenantId = "acme", userId = "agent-1", role = "agent"] = process.argv.slice(2);
if (!isRole(role)) throw new Error(`role doit être l'un de : ${ROLES.join(", ")}`);

const token = await signDevToken(process.env.JWT_SECRET ?? "", { tenantId, userId, role });
console.log(token);