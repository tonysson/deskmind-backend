import { pino } from "pino";
import { InMemoryApprovalRequestRepository } from "../../src/repositories/approval-request-repository.js";
import { ApprovalService } from "../../src/services/approval-service.js";
export { InMemoryApprovalRequestRepository };

// Pour les tests qui construisent l'application sans s'intéresser aux approbations.
export function unusedApprovalService(): ApprovalService {
  return new ApprovalService(new InMemoryApprovalRequestRepository(), pino({ level: "silent" }));
}