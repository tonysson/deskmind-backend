import type { Response } from "express";

// Prépare une réponse HTTP en Server-Sent Events : la connexion reste ouverte et on y écrit au fil de l'eau.
export function startSse(res: Response): void {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // demande aux proxys (nginx) de ne pas retenir les morceaux
  res.flushHeaders();
}

// Format SSE : "data: <json>" suivi d'une ligne vide.
export function sendSse(res: Response, event: unknown): void {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}