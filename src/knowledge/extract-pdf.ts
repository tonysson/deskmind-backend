import { getDocumentProxy, getMeta } from "unpdf";

// 5.3b : PDF → Markdown, pour réutiliser TOUT le reste du pipeline (chunker mdast, empreintes, embeddings).
//
// Un PDF ne contient ni paragraphes, ni titres, ni tableaux : seulement des bouts de texte posés à des
// coordonnées (x, y) avec une taille de police. On reconstruit la structure avec la mise en page :
//   - mêmes y                         → une LIGNE
//   - grand trou horizontal           → une nouvelle CELLULE (colonnes d'un tableau)
//   - police plus grande que le texte → un TITRE (#, ##, ###)
//   - lignes consécutives à 2+ cellules → un TABLEAU Markdown (1re ligne = en-têtes)
//   - lignes proches, même police     → un PARAGRAPHE (on recolle les lignes coupées)
//   - même ligne dans la marge de chaque page → en-tête / pied de page, supprimé
// Ce sont des heuristiques : elles marchent sur les PDF « propres » (exports de logiciels).
// Un PDF en deux colonnes ou un tableau sans espacement net peut les tromper (voir les limites dans la fiche).

// Un bout de texte tel que pdf.js le donne, réduit à ce qui nous sert.
export interface PdfTextItem {
  text: string;
  x: number; // abscisse du début (points PDF, origine en bas à gauche)
  y: number; // ordonnée de la ligne de base
  width: number;
  fontSize: number;
}

export interface PdfPage {
  number: number; // 1, 2, 3…
  height: number;
  items: PdfTextItem[];
}

export interface ExtractedPdf {
  title: string | null; // métadonnées du PDF, sinon le 1er titre trouvé
  markdown: string;
  pageCount: number;
  charCount: number; // caractères extraits (hors espaces) : sert à détecter un PDF scanné
}

// "scanned" : pas de texte (une image) → il faudrait de l'OCR. "unreadable" : fichier abîmé, chiffré…
// "too_long" (5.3c) : trop de pages, on ne bloque pas le worker pendant des minutes sur un seul fichier.
export type PdfErrorKind = "scanned" | "unreadable" | "too_long";

// 5.3c : au-delà, le PDF est refusé (règle simple, annoncée à l'admin, vérifiée AVANT de lire les pages).
export const MAX_PDF_PAGES = 200;

export class PdfExtractionError extends Error {
  constructor(
    readonly kind: PdfErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "PdfExtractionError";
  }
}

// En dessous, on considère que la page est une image (scan, photo) : il n'y a rien à indexer.
const MIN_CHARS_PER_PAGE = 30;

interface Line {
  y: number;
  x: number;
  fontSize: number;
  cells: string[];
}

// 1) Les bouts de texte d'une page → des lignes, chacune découpée en cellules.
function toLines(items: PdfTextItem[]): Line[] {
  const visible = items.filter((item) => item.text.trim() !== "");
  // Du haut vers le bas (y décroissant en PDF), puis de gauche à droite.
  visible.sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: (Line & { lastItem: PdfTextItem })[] = [];
  for (const item of visible) {
    const line = lines.at(-1);
    // Même ligne si la ligne de base est à moins d'un tiers de la police (petites variations d'arrondi).
    if (line && Math.abs(line.y - item.y) <= item.fontSize / 3) {
      const previous = line.lastItem;
      const gap = item.x - (previous.x + previous.width);
      // Une espace entre deux mots fait ≈ 0,25 × la police ; un trou de plus de 0,8 × la police = une autre colonne.
      if (gap > item.fontSize * 0.8) line.cells.push(item.text.trim());
      else line.cells[line.cells.length - 1] += (gap > item.fontSize * 0.15 ? " " : "") + item.text.trim();
      line.lastItem = item;
      line.fontSize = Math.max(line.fontSize, item.fontSize);
    } else {
      lines.push({ y: item.y, x: item.x, fontSize: item.fontSize, cells: [item.text.trim()], lastItem: item });
    }
  }
  return lines.map(({ y, x, fontSize, cells }) => ({ y, x, fontSize, cells }));
}

// 2) En-têtes et pieds de page : une ligne dans la marge haute ou basse qui revient sur la plupart des pages
// (chiffres ignorés : « page 1 », « page 2 »… comptent comme la même ligne). Sur un PDF d'une seule page,
// on ne peut pas voir de répétition : on retire alors seulement les numéros de page évidents.
const MARGIN = 0.07; // 7 % de la hauteur, en haut et en bas
const PAGE_NUMBER = /\bpage\s*\d+(\s*(\/|sur|of)\s*\d+)?\s*$/i;

function normalize(line: Line): string {
  return line.cells.join(" ").replace(/\d+/g, "#").toLowerCase();
}

function removeRunningLines(pages: { height: number; lines: Line[] }[]): Line[][] {
  const inMargin = (line: Line, height: number) => line.y < height * MARGIN || line.y > height * (1 - MARGIN);
  const seen = new Map<string, number>();
  for (const page of pages) {
    const keys = new Set(page.lines.filter((l) => inMargin(l, page.height)).map(normalize));
    for (const key of keys) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return pages.map((page) =>
    page.lines.filter((line) => {
      if (!inMargin(line, page.height)) return true;
      const repeated = pages.length >= 2 && (seen.get(normalize(line)) ?? 0) >= Math.ceil(pages.length / 2);
      return !repeated && !PAGE_NUMBER.test(line.cells.join(" "));
    }),
  );
}

// La taille du TEXTE COURANT : celle qui porte le plus de caractères, hors tableaux (un document fait
// surtout de tableaux en petite police ferait sinon passer ses paragraphes pour des titres).
function bodyFontSize(lines: Line[]): number {
  const chars = new Map<number, number>();
  const textLines = lines.filter((line) => line.cells.length === 1);
  for (const line of textLines.length > 0 ? textLines : lines) {
    const size = Math.round(line.fontSize);
    chars.set(size, (chars.get(size) ?? 0) + line.cells.join(" ").length);
  }
  return [...chars.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
}

// Dans une cellule de tableau Markdown, « | » couperait la colonne : on l'échappe.
const cell = (text: string) => text.replace(/\|/g, "\\|");

// 3) Les lignes de tout le document → des blocs Markdown.
export function linesToMarkdown(pages: PdfPage[]): { markdown: string; firstHeading: string | null } {
  const cleaned = removeRunningLines(pages.map((p) => ({ height: p.height, lines: toLines(p.items) })));
  const all = cleaned.flat();
  const body = bodyFontSize(all);

  // Les tailles de titres, de la plus grande à la plus petite → #, ##, ### (au plus 3 niveaux).
  const isHeading = (line: Line) => line.cells.length === 1 && line.fontSize >= body * 1.2 && line.cells[0]!.length <= 150;
  const headingSizes = [...new Set(all.filter(isHeading).map((l) => Math.round(l.fontSize)))].sort((a, b) => b - a);
  const level = (line: Line) => Math.min(headingSizes.indexOf(Math.round(line.fontSize)) + 1, 3);

  const blocks: string[] = [];
  let lastHeadingLine: Line | null = null;
  let table: string[][] = [];
  let paragraph: Line[] = [];

  const flushTable = () => {
    if (table.length === 0) return;
    const width = Math.max(...table.map((row) => row.length));
    const row = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cell(cells[i] ?? "")).join(" | ")} |`;
    blocks.push([row(table[0]!), `|${" --- |".repeat(width)}`, ...table.slice(1).map(row)].join("\n"));
    table = [];
  };
  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    blocks.push(paragraph.map((l) => l.cells[0]).join(" "));
    paragraph = [];
  };

  for (const lines of cleaned) {
    for (const line of lines) {
      if (line.cells.length >= 2) {
        flushParagraph();
        table.push(line.cells);
        continue;
      }
      flushTable();
      const text = line.cells[0]!;

      if (isHeading(line)) {
        flushParagraph();
        const previous = blocks.at(-1);
        const prefix = "#".repeat(level(line)) + " ";
        // Un titre trop long passe à la ligne : on recolle les deux morceaux (même taille, juste dessous).
        const wrapped =
          lastHeadingLine !== null && lastHeadingLine.fontSize === line.fontSize && lastHeadingLine.y - line.y <= line.fontSize * 1.6;
        if (previous?.startsWith(prefix) && wrapped) {
          blocks[blocks.length - 1] = `${previous} ${text}`;
        } else {
          blocks.push(prefix + text);
        }
        lastHeadingLine = line;
        continue;
      }
      lastHeadingLine = null;

      // Même paragraphe si la ligne suit de près la précédente (interligne normal ≈ 1,2 × la police).
      const previous = paragraph.at(-1);
      if (previous && (previous.y - line.y > line.fontSize * 1.6 || previous.fontSize !== line.fontSize)) flushParagraph();
      paragraph.push(line);
    }
    // Un paragraphe peut continuer sur la page suivante : on ne coupe PAS au changement de page,
    // mais la comparaison des y n'a plus de sens → on remet la référence de la page suivante à zéro.
    if (paragraph.length > 0) paragraph[paragraph.length - 1] = { ...paragraph.at(-1)!, y: Number.POSITIVE_INFINITY };
  }
  flushTable();
  flushParagraph();

  const firstHeading = blocks.find((b) => b.startsWith("#"))?.replace(/^#+ /, "") ?? null;
  return { markdown: blocks.join("\n\n"), firstHeading };
}

// 5.3c-2 : un coup d'œil RAPIDE, pendant la requête d'import : le fichier s'ouvre-t-il, combien de pages,
// quel titre ? On ne lit PAS le texte des pages (c'est le travail du worker) : quelques millisecondes,
// et l'admin a tout de suite un 400 pour un fichier abîmé ou trop long.
export async function inspectPdf(bytes: Uint8Array): Promise<{ title: string | null; pageCount: number }> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(bytes.slice());
  } catch (error) {
    throw new PdfExtractionError("unreadable", `PDF illisible (${error instanceof Error ? error.message : "format inconnu"})`);
  }
  try {
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new PdfExtractionError("too_long", `PDF trop long (${pdf.numPages} pages, ${MAX_PDF_PAGES} au maximum)`);
    }
    const { info } = await getMeta(pdf);
    const title = typeof info?.Title === "string" && info.Title.trim() ? info.Title.trim() : null;
    return { title, pageCount: pdf.numPages };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

// 4) L'entrée publique : des octets PDF (fichier du dépôt OU upload) → Markdown.
export async function extractPdf(bytes: Uint8Array): Promise<ExtractedPdf> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    // pdf.js « consomme » le tableau qu'on lui passe : on lui donne une copie.
    pdf = await getDocumentProxy(bytes.slice());
  } catch (error) {
    throw new PdfExtractionError("unreadable", `PDF illisible (${error instanceof Error ? error.message : "format inconnu"})`);
  }

  try {
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new PdfExtractionError("too_long", `PDF trop long (${pdf.numPages} pages, ${MAX_PDF_PAGES} au maximum)`);
    }
    const { info } = await getMeta(pdf);
    const pages: PdfPage[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const items: PdfTextItem[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue; // les « marqueurs » de contenu n'ont pas de texte
        // transform = [a, b, c, d, x, y] : a (ou d) = taille de la police, (x, y) = position.
        const [a, , , d, x, y] = item.transform as number[];
        items.push({ text: item.str, x: x!, y: y!, width: item.width, fontSize: Math.abs(d! || a!) });
      }
      pages.push({ number, height: page.getViewport({ scale: 1 }).height, items });
      page.cleanup();
    }

    const charCount = pages.reduce((sum, p) => sum + p.items.reduce((s, i) => s + i.text.replace(/\s/g, "").length, 0), 0);
    if (charCount < MIN_CHARS_PER_PAGE * pages.length) {
      throw new PdfExtractionError("scanned", "PDF sans texte lisible (probablement scanné) : la reconnaissance de caractères (OCR) n'est pas gérée");
    }

    const { markdown, firstHeading } = linesToMarkdown(pages);
    const metaTitle = typeof info?.Title === "string" ? info.Title.trim() : "";
    return { title: metaTitle || firstHeading, markdown, pageCount: pages.length, charCount };
  } finally {
    await pdf.loadingTask.destroy(); // libère la mémoire de pdf.js
  }
}