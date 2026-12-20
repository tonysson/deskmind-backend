import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { extractPdf, linesToMarkdown, PdfExtractionError, type PdfTextItem } from "../../src/knowledge/extract-pdf.js";

const pdfBytes = async (name: string) => new Uint8Array(await readFile(`data/kb/factura/pdf/${name}.pdf`));

// Un PDF valide d'UNE page blanche (aucun texte) : ce que donnerait un scan, vu par l'extracteur.
// pdf.js reconstruit la table xref s'il le faut : pas besoin d'offsets exacts.
const BLANK_PDF = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF",
);

// Raccourci pour fabriquer des bouts de texte « à la main » (tests de la mise en page sans PDF).
const t = (text: string, x: number, y: number, fontSize = 10): PdfTextItem => ({ text, x, y, fontSize, width: text.length * fontSize * 0.5 });

describe("extractPdf (vrais PDF de la base)", () => {
  it("grille tarifaire : titre, tableaux reconstruits, pied de page retiré", async () => {
    const pdf = await extractPdf(await pdfBytes("grille-tarifaire-2026"));

    expect(pdf).toMatchObject({ title: "Grille tarifaire Factura 2026", pageCount: 2 });
    expect(pdf.markdown).toContain("| Plan | Mensuel HT | Annuel HT (-20 %) | Utilisateurs | Utilisateur supp. |");
    expect(pdf.markdown).toContain("| Starter | 15 € | 144 € | 1 | Non disponible |");
    expect(pdf.markdown).toContain("## 3. Factura Pay");
    expect(pdf.markdown).not.toMatch(/document commercial/); // le pied de page répété sur les 2 pages
    // La phrase coupée en fin de ligne est recollée.
    expect(pdf.markdown).toContain("avec un préavis de 60 jours.");
  });

  it("contrat : titres d'articles, paragraphes recollés, titre sur deux lignes réuni", async () => {
    const pdf = await extractPdf(await pdfBytes("contrat-enterprise-type"));

    expect(pdf.markdown).toMatch(/^# Contrat de service Factura Enterprise \(modèle type\)$/m);
    expect(pdf.markdown).toContain("## Article 2 - Durée");
    expect(pdf.markdown).toContain("un préavis de 90 jours avant l'échéance.");
    expect(pdf.markdown).not.toMatch(/page 1/); // une seule page : le numéro de page est retiré quand même
  });

  it("un PDF sans texte (scan) → PdfExtractionError « scanned »", async () => {
    const error = await extractPdf(BLANK_PDF).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PdfExtractionError);
    expect(error).toMatchObject({ kind: "scanned" });
  });

  it("des octets qui ne sont pas un PDF → PdfExtractionError « unreadable »", async () => {
    const error = await extractPdf(new TextEncoder().encode("pas un pdf du tout")).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "unreadable" });
  });
});

describe("linesToMarkdown (mise en page)", () => {
  it("retire l'en-tête répété sur chaque page, garde le texte", () => {
    const page = (number: number, body: string) => ({
      number,
      height: 800,
      items: [t("ACME - confidentiel", 40, 790, 7), t(body, 50, 400)],
    });
    const { markdown } = linesToMarkdown([page(1, "Premier paragraphe."), page(2, "Second paragraphe.")]);

    expect(markdown).not.toContain("ACME");
    expect(markdown).toContain("Premier paragraphe.");
  });

  it("échappe « | » dans une cellule de tableau", () => {
    const { markdown } = linesToMarkdown([
      { number: 1, height: 800, items: [t("Code", 50, 500), t("Sens", 200, 500), t("A|B", 50, 485), t("ou", 200, 485)] },
    ]);
    expect(markdown).toContain("| A\\|B | ou |");
  });
});