import { z } from "zod";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider, LlmUsage } from "../llm/llm-provider.js";
import { CLASSIFY_DOCUMENT_SYSTEM, buildClassifyMessage } from "../prompts/classify-document.js";
import { detectPersonalData, maskPersonalData } from "./detect-personal-data.js";

// strictObject : additionalProperties false, exigé par les sorties structurées.
const classificationSchema = z.strictObject({
  supportDocument: z.boolean(),
  aboutPerson: z.boolean(),
  suspiciousInstructions: z.boolean(), // 5.5b (éval de Teyi) : une injection se DEMANDE explicitement, elle ne se devine pas dans « reason »
  kind: z.string(),
  reason: z.string(),
});

export type DocumentClassification = z.infer<typeof classificationSchema>;

// Le même schéma zod sert deux fois : l'API contraint la sortie avec, puis on revalide avec (comme agent-judge.ts).
const CLASSIFICATION_JSON_SCHEMA: Record<string, unknown> = { ...z.toJSONSchema(classificationSchema) };
delete CLASSIFICATION_JSON_SCHEMA.$schema;

// Le LLM ne lit que le DÉBUT : assez pour reconnaître un CV ou un guide, et un coût fixe
// (≈ 1 000 tokens) quel que soit le document, même un PDF de 200 pages.
export const CLASSIFY_EXCERPT_CHARS = 4000;

export interface ClassifyResult {
  classification: DocumentClassification;
  accepted: boolean; // la DÉCISION est prise par notre code, pas par le modèle
  model: string;
  usage: LlmUsage;
}

// 5.5b : « est-ce un document de support ? ». Appelé APRÈS 5.5a (données personnelles) et AVANT
// les embeddings : un document refusé ne coûte que cet appel, et n'arrive jamais chez OpenAI.
export class DocumentClassifier {
  constructor(private readonly llm: LlmProvider) {}

  async classify(filename: string, text: string): Promise<ClassifyResult> {
    // Défense en profondeur : on masque ICI aussi. Même si un appelant oublie 5.5a,
    // aucune donnée personnelle repérable ne part chez le fournisseur du LLM.
    const excerpt = maskPersonalData(text, detectPersonalData(text)).slice(0, CLASSIFY_EXCERPT_CHARS);
    const response = await this.llm.complete({
      operation: "kb.classify_document",
      system: CLASSIFY_DOCUMENT_SYSTEM,
      messages: [{ role: "user", content: buildClassifyMessage(filename, excerpt) }],
      maxTokens: 400,
      effort: "low", // une décision simple : pas besoin de longue réflexion
      outputSchema: CLASSIFICATION_JSON_SCHEMA,
    });
    // Même méfiance que pour les juges : une sortie coupée ou hors format est une ERREUR, jamais un verdict deviné.
    if (response.stopReason !== "end_turn") {
      throw new LlmError("invalid_output", `Classification coupée (stopReason=${response.stopReason})`);
    }
    const classification = parseClassification(response.text);
    return {
      classification,
      // Le modèle donne des FAITS ; la RÈGLE est à nous, ici, visible et testée.
      accepted: classification.supportDocument && !classification.aboutPerson && !classification.suspiciousInstructions,
      model: response.model,
      usage: response.usage,
    };
  }
}

export function parseClassification(text: string): DocumentClassification {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new LlmError("invalid_output", `Classification sans JSON : ${text.slice(0, 80)}`);
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new LlmError("invalid_output", `Classification en JSON invalide : ${json.slice(0, 80)}`);
  }
  const result = classificationSchema.safeParse(raw);
  if (!result.success) throw new LlmError("invalid_output", `Classification hors format : ${z.prettifyError(result.error)}`);
  return result.data;
}