import pg from "pg";

// Un POOL de connexions : ouvrir une connexion PostgreSQL coûte cher (réseau, authentification).
// Le pool en garde quelques-unes ouvertes et les prête à chaque requête, puis les reprend.
// On en crée UN SEUL pour toute l'application, au démarrage.
export function createPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({
    connectionString: databaseUrl,
    max: 10, // au plus 10 connexions ouvertes en même temps
    idleTimeoutMillis: 30_000, // une connexion inutilisée depuis 30 s est fermée
    connectionTimeoutMillis: 5_000, // base injoignable : erreur au bout de 5 s, au lieu d'attendre indéfiniment
  });
}

// Lit DATABASE_URL et échoue tout de suite, avec un message clair, si elle manque.
export function databaseUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL manquante : ajoute-la dans le fichier .env");
  return url;
}