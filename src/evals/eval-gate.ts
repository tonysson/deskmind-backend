import { z } from "zod";

// 5.10c : les seuils d'un jeu de questions (data/eval/gate.json, dans Git : baisser un seuil se voit en revue de code).
export const gateRulesSchema = z.array(
  z.strictObject({
    name: z.string(),
    file: z.string(), // le fichier écrit par eval:retrieval, dans eval-results/
    minQuestions: z.int().positive(), // retirer les questions difficiles ferait monter la note : on l'interdit
    min: z.record(z.string(), z.number().min(0).max(1)), // { "recall@5": 0.96, "mrr": 0.88 }
    maxFallbackRate: z.number().min(0).max(1), // trop de replis (LLM en panne) : on n'a pas mesuré la vraie recherche
  }),
);
export type GateRule = z.infer<typeof gateRulesSchema>[number];

// Ce qu'on lit dans un fichier de résultats. Le reste (requêtes, latences…) ne concerne pas la barrière.
export const evalResultSchema = z.object({
  date: z.string(),
  summary: z.record(z.string(), z.number()),
  rows: z.array(
    z.object({
      id: z.string(),
      leaks: z.array(z.string()),
      rewrite: z.object({ fallback: z.boolean() }).optional(),
      rerank: z.object({ fallback: z.boolean() }).optional(),
    }),
  ),
});
export type EvalResult = z.infer<typeof evalResultSchema>;

export interface GateCheck {
  label: string;
  value: number;
  limit: string;
  ok: boolean;
}

// Fonction PURE : un résultat, une règle, et la liste de TOUS les contrôles (pas seulement le premier raté).
export function checkGate(result: EvalResult, rule: GateRule): GateCheck[] {
  const { summary, rows } = result;
  const questions = summary.questions ?? 0;
  const leaks = rows.filter((r) => r.leaks.length > 0).length;
  const fallbacks = rows.filter((r) => r.rewrite?.fallback || r.rerank?.fallback).length;
  const fallbackRate = rows.length === 0 ? 1 : fallbacks / rows.length;

  return [
    { label: "questions notées", value: questions, limit: `≥ ${rule.minQuestions}`, ok: questions >= rule.minQuestions },
    ...Object.entries(rule.min).map(([metric, min]) => {
      const value = summary[metric] ?? 0; // une mesure absente est un échec, pas un oubli silencieux
      return { label: metric, value, limit: `≥ ${min}`, ok: value >= min };
    }),
    // Aucune tolérance ici : un seul document interdit montré à un client est déjà un incident.
    { label: "fuites", value: leaks, limit: "= 0", ok: leaks === 0 },
    { label: "part de replis", value: Number(fallbackRate.toFixed(3)), limit: `≤ ${rule.maxFallbackRate}`, ok: fallbackRate <= rule.maxFallbackRate },
  ];
}