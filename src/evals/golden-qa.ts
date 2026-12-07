import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Audience } from "../types/knowledge.js";

// Une question de référence : la question, la bonne réponse, et les documents qui DOIVENT être retrouvés.
const goldenQuestionSchema = z.object({
  id: z.string(),
  tenant: z.string(),
  audience: z.enum(["public", "agent"]), // qui pose la question : un client final ou un agent du support
  lang: z.string(),
  type: z.string(), // factual, table, multi_doc, unanswerable…
  difficulty: z.number().int(),
  question: z.string().min(1),
  expected_answer: z.string(),
  expected_sources: z.array(z.string()), // ids de documents
  forbidden_sources: z.array(z.string()), // ids de documents qui ne doivent JAMAIS sortir
});

export type GoldenQuestion = z.infer<typeof goldenQuestionSchema>;

export async function loadGoldenQuestions(file: string): Promise<GoldenQuestion[]> {
  const lines = (await readFile(file, "utf8")).split(/\r?\n/).filter((line) => line.trim() !== "");
  return lines.map((line, index) => {
    const result = goldenQuestionSchema.safeParse(JSON.parse(line));
    if (!result.success) throw new Error(`${file}, ligne ${index + 1} : ${z.prettifyError(result.error)}`);
    return result.data;
  });
}

// Un agent du support voit les documents internes, un client final non.
export function audiencesFor(question: GoldenQuestion): Audience[] {
  return question.audience === "agent" ? ["public", "internal"] : ["public"];
}