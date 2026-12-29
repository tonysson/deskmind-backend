import { describe, expect, it } from "vitest";
import { checkMemoryRun } from "../../src/evals/memory-cases.js";
import { TEAM_CASES } from "../../src/evals/team-cases.js";

const check = (name: string, draft: string) =>
  checkMemoryRun(TEAM_CASES.find((c) => c.name === name)!, { answer: `Analyse : ok\nBrouillon pour le client : ${draft}`, toolCalls: [], requests: 0 });

describe("les tickets à deux problèmes (9.4b)", () => {
  it.each([
    ["pdf + relances", "Y a-t-il une image dans le champ « Notes » ? Utilisez-vous un logiciel de comptabilité relié à Factura ?"],
    ["relance + virement", "Un virement n'est pas détecté : marquez la facture comme payée. Le changement d'IBAN bloque les virements pendant 72 heures."],
    ["webhook + import", "Votre serveur répond-il en moins de 10 secondes ? Enregistrez le fichier en CSV UTF-8."],
    ["numéro + e-mails", "Votre liste est-elle filtrée sur une seule entité ? Son service informatique peut vérifier la quarantaine."],
  ])("%s : les deux pistes, c'est réussi ; une seule, non", (name, draft) => {
    expect(check(name, draft)).toBe("");
    for (const half of draft.split(/(?<=[?.]) /).filter((s) => s.length > 10)) {
      expect(check(name, half), half).toContain("ne donne pas la piste");
    }
  });
});