// Usage : npm run queue:hello
// Découvrir une file de tâches : on dépose 1 tâche, un worker la prend, elle échoue 2 fois, puis réussit.
import { PgBoss } from "pg-boss";
import { databaseUrlFromEnv } from "../src/db/pool.js";

const QUEUE = "hello";
const boss = new PgBoss(databaseUrlFromEnv());
boss.on("error", (error) => console.error("pg-boss :", error.message)); // sans écouteur, une erreur ferait planter Node

const started = Date.now();
const t = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;

await boss.start(); // au 1er démarrage : crée le schéma "pgboss" (ses propres tables) dans NOTRE base
await boss.createQueue(QUEUE, {
  retryLimit: 3, // jusqu'à 3 nouvelles tentatives après un échec
  retryDelay: 2, // 2 s avant la 1re nouvelle tentative…
  retryBackoff: true, // … puis de plus en plus longtemps (≈ 2, 4, 8 s, avec un peu de hasard)
});

// 1. Le PRODUCTEUR (plus tard : la route HTTP) dépose une tâche et repart TOUT DE SUITE.
const jobId = await boss.send(QUEUE, { message: "indexer factura/plans-et-tarifs" });
console.log(`[${t()}] tâche déposée : ${jobId}`);

// 2. Le WORKER (plus tard : un autre processus) prend les tâches une par une.
await boss.work<{ message: string }>(QUEUE, { pollingIntervalSeconds: 0.5 }, async ([job]) => {
  if (!job) return;
  console.log(`[${t()}] tentative n°${job.retryCount + 1} : ${job.data.message}`);
  if (job.retryCount < 2) throw new Error("OpenAI indisponible (simulé)"); // le handler LANCE → pg-boss réessaiera
  console.log(`[${t()}] réussie`); // le handler se termine sans erreur → la tâche est « completed »
});

// On attend que la tâche soit terminée (ou en échec définitif), puis on regarde ce que pg-boss a retenu.
for (;;) {
  const [job] = await boss.findJobs(QUEUE, { id: jobId! });
  if (job && (job.state === "completed" || job.state === "failed")) {
    console.log(`[${t()}] état final : ${job.state}, tentatives : ${job.retryCount + 1}`);
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}

await boss.stop(); // arrêt propre : laisse finir le travail en cours, puis ferme les connexions