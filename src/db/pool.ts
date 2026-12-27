import pg from "pg";

// Un POOL de connexions : ouvrir une connexion PostgreSQL coûte cher (réseau, authentification).
// Le pool en garde quelques-unes ouvertes et les prête à chaque requête, puis les reprend.
// On en crée UN SEUL pour toute l'application, au démarrage.
//
// 8.1b : onError reçoit les erreurs des connexions AU REPOS (la base redémarre, le réseau coupe). Sans écouteur, Node
// considère l'erreur comme non gérée et ARRÊTE le processus. Le pool, lui, sait déjà rouvrir une connexion à la demande.
export function createPool(databaseUrl: string, onError: (err: Error) => void = () => {}): pg.Pool {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 10, // au plus 10 connexions ouvertes en même temps
    idleTimeoutMillis: 30_000, // une connexion inutilisée depuis 30 s est fermée
    connectionTimeoutMillis: 5_000, // base injoignable : erreur au bout de 5 s, au lieu d'attendre indéfiniment
  });
  pool.on("error", onError);
  return pool;
}

// Lit DATABASE_URL et échoue tout de suite, avec un message clair, si elle manque.
export function databaseUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL manquante : ajoute-la dans le fichier .env");
  return url;
}