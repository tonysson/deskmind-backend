import type { z } from "zod";
import type { Role } from "../../auth/auth-context.js";

// QUI agit et SUR QUOI. Rempli par le serveur (jeton + ticket), JAMAIS par le modèle.
export interface ToolContext {
  tenantId: string;
  userId: string;
  role: Role;
  ticketId?: string;
  customerId?: string; // le client du ticket en cours
}

// Une erreur ATTENDUE (client introuvable, pas de client sur le ticket…). Son code est renvoyé au modèle,
// qui peut en tenir compte. Toute autre erreur est un bug : le modèle ne reçoit que "tool_failed".
export class ToolError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

// Un outil = ce qu'on décrit au modèle (nom, description, schéma) + ce que NOTRE code exécute.
export interface Tool {
  name: string;
  description: string; // QUAND l'utiliser, et quand ne pas l'utiliser : le modèle choisit en lisant ceci
  args: z.ZodType; // sert deux fois : décrire au modèle, puis valider sa proposition
  execute(args: unknown, ctx: ToolContext, signal: AbortSignal): Promise<unknown>;
}

// Aide au typage : dans execute, `args` a le type déduit du schéma zod.
export function defineTool<S extends z.ZodType>(spec: {
  name: string;
  description: string;
  args: S;
  execute(args: z.output<S>, ctx: ToolContext, signal: AbortSignal): Promise<unknown>;
}): Tool {
  return spec;
}