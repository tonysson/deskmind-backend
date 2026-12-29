import { z } from "zod";
import type { TicketMemoryService } from "../../services/ticket-memory-service.js";
import { defineTool } from "./tool.js";

const LIMIT = 5; // 5 et pas 3 : deux tickets jumeaux ne doivent pas cacher une AUTRE cause possible
// Un plancher, pas un juge : il retire le bruit évident. Mesuré en 9.3a : bons tickets de 0,49 à 0,71, mais aussi de mauvais à 0,57.
// C'est donc l'agent qui décide si un cas correspond vraiment.
const MIN_SCORE = 0.45;
const MAX_TITLE_CHARS = 120;

// 9.3b : l'expérience de l'équipe, devenue un outil. L'entreprise et le ticket en cours viennent du CONTEXTE.
export function searchResolvedTicketsTool(memory: Pick<TicketMemoryService, "findSimilar">) {
  return defineTool({
    name: "searchResolvedTickets",
    description:
      "Cherche dans les tickets déjà résolus par le support ceux dont le problème ressemble, et renvoie leur solution et leur date. " +
      "À utiliser AVANT de demander des précisions au client ou d'écrire que la cause est inconnue, quel que soit le sujet (technique, paiement, facture, accès…) : une cause peut n'être écrite dans aucun document. " +
      "Inutile quand la documentation répond déjà entièrement. Les cas renvoyés peuvent n'avoir aucun rapport ou être périmés : à vérifier un par un.",
    args: z.object({
      problem: z.string().trim().min(5).max(500).describe("Le problème en une ou deux phrases, avec ses symptômes. Sans nom ni numéro de client"),
    }),
    async execute({ problem }, ctx) {
      const found = await memory.findSimilar(
        ctx.tenantId,
        { subject: "", body: problem },
        { limit: LIMIT, ...(ctx.ticketId && { excludeTicketId: ctx.ticketId }) },
      );
      const cases = found.filter((ticket) => ticket.score >= MIN_SCORE);
      return {
        count: cases.length,
        // Ni le message d'origine, ni l'identité du client : c'est l'histoire de quelqu'un d'autre, et un message de client
        // peut contenir une consigne piégée. La solution, elle, a été écrite par l'équipe.
        cases: cases.map((ticket) => ({
          id: `ticket/${ticket.ticketId}`, // la forme d'une source : removeDraftReferences la retire aussi du brouillon (9.2d)
          title: ticket.subject.slice(0, MAX_TITLE_CHARS),
          solution: ticket.resolution,
          resolvedAt: ticket.closedAt.slice(0, 10),
        })),
      };
    },
  });
}