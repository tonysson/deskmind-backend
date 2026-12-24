import { z } from "zod";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider } from "../llm/llm-provider.js";
import { buildStandaloneQuestionMessage, STANDALONE_QUESTION_SYSTEM } from "../prompts/standalone-question.js";
import type { PastExchange } from "../repositories/conversation-repository.js";

// L'ORDRE compte : le LLM écrit dans l'ordre du schéma. Il décide d'abord (needsContext, language), il écrit ensuite.
// Sans language, « what about Business? » ressortait en français. Sans needsContext, « merci ! » devenait
// « Combien coûte le plan Pro ? » : la question d'avant, posée une 2e fois.
const outputSchema = z.strictObject({
  needsContext: z
    .boolean()
    .describe(
      "true si le nouveau message est une question ou une demande INCOMPLÈTE sans la conversation. false s'il se comprend seul, s'il change de sujet, ou si ce n'est pas une question (merci, d'accord, bonjour)",
    ),
  language: z.string().describe("La langue du NOUVEAU MESSAGE seulement, pas celle de la conversation (ex. : anglais)"),
  question: z.string().describe("La question complète, écrite dans cette langue"),
});
const OUTPUT_JSON_SCHEMA: Record<string, unknown> = { ...z.toJSONSchema(outputSchema) };
delete OUTPUT_JSON_SCHEMA.$schema;

const MAX_CHARS = 1000; // la même limite que la question tapée par l'utilisateur

// 5.9b : (les derniers échanges, « et en business ? ») → « Quel est le délai de remboursement […] sur le plan Business ? »
// Seulement l'appel au LLM : ni base, ni règle de sécurité ici. Le script follow-up:try s'en sert sans PostgreSQL.
export class StandaloneQuestionWriter {
  constructor(private readonly llm: LlmProvider) {}

  async write(history: PastExchange[], question: string): Promise<string> {
    const response = await this.llm.complete({
      operation: "kb.standalone_question",
      system: STANDALONE_QUESTION_SYSTEM,
      messages: [{ role: "user", content: buildStandaloneQuestionMessage(history, question) }],
      maxTokens: 500,
      effort: "low",
      outputSchema: OUTPUT_JSON_SCHEMA,
    });
    if (response.stopReason !== "end_turn") {
      throw new LlmError("invalid_output", `Question coupée (stopReason=${response.stopReason})`);
    }
    const { needsContext, question: rewritten } = parse(response.text);
    // Recopier est le travail du CODE, pas du LLM : ici, aucun risque qu'un mot change.
    if (!needsContext) return question;
    const written = rewritten.trim();
    if (written.length === 0 || written.length > MAX_CHARS) throw new LlmError("invalid_output", "Question vide ou trop longue");
    return written;
  }
}

function parse(text: string): z.infer<typeof outputSchema> {
  try {
    return outputSchema.parse(JSON.parse(text));
  } catch {
    throw new LlmError("invalid_output", "Question autonome hors format");
  }
}