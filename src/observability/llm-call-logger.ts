import type { LlmCallRecord, LlmCallRecorder } from "../llm/llm-usage-log.js";
import type { Logger } from "./logger.js";
import { currentContext } from "./request-context.js";

// Écrit chaque appel LLM dans les logs, enrichi du contexte de la requête (requestId, tenant, user).
// On ne logge QUE des métadonnées : ni le prompt, ni la réponse (données personnelles).
export class LlmCallLogger implements LlmCallRecorder {
  private readonly logger: Logger;

  constructor(logger: Logger) {
    this.logger = logger;
  }

  record(entry: LlmCallRecord): void {
    const line = { event: "llm.call", ...currentContext(), ...entry };
    if (entry.ok) this.logger.info(line, "appel LLM");
    else this.logger.warn(line, "appel LLM en échec");
  }
}