// 9.1a : npm run tickets:seed. Met les tickets de démonstration dans la base.
// À part de la migration : une migration décrit la STRUCTURE et passe aussi chez de vrais clients, qui n'ont que faire de faux tickets.
import { closedTickets } from "../src/data/closed-tickets.js";
import { seedTickets } from "../src/data/seed-tickets.js";
import { createPool, databaseUrlFromEnv } from "../src/db/pool.js";

const pool = createPool(databaseUrlFromEnv());
try {
  let added = 0;
  for (const t of seedTickets.filter((ticket) => ticket.tenantId === "factura")) {
    // Déjà là : on n'y touche pas. On peut donc relancer la commande sans rien abîmer.
    const { rowCount } = await pool.query(
      `INSERT INTO tickets (id, tenant_id, customer_id, subject, body, status, priority, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
      [t.id, t.tenantId, t.customerId ?? null, t.subject, t.body, t.status, t.priority, t.createdAt],
    );
    added += rowCount ?? 0;
  }
  console.log(`${added} ticket(s) de démonstration ajouté(s).`);

  // 9.3a : des tickets déjà résolus, créés la veille de leur clôture.
  let closed = 0;
  for (const t of closedTickets) {
    const { rowCount } = await pool.query(
      `INSERT INTO tickets (id, tenant_id, customer_id, subject, body, status, created_at, resolution, closed_by, closed_at)
       VALUES ($1, $2, $3, $4, $5, 'closed', $6::timestamptz - interval '1 day', $7, 'demo', $6) ON CONFLICT (id) DO NOTHING`,
      [t.id, t.tenantId, t.customerId ?? null, t.subject, t.body, t.closedAt, t.resolution],
    );
    closed += rowCount ?? 0;
  }
  console.log(`${closed} ticket(s) clos ajouté(s).`);
} finally {
  await pool.end();
}