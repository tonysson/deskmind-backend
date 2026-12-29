import { describe, expect, it } from "vitest";
import { FakeLlmProvider, type FakeTurn } from "../../src/llm/fake-llm-provider.js";
import { AnswerGrader } from "../../src/services/answer-grader.js";

const grade = (turn: FakeTurn) => new AnswerGrader(new FakeLlmProvider([turn])).grade("Analyse… Brouillon…");
const list = (...ideas: [string, boolean][]) =>
  JSON.stringify({ problemes: ideas.map(([idee_principale, dans_le_brouillon]) => ({ probleme: "?", idee_principale, dans_le_brouillon })) });

describe("AnswerGrader (9.5b)", () => {
  it("toutes les idées sont dans le brouillon : bonne réponse", async () => {
    expect(await grade(list(["entité", true]))).toEqual({ ok: true, forgotten: [] });
    expect(await grade(list())).toEqual({ ok: true, forgotten: [] });
  });

  it("une seule idée oubliée suffit : mauvaise réponse, et on sait laquelle", async () => {
    expect(await grade(list(["entité", true], ["filtre anti-spam", false]))).toEqual({ ok: false, forgotten: ["filtre anti-spam"] });
  });

  it.each([
    ["illisible", "pas du JSON"],
    ["coupée", { text: list(), stopReason: "max_tokens" as const }],
  ])("note %s : une erreur, jamais une note devinée", async (_name, turn) => {
    await expect(grade(turn)).rejects.toThrow("Note");
  });
});