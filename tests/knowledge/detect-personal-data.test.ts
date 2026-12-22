import { readFile } from "node:fs/promises";
import { glob } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { countByKind, detectPersonalData, maskPersonalData } from "../../src/knowledge/detect-personal-data.js";

// Les valeurs ci-dessous sont FICTIVES mais valides (bonnes clés de contrôle) : 4111… est la carte de test
// universelle, l'IBAN est l'exemple publié par les banques françaises, le NIR a une clé calculée.
const CV = [
  "Jean Dupont, 12 rue des Lilas, 69003 Lyon",
  "jean.dupont87@gmail.com · 06 12 34 56 78 · +33 4 72 00 00 00",
  "IBAN FR76 3000 6000 0112 3456 7890 189",
  "N° sécu 1 87 05 69 123 456 40",
  "Carte 4111 1111 1111 1111",
].join("\n");

describe("detectPersonalData", () => {
  it("repère e-mail, téléphones, IBAN, NIR et carte dans un CV", () => {
    expect(countByKind(detectPersonalData(CV))).toEqual({ email: 1, phone: 2, iban: 1, nir: 1, card: 1 });
  });

  it("ne recopie jamais la donnée en entier", () => {
    const previews = detectPersonalData(CV).map((f) => f.preview);
    expect(previews).toContain("j…@gmail.com");
    expect(previews).toContain("FR76…89");
    expect(previews.join(" ")).not.toContain("3000 6000");
  });

  it("ignore ce qui n'identifie personne : adresses de service, SIREN, n° de facture, dates, montants", () => {
    const text = "Écrivez à support@factura.fr ou dpo@factura.example. SIREN 123 456 789, facture F-2026-00042 du 2026-12-20, 1 234,56 €.";
    expect(detectPersonalData(text)).toEqual([]);
  });

  it("la clé de contrôle fait foi : un IBAN, une carte ou un NIR avec une mauvaise clé ne compte pas", () => {
    const text = "FR76 3000 6000 0112 3456 7890 188 · 4111 1111 1111 1112 · 1 87 05 69 123 456 41";
    expect(detectPersonalData(text)).toEqual([]);
  });

  it("repère aussi les secrets : clé d'API et mot de passe écrits (réutilise la clé de sensitive-data.ts)", () => {
    const text = "Clé de prod : fk_live_9f8e7d6c5b4a. Compte admin, mot de passe : Soleil2026!";
    expect(countByKind(detectPersonalData(text))).toEqual({ api_key: 1, password: 1 });
    expect(maskPersonalData(text, detectPersonalData(text))).toBe("Clé de prod : [CLÉ API]. Compte admin, mot de passe : [MOT DE PASSE]");
  });

  it("une phrase de doc sur les mots de passe ou le préfixe des clés n'est pas un secret", () => {
    const text = "Quand le SSO est actif, la connexion par mot de passe est désactivée. Les clés de production commencent par `fk_live_`.";
    expect(detectPersonalData(text)).toEqual([]);
  });

  it("un e-mail collé au mot suivant par l'extraction PDF ne l'avale pas (CV de Teyi)", () => {
    const text = "# jean.dupont87@gmail.comJEAN DUPONT";
    expect(maskPersonalData(text, detectPersonalData(text))).toBe("# [EMAIL]JEAN DUPONT");
  });

  it("masque chaque donnée par son étiquette, le reste du texte intact", () => {
    const text = "Appelez Jean au 06 12 34 56 78 ou jean.dupont87@gmail.com.";
    expect(maskPersonalData(text, detectPersonalData(text))).toBe("Appelez Jean au [TÉLÉPHONE] ou [EMAIL].");
  });

  it("aucun faux positif sur notre base de connaissances (les 31 documents Markdown de data/kb)", async () => {
    const found: string[] = [];
    for await (const file of glob("data/kb/**/*.md")) {
      for (const f of detectPersonalData(await readFile(file, "utf8"))) found.push(`${file} : ${f.kind} ${f.preview}`);
    }
    expect(found).toEqual([]);
  });
});