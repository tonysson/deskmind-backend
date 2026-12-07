// Usage : npm run db:check
// Vérifie que Node parle bien à PostgreSQL, que pgvector est là et que la migration est passée.
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";

const pool = createPool(databaseUrlFromEnv());

try {
  const { rows: [server] } = await pool.query<{ version: string }>(
    "SELECT current_setting('server_version') AS version",
  );
  console.log(`PostgreSQL ${server?.version}`);

  const { rows: [ext] } = await pool.query<{ extversion: string }>(
    "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
  );
  console.log(`pgvector   ${ext?.extversion ?? "ABSENT : lance npm run db:migrate"}`);

  const { rows: migrations } = await pool.query<{ name: string }>("SELECT name FROM pgmigrations ORDER BY run_on");
  console.log(`Migrations ${migrations.map((m) => m.name).join(", ")}`);

  // Requête paramétrée : $1 est remplacé par la valeur de façon SÛRE (jamais de concaténation de texte).
  const { rows: [count] } = await pool.query<{ n: string }>(
    "SELECT count(*) AS n FROM knowledge_chunks WHERE tenant_id = $1",
    ["factura"],
  );
  console.log(`Chunks     ${count?.n} pour le tenant factura`);
} finally {
  await pool.end(); // sinon le script reste bloqué : le pool garde ses connexions ouvertes
}