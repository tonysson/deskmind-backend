import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { KnowledgeDocument } from "../types/knowledge.js";

// L'en-tête YAML entre deux lignes "---". \r? : les fichiers peuvent avoir des fins de ligne Windows (CRLF).
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

// On ne fait pas confiance au fichier : chaque champ est vérifié.
const frontmatterSchema = z.object({
  id: z.string().min(1),
  tenant: z.string().min(1),
  title: z.string().min(1),
  product: z.string().min(1),
  version: z.string().min(1),
  audience: z.enum(["public", "internal"]),
  lang: z.string().min(2),
  updated_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export function parseKnowledgeDocument(raw: string, source: string): KnowledgeDocument {
  const match = FRONTMATTER.exec(raw);
  if (!match?.[1]) throw new Error(`${source} : en-tête (frontmatter) manquant`);

  const result = frontmatterSchema.safeParse(parseYaml(match[1]));
  if (!result.success) {
    throw new Error(`${source} : en-tête invalide (${z.prettifyError(result.error)})`);
  }

  const meta = result.data;
  return {
    id: meta.id,
    tenantId: meta.tenant,
    title: meta.title,
    product: meta.product,
    version: meta.version,
    audience: meta.audience,
    lang: meta.lang,
    updatedAt: meta.updated_at,
    content: raw.slice(match[0].length).trim(),
  };
}