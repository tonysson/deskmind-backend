import type { PgBoss } from "pg-boss";
import type { Logger } from "../observability/logger.js";

// 9.3a : chaque minute, mémoriser les tickets qui viennent d'être clos.
// Pas au moment du clic sur « Clore » : si OpenAI est en panne, le ticket se clôt quand même, et le worker rattrape plus tard.
export const REMEMBER_TICKETS_QUEUE = "tickets-remember";

export async function startTicketMemory(boss: PgBoss, memory: { rememberClosed(): Promise<number> }, logger: Logger): Promise<void> {
  await boss.createQueue(REMEMBER_TICKETS_QUEUE, { retryLimit: 0 }); // inutile de réessayer : la minute suivante s'en charge
  await boss.work(REMEMBER_TICKETS_QUEUE, async () => {
    try {
      const remembered = await memory.rememberClosed();
      if (remembered > 0) logger.info({ event: "tickets.remember", remembered }, "tickets clos mémorisés");
    } catch (err) {
      logger.error({ event: "tickets.remember_failed", err }, "tickets clos non mémorisés : nouvel essai dans une minute");
      throw err;
    }
  });
  await boss.schedule(REMEMBER_TICKETS_QUEUE, "* * * * *");
}