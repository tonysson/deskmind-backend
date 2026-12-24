import type { PgBoss } from "pg-boss";
import type { Logger } from "../observability/logger.js";

// 5.9a-2 : chaque nuit, supprimer les conversations restées sans message pendant N jours.
export const CLEAN_CONVERSATIONS_QUEUE = "conversations-cleanup";
const DEFAULT_RETENTION_DAYS = 30;

// Le seul besoin de cette tâche : supprimer. Elle ne sait pas que c'est PostgreSQL.
export interface InactiveConversations {
  deleteInactive(days: number): Promise<number>;
}

// Un réglage qui SUPPRIME des données ne se devine pas. « 0 », « 30j » ou une valeur vide arrêtent le worker au
// démarrage : mieux vaut un worker qui refuse de démarrer qu'un historique effacé à cause d'une faute de frappe.
export function parseRetentionDays(value: string | undefined): number {
  if (value === undefined) return DEFAULT_RETENTION_DAYS;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1) {
    throw new Error(`CONVERSATION_RETENTION_DAYS doit être un nombre entier de jours, 1 au minimum (reçu : « ${value} »)`);
  }
  return days;
}

export async function startConversationCleanup(
  boss: PgBoss,
  conversations: InactiveConversations,
  logger: Logger,
  { retentionDays, cron = "0 3 * * *" }: { retentionDays: number; cron?: string | undefined }, // tous les jours à 3 h
): Promise<void> {
  await boss.createQueue(CLEAN_CONVERSATIONS_QUEUE, { retryLimit: 3, retryDelay: 60 });
  await boss.work(CLEAN_CONVERSATIONS_QUEUE, async () => {
    const deleted = await conversations.deleteInactive(retentionDays);
    logger.info({ event: "conversations.cleanup", deleted, retentionDays }, "conversations inactives supprimées");
  });
  // L'horaire est rangé EN BASE par pg-boss. Avec 3 workers, une seule tâche part chaque nuit, pas 3.
  // missed: "once" : si le worker était arrêté à 3 h, le ménage se fait à son retour (une fois, même après 5 nuits).
  await boss.schedule(CLEAN_CONVERSATIONS_QUEUE, cron, null, { tz: "Europe/Paris", missed: "once" });
}