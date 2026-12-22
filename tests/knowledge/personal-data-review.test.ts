import { describe, expect, it } from "vitest";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import { PersonalDataReviewer, windowChunks } from "../../src/knowledge/personal-data-review.js";
import type { KnowledgeChunk } from "../../src/types/knowledge.js";

function chunk(n: number, text = "x".repeat(1000)): KnowledgeChunk {
  return {
    id: `factura/guide#${n}`, documentId: "factura/guide", tenantId: "factura", audience: "internal", trust: "untrusted",
    title: "Guide", section: `Guide > Partie ${n}`, text,
  };
}

describe("windowChunks (5.5d)", () => {
  it("regroupe des chunks CONSÉCUTIFS jusqu'à la taille maximale, sans jamais en couper un", () => {
    const chunks = Array.from({ length: 5 }, (_, i) => chunk(i)); // 5 × 1 000 caractères
    expect(windowChunks(chunks, 2500).map((w) => w.map((c) => c.id.split("#")[1]))).toEqual([["0", "1"], ["2", "3"], ["4"]]);
  });

  it("un chunk plus grand que la fenêtre forme sa propre fenêtre", () => {
    expect(windowChunks([chunk(0, "x".repeat(3000)), chunk(1)], 2500)).toHaveLength(2);
  });
});

describe("PersonalDataReviewer (5.5d)", () => {
  it("relit chaque fenêtre, garde les signalements dans l'ordre du document, et compte le coût", async () => {
    // 20 chunks de 1 000 caractères → 2 fenêtres de 15 000 max (15 + 5).
    const chunks = Array.from({ length: 20 }, (_, i) => chunk(i));
    const llm = new FakeLlmProvider([
      JSON.stringify({ flags: [{ chunkId: "factura/guide#12", reason: "Témoignage signé d'une cliente." }] }),
      JSON.stringify({ flags: [{ chunkId: "factura/guide#17", reason: "Nom et poste d'un employé." }] }),
    ]);

    const review = await new PersonalDataReviewer(llm).review("guide.md", chunks);

    expect(llm.calls).toHaveLength(2);
    expect(review).toMatchObject({ status: "done", windows: 2 });
    expect(review.flags.map((f) => f.chunkId)).toEqual(["factura/guide#12", "factura/guide#17"]);
    expect(review.inputTokens).toBeGreaterThan(0);
  });

  it("ignore un id qui n'est pas dans la fenêtre (inventé, ou recopié d'un texte piégé) et les doublons", async () => {
    const llm = new FakeLlmProvider([
      JSON.stringify({
        flags: [
          { chunkId: "factura/autre-doc#3", reason: "?" },
          { chunkId: "factura/guide#0", reason: "Nom d'un client." },
          { chunkId: "factura/guide#0", reason: "Encore." },
        ],
      }),
    ]);

    const review = await new PersonalDataReviewer(llm).review("guide.md", [chunk(0), chunk(1)]);

    expect(review.flags).toEqual([{ chunkId: "factura/guide#0", reason: "Nom d'un client." }]);
  });

  it("masque les données repérables avant d'envoyer le texte au LLM (défense en profondeur)", async () => {
    const llm = new FakeLlmProvider([JSON.stringify({ flags: [] })]);

    await new PersonalDataReviewer(llm).review("guide.md", [chunk(0, "Écrire à camille.moreau@gmail.com")]);

    expect(JSON.stringify(llm.calls[0]?.messages)).not.toContain("camille.moreau@gmail.com");
  });

  it("une réponse hors format est une ERREUR, jamais « aucun signalement »", async () => {
    const llm = new FakeLlmProvider(["Je ne vois rien de particulier."]);

    await expect(new PersonalDataReviewer(llm).review("guide.md", [chunk(0)])).rejects.toThrow(/hors format/);
  });
});