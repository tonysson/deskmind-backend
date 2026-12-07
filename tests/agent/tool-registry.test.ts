import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTool, ToolError, type ToolContext } from "../../src/agent/tools/tool.js";
import { ToolRegistry } from "../../src/agent/tools/tool-registry.js";

const ctx: ToolContext = { tenantId: "factura", userId: "u1", role: "agent", customerId: "CUS-0042" };

function captureLogs() {
  const lines: Record<string, unknown>[] = [];
  const logger = pino({ level: "info" }, { write: (msg: string) => lines.push(JSON.parse(msg)) });
  return { logger, lines };
}

const echo = defineTool({
  name: "echo",
  description: "Renvoie le texte",
  args: z.object({ text: z.string().min(1) }),
  execute: async (args, c) => ({ text: args.text, tenant: c.tenantId }),
});

function call(name: string, input: unknown) {
  return { id: "toolu_1", name, input };
}

describe("ToolRegistry", () => {
  it("décrit les outils au modèle en JSON Schema", () => {
    const registry = new ToolRegistry([echo], { logger: pino({ level: "silent" }) });

    expect(registry.definitions()).toEqual([
      {
        name: "echo",
        description: "Renvoie le texte",
        inputSchema: { type: "object", properties: { text: { type: "string", minLength: 1 } }, required: ["text"] },
      },
    ]);
  });

    it("ne rend pas obligatoire un argument qui a une valeur par défaut", () => {
    const paged = defineTool({ name: "paged", description: "p", args: z.object({ limit: z.number().default(10) }), execute: async () => ({}) });
    const registry = new ToolRegistry([paged], { logger: pino({ level: "silent" }) });

    expect(registry.definitions()[0]?.inputSchema.required).toBeUndefined();
  });

  it("exécute avec les arguments validés et le contexte du serveur", async () => {
    const registry = new ToolRegistry([echo], { logger: pino({ level: "silent" }) });

    const outcome = await registry.run(call("echo", { text: "bonjour" }), ctx);

    expect(outcome).toEqual({ content: '{"text":"bonjour","tenant":"factura"}', isError: false });
  });

  it("refuse un outil inconnu et des arguments invalides, sans exécuter", async () => {
    const registry = new ToolRegistry([echo], { logger: pino({ level: "silent" }) });

    expect(await registry.run(call("deleteAll", {}), ctx)).toEqual({ content: '{"error":"unknown_tool"}', isError: true });
    const invalid = await registry.run(call("echo", { text: 42 }), ctx);
    expect(invalid.isError).toBe(true);
    expect(JSON.parse(invalid.content)).toMatchObject({ error: "invalid_arguments", issues: [expect.stringContaining("text")] });
  });

  it("renvoie le code d'une erreur attendue, mais cache les détails d'un bug", async () => {
    const { logger, lines } = captureLogs();
    const expected = defineTool({ name: "a", description: "a", args: z.object({}), execute: async () => { throw new ToolError("customer_not_found"); } });
    const bug = defineTool({ name: "b", description: "b", args: z.object({}), execute: async () => { throw new Error("connexion SQL postgres://secret"); } });
    const registry = new ToolRegistry([expected, bug], { logger });

    expect(await registry.run(call("a", {}), ctx)).toEqual({ content: '{"error":"customer_not_found"}', isError: true });
    expect(await registry.run(call("b", {}), ctx)).toEqual({ content: '{"error":"tool_failed"}', isError: true });
    expect(lines.find((l) => l.event === "tool.failed")).toBeDefined(); // le bug est journalisé pour nous
  });

  it("coupe un outil trop lent et lui envoie le signal d'arrêt", async () => {
    let aborted = false;
    const slow = defineTool({
      name: "slow",
      description: "lent",
      args: z.object({}),
      execute: (_a, _c, signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => (aborted = true));
          setTimeout(resolve, 1000);
        }),
    });
    const registry = new ToolRegistry([slow], { logger: pino({ level: "silent" }), timeoutMs: 20 });

    expect(await registry.run(call("slow", {}), ctx)).toEqual({ content: '{"error":"timeout"}', isError: true });
    expect(aborted).toBe(true);
  });

  it("journalise chaque appel sans ses arguments", async () => {
    const { logger, lines } = captureLogs();
    const registry = new ToolRegistry([echo], { logger });

    await registry.run(call("echo", { text: "IBAN FR76 1234" }), ctx);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: "tool.call", tool: "echo", tenantId: "factura", isError: false });
    expect(JSON.stringify(lines[0])).not.toContain("IBAN");
  });
});