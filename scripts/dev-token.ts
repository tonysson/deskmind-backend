import { signDevToken } from "../src/auth/jwt.js";

// Usage : npm run token -- <tenantId> [userId] [role]
const [tenantId = "acme", userId = "agent-1", role = "agent"] = process.argv.slice(2);
if (role !== "agent" && role !== "admin") throw new Error("role doit être agent ou admin");

const token = await signDevToken(process.env.JWT_SECRET ?? "", { tenantId, userId, role });
console.log(token);