import { pino, type Logger } from "pino";

export type { Logger };

export function createLogger(env: NodeJS.ProcessEnv): Logger {
  return pino({
    level: env.LOG_LEVEL ?? "info",
    // Filet de sécurité : ces champs ne doivent JAMAIS apparaître en clair dans les logs.
    redact: ["authorization", "*.authorization", "token", "*.token", "apiKey"],
    // En dev, une sortie lisible par un humain. En production, du JSON brut, une ligne par événement.
    ...(env.LOG_PRETTY === "true" ? { transport: { target: "pino-pretty" } } : {}),
  });
}