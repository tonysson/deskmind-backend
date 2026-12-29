import type { ImageFacts } from "../types/image-facts.js";
import type { Ticket } from "../types/ticket.js";

// 9.2c : le message que l'agent reçoit : le ticket, puis ce qui a été lu dans ses captures.
// L'agent ne voit jamais l'image, seulement les faits (9.2b). null = la lecture a échoué : on le DIT, pour qu'il n'invente pas.
export function buildAgentMessage(ticket: Pick<Ticket, "subject" | "body">, captures: (ImageFacts | null)[] = []): string {
  const message = `${ticket.subject}\n\n${ticket.body}`;
  if (captures.length === 0) return message; // sans capture : exactement le message d'avant
  return `${message}\n\n<captures>\n${captures.map(describe).join("\n\n")}\n</captures>`;
}

function describe(facts: ImageFacts | null, index: number): string {
  const title = `Capture ${index + 1}`;
  if (!facts) return `${title} : illisible, demande à l'agent du support de l'ouvrir.`;
  return [
    `${title} : ${facts.description}`,
    facts.screen && `- écran : ${facts.screen}`,
    facts.errorMessage && `- message d'erreur : ${facts.errorMessage}`,
    facts.errorCode && `- code d'erreur : ${facts.errorCode}`,
    facts.references.length > 0 && `- références : ${facts.references.join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}