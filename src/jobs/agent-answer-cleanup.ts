import type { PgBoss } from "pg-boss";
import type { Logger } from "../observability/logger.js";

// 9.5b-3 : chaque nuit, supprimer les vieilles réponses de l'agent et leur avis.
export const CLEAN_AGENT_ANSWERS_QUEUE = "agent-answers-cleanup";
export const ANSWER_RETENTION_DAYS = 30; // assez pour comparer les semaines entre elles, pas plus

// Le seul besoin de cette tâche : supprimer. Elle ne sait pas que c'est PostgreSQL.
export interface OldAnswers {
  deleteOlderThan(days: number): Promise<number>;
}

export async function startAgentAnswerCleanup(boss: PgBoss, answers: OldAnswers, logger: Logger): Promise<void> {
  await boss.createQueue(CLEAN_AGENT_ANSWERS_QUEUE, { retryLimit: 3, retryDelay: 60 });
  await boss.work(CLEAN_AGENT_ANSWERS_QUEUE, async () => {
    const deleted = await answers.deleteOlderThan(ANSWER_RETENTION_DAYS);
    logger.info({ event: "agent_answers.cleanup", deleted, retentionDays: ANSWER_RETENTION_DAYS }, "vieilles réponses de l'agent supprimées");
  });
  // Comme pour les conversations : une seule tâche par nuit, même avec 3 workers. Worker arrêté à 3 h 10 : elle part à son retour.
  await boss.schedule(CLEAN_AGENT_ANSWERS_QUEUE, "10 3 * * *", null, { tz: "Europe/Paris", missed: "once" });
}