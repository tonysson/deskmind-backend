import { describe, expect, it } from "vitest";
import { CLASSIFY_EXCERPT_CHARS, DocumentClassifier, parseClassification } from "../../src/knowledge/document-classifier.js";
import { FakeLlmProvider } from "../../src/llm/fake-llm-provider.js";
import { LlmError } from "../../src/llm/llm-error.js";

const verdict = (supportDocument: boolean, aboutPerson: boolean, suspiciousInstructions = false) =>
  JSON.stringify({ supportDocument, aboutPerson, suspiciousInstructions, kind: supportDocument ? "guide utilisateur" : "CV", reason: "test" });

describe("DocumentClassifier", () => {
  it("accepte un document de support qui ne porte sur personne", async () => {
    const result = await new DocumentClassifier(new FakeLlmProvider([verdict(true, false)])).classify("guide.md", "# Guide");
    expect(result.accepted).toBe(true);
  });

  it("refuse si ce n'est pas du support, OU si ça porte sur une personne (c'est NOTRE code qui décide)", async () => {
    expect((await new DocumentClassifier(new FakeLlmProvider([verdict(false, true)])).classify("cv.pdf", "x")).accepted).toBe(false);
    expect((await new DocumentClassifier(new FakeLlmProvider([verdict(true, true)])).classify("x.md", "x")).accepted).toBe(false);
  });

  it("refuse un document de support qui contient des consignes pour une IA (injection)", async () => {
    const llm = new FakeLlmProvider([verdict(true, false, true)]);
    expect((await new DocumentClassifier(llm).classify("forum.md", "x")).accepted).toBe(false);
  });

  it("n'envoie au LLM que le début du texte, données personnelles MASQUÉES, avec un schéma de sortie", async () => {
    const llm = new FakeLlmProvider([verdict(false, true)]);
    const text = `Jean, 06 12 34 56 78, jean.dupont87@gmail.com\n${"x".repeat(10_000)}`;
    await new DocumentClassifier(llm).classify("cv.md", text);
    const sent = String(llm.calls[0]!.messages[0]!.content);
    expect(sent).toContain("[TÉLÉPHONE]");
    expect(sent).not.toContain("06 12 34 56 78");
    expect(sent).not.toContain("jean.dupont87");
    expect(sent.length).toBeLessThan(CLASSIFY_EXCERPT_CHARS + 200);
    expect(llm.calls[0]!.outputSchema).toMatchObject({ type: "object", required: ["supportDocument", "aboutPerson", "suspiciousInstructions", "kind", "reason"] });
  });

  it("une sortie coupée ou hors format est une erreur, jamais un verdict deviné", async () => {
    const cut = new FakeLlmProvider([{ text: '{"supportDocument": tr', stopReason: "max_tokens" }]);
    await expect(new DocumentClassifier(cut).classify("x.md", "x")).rejects.toBeInstanceOf(LlmError);
    expect(() => parseClassification('{"supportDocument": "oui"}')).toThrow(LlmError);
  });
});