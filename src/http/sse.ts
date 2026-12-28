import type { Response } from "express";

// 8.5d : un répartiteur de charge coupe une connexion restée 60 s sans un octet. L'agent peut réfléchir plus longtemps.
const HEARTBEAT_MS = 15_000;

// Prépare une réponse HTTP en Server-Sent Events : la connexion reste ouverte et on y écrit au fil de l'eau.
export function startSse(res: Response): void {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // demande aux proxys (nginx) de ne pas retenir les morceaux
  res.flushHeaders();

  // 8.5d : le signe de vie. Une ligne qui commence par « : » est un commentaire SSE : le navigateur l'ignore.
  const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
  res.once("close", () => clearInterval(heartbeat)); // réponse finie, ou client parti
}

// Format SSE : "data: <json>" suivi d'une ligne vide.
export function sendSse(res: Response, event: unknown): void {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}