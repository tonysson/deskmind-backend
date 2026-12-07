import { z } from "zod";
import { knowledgeFilterFor } from "../../policies/knowledge-access.js";
import type { Retriever } from "../../retrieval/retriever.js";
import { defineTool } from "./tool.js";

// Le RAG de la leçon 2, devenu un outil. Le modèle choisit QUOI chercher (la requête).
// Le filtre de sécurité (tenant, audiences permises par le rôle) vient du CONTEXTE, avec la même policy que POST /ask.
export function searchKnowledgeTool(retriever: Retriever, k = 5) {
  return defineTool({
    name: "searchKnowledge",
    description:
      "Cherche dans la documentation du tenant (CGV, tarifs, guides, procédures internes du support) et renvoie les extraits les plus pertinents avec leur id. À utiliser pour toute règle, tout délai, montant, seuil ou procédure : ne les invente jamais. Une requête précise en mots-clés marche mieux qu'une phrase entière. Chaque extrait a une audience : internal = réservé au support, à ne pas recopier au client.",
    args: z.object({
      query: z.string().trim().min(3).max(300).describe("Ce qu'on cherche, ex. « délai remboursement double prélèvement »"),
    }),
    async execute({ query }, ctx) {
      const filter = knowledgeFilterFor(ctx, "all"); // ToolContext contient tout ce qu'il faut d'un AuthContext
      const results = await retriever.search(query, filter, k);
      return {
        count: results.length,
        sources: results.map(({ chunk }) => ({
          id: chunk.id, // pour que le modèle puisse CITER, comme en leçon 2
          title: `${chunk.title} > ${chunk.section}`,
          audience: chunk.audience,
          text: chunk.text,
        })),
      };
    },
  });
}