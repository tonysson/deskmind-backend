import { EventEmitter } from "node:events";
import type { Response } from "express";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startSse } from "../../src/http/sse.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

// 8.5d : une réponse silencieuse donne un signe de vie, et s'arrête avec la connexion.
it("envoie un signe de vie toutes les 15 s, jusqu'à la fermeture", () => {
  const written: string[] = [];
  const res = Object.assign(new EventEmitter(), {
    status: () => res,
    setHeader: () => res,
    flushHeaders: () => {},
    write: (chunk: string) => written.push(chunk),
  });
  startSse(res as unknown as Response);
  vi.advanceTimersByTime(45_000);
  expect(written).toEqual([": ping\n\n", ": ping\n\n", ": ping\n\n"]);

  res.emit("close");
  vi.advanceTimersByTime(60_000);
  expect(written).toHaveLength(3);
});