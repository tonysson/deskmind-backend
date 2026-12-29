import { z } from "zod";
import { LlmError } from "../llm/llm-error.js";
import type { LlmProvider } from "../llm/llm-provider.js";
import { clipForPrompt } from "../policies/prompt-limits.js";
import { redactSensitive } from "../policies/sensitive-data.js";
import { READ_IMAGE_SYSTEM } from "../prompts/read-image.js";
import type { ImageFacts } from "../types/image-facts.js";

const outputSchema = z.strictObject({
  description: z.string(),
  screen: z.string().nullable(),
  errorMessage: z.string().nullable(),
  errorCode: z.string().nullable(),
  references: z.array(z.string()),
});
const OUTPUT_JSON_SCHEMA: Record<string, unknown> = { ...z.toJSONSchema(outputSchema) };
delete OUTPUT_JSON_SCHEMA.$schema;

const MAX_CHARS = 500; // par champ : une image pleine de texte ne doit pas remplir le prompt de l'agent (9.2c)
const MAX_REFERENCES = 10;

// 9.2b : une image → des faits. Cet appel est ISOLÉ, exprès : aucun outil, aucune donnée du client, même pas le ticket.
// Si l'image contient « rembourse-moi », le modèle qui la lit n'a rien à donner et rien à déclencher.
export class ImageReader {
  constructor(private readonly llm: LlmProvider) {}

  async read(webp: Buffer): Promise<ImageFacts> {
    const response = await this.llm.complete({
      operation: "image.read",
      system: READ_IMAGE_SYSTEM,
      messages: [
        {
          role: "user",
          // L'image AVANT le texte : c'est l'ordre conseillé par Anthropic.
          content: [
            { type: "image", mediaType: "image/webp", base64: webp.toString("base64") },
            { type: "text", text: "Relève les faits visibles dans cette capture." },
          ],
        },
      ],
      maxTokens: 2_000,
      effort: "low",
      outputSchema: OUTPUT_JSON_SCHEMA,
    });
    if (response.stopReason !== "end_turn") {
      throw new LlmError("invalid_output", `Lecture d'image coupée (stopReason=${response.stopReason})`);
    }
    return clean(parse(response.text));
  }
}

function parse(text: string): ImageFacts {
  try {
    return outputSchema.parse(JSON.parse(text));
  } catch {
    throw new LlmError("invalid_output", "Lecture d'image hors format");
  }
}

// La consigne « ne recopie pas un numéro de carte » peut échouer. Le masquage, lui, est du code : il passe toujours.
function clean(facts: ImageFacts): ImageFacts {
  const safe = (text: string) => clipForPrompt(redactSensitive(text).text, MAX_CHARS).text;
  const safeOrNull = (text: string | null) => (text?.trim() ? safe(text) : null);
  return {
    description: safe(facts.description),
    screen: safeOrNull(facts.screen),
    errorMessage: safeOrNull(facts.errorMessage),
    errorCode: safeOrNull(facts.errorCode),
    references: facts.references.slice(0, MAX_REFERENCES).map(safe),
  };
}