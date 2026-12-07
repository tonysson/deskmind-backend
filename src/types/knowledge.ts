// Un document de la base de connaissances d'un client de DeskMind (ex. : l'éditeur Factura).
export type Audience = "public" | "internal";

export interface KnowledgeDocument {
  id: string; // ex. "factura/plans-et-tarifs" : identifiant stable, cité dans les réponses
  tenantId: string; // à qui appartient le document → isolation multi-tenant
  title: string;
  product: string;
  version: string;
  audience: Audience; // "internal" = réservé aux agents du support, jamais montré au client final
  lang: string;
  updatedAt: string; // AAAA-MM-JJ
  content: string; // le Markdown, sans l'en-tête
}

// Un morceau de document : c'est l'unité que l'on cherche, puis que l'on met dans le prompt.
export interface KnowledgeChunk {
  id: string; // "factura/plans-et-tarifs#2"
  documentId: string;
  tenantId: string; // recopiés du document : le filtre de sécurité doit marcher au niveau du chunk
  audience: Audience;
  title: string; // titre du document
  section: string; // chemin des titres, ex. "Plans et tarifs Factura > Comparatif des plans"
  text: string;
}