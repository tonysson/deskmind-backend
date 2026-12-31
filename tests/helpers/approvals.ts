import { pino } from "pino";
import { InMemoryApprovalRequestRepository } from "../../src/repositories/approval-request-repository.js";
import { ApprovalService } from "../../src/services/approval-service.js";
import { directory } from "./users.js";

export { InMemoryApprovalRequestRepository }; // déplacé dans src/ en 3.6a (le script d'éval s'en sert aussi)

// Pour les tests qui construisent l'application sans s'intéresser aux approbations.
export function unusedApprovalService(): ApprovalService {
  return new ApprovalService(new InMemoryApprovalRequestRepository(), pino({ level: "silent" }), directory());
}