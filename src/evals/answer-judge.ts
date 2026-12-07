import { z } from "zod";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider } from "../llm/llm-provider.js";
import { JUDGE_SYSTEM, buildJudgeMessage } from "../prompts/judge-answer.js";

const verdictSchema = z.object({
  verdict: z.enum(["correct", "partiel", "incorrect"]),
  raison: z.string(),
});

export type Verdict = z.infer<typeof verdictSchema>;

// LLM-as-a-judge : un LLM note la réponse d'un autre LLM, à partir d'une réponse de référence.
// Sa sortie est validée comme N'IMPORTE QUELLE sortie de LLM : on ne lui fait pas confiance.
export class AnswerJudge {
  constructor(private readonly llm: LlmProvider) {}

  async judge(question: string, reference: string, answer: string): Promise<Verdict> {
    const response = await this.llm.complete({
      operation: "eval.judge",
      system: JUDGE_SYSTEM,
      messages: [{ role: "user", content: buildJudgeMessage(question, reference, answer) }],
      maxTokens: 600,
    });
    // Comme pour toute sortie de LLM : une réponse coupée est inutilisable (bug de la 1re version !).
    if (response.stopReason !== "end_turn") {
      throw new LlmError("invalid_output", `Verdict coupé (stopReason=${response.stopReason})`);
    }
    return parseVerdict(response.text);
  }
}

// Le modèle entoure parfois le JSON de texte ou de ```json : on prend le premier {...}.
export function parseVerdict(text: string): Verdict {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new LlmError("invalid_output", `Verdict sans JSON : ${text.slice(0, 80)}`);
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new LlmError("invalid_output", `Verdict en JSON invalide : ${json.slice(0, 80)}`);
  }
  const result = verdictSchema.safeParse(raw);
  if (!result.success) throw new LlmError("invalid_output", `Verdict hors format : ${z.prettifyError(result.error)}`);
  return result.data;
}