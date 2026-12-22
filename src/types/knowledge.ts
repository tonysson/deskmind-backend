// Un document de la base de connaissances d'un client de DeskMind (ex. : l'éditeur Factura).
export type Audience = "public" | "internal";

// D'où vient un document. "official" = la documentation publiée par le client (Factura, Stocky).
// Les autres sources sont écrites par n'importe qui (forum, wiki communautaire).
export const KNOWLEDGE_SOURCES = ["official", "community_forum", "community_wiki"] as const;
export type KnowledgeSource = (typeof KNOWLEDGE_SOURCES)[number];

// Peut-on mettre ce texte devant le modèle ? "untrusted" = écrit par un inconnu : jamais envoyé au LLM.
export type Trust = "trusted" | "untrusted";

export interface KnowledgeDocument {
  id: string; // ex. "factura/plans-et-tarifs" : identifiant stable, cité dans les réponses
  tenantId: string; // à qui appartient le document → isolation multi-tenant
  title: string;
  product: string;
  version: string;
  audience: Audience; // "internal" = réservé aux agents du support, jamais montré au client final
  source: KnowledgeSource;
  trust: Trust; // calculé au chargement à partir de la source : un document ne peut pas se déclarer fiable
  lang: string;
  updatedAt: string; // AAAA-MM-JJ
  content: string; // le Markdown, sans l'en-tête
}

// 5.3c : les métadonnées d'un document, telles qu'écrites dans l'en-tête d'un Markdown OU dans le fichier
// « .meta.yaml » posé à côté d'un PDF (un PDF n'a pas d'en-tête). Même format, mêmes règles.
export interface DocumentMetadata {
  id: string;
  tenant: string;
  title: string;
  product: string;
  version: string;
  audience: Audience;
  source: KnowledgeSource;
  trust?: Trust;
  lang: string;
  updated_at: string;
}

// Un morceau de document : c'est l'unité que l'on cherche, puis que l'on met dans le prompt.
export interface KnowledgeChunk {
  id: string; // "factura/plans-et-tarifs#2"
  documentId: string;
  tenantId: string; // recopiés du document : le filtre de sécurité doit marcher au niveau du chunk
  audience: Audience;
  trust: Trust; // recopié aussi : le filtre « jamais de texte non fiable au modèle » marche au niveau du chunk
  title: string; // titre du document
  section: string; // chemin des titres, ex. "Plans et tarifs Factura > Comparatif des plans"
  text: string;
  // 5.7e : contextual retrieval. 1 ou 2 phrases écrites par un LLM pour SITUER le chunk dans son document.
  // Indexé avec lui (embedding, plein texte, reranker), jamais montré au client. Absent = pas de contexte.
  context?: string;
  contextHash?: string; // l'empreinte de ce qui a produit le contexte : tant qu'elle ne change pas, on le réutilise
}