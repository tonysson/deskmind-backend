import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "../errors.js";
import { authOf } from "../middlewares/authenticate.js";
import { DOCUMENT_FILTERS } from "../repositories/knowledge-document-repository.js";
import type { KnowledgeDocumentService } from "../services/knowledge-document-service.js";

export interface KnowledgeDocumentControllerDeps {
  knowledgeDocumentService: KnowledgeDocumentService;
}

// 5.3c-2 : le champ « audience » du formulaire d'import (PDF seulement). Absent → « internal » (prudent).
const uploadBody = z.object({ audience: z.enum(["public", "internal"]).default("internal") });

// Un id de document : « factura/plans-et-tarifs ». Le front l'encode dans l'URL (%2F).
const documentIdParam = z.string().trim().min(3).max(200);

// 5.2d : ?limit=25&after=…&filter=pending_review. 5.2e : before= (page précédente) et q= (recherche).
// Tout est borné : un client ne demande jamais 1 million de lignes, ni une recherche de 10 Ko.
const listQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    after: z.string().max(500).optional(),
    before: z.string().max(500).optional(),
    filter: z.enum(DOCUMENT_FILTERS).default("all"),
    q: z.string().trim().max(100).optional(),
  })
  .refine((v) => !(v.after && v.before), { message: "after et before sont exclusifs" });

// 5.4a : ?limit=20&after=… pour l'explorateur de chunks. « Charger plus » : on ne revient jamais en arrière.
const chunksQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  after: z.string().max(100).optional(),
});

function idOf(req: Request<{ id: string }>): string {
  const parsed = documentIdParam.safeParse(req.params.id);
  if (!parsed.success) throw new ValidationError("identifiant de document invalide");
  return parsed.data;
}

// 5.1d-2 : le HTTP de l'import. Le fichier arrive par multer (req.file) ; le service ne voit qu'un Buffer.
export function createKnowledgeDocumentController({ knowledgeDocumentService: service }: KnowledgeDocumentControllerDeps) {
  return {
    upload: async (req: Request, res: Response) => {
      if (!req.file) throw new ValidationError("Fichier manquant (champ « file » d'un formulaire multipart)");
      const body = uploadBody.safeParse(req.body ?? {});
      if (!body.success) throw new ValidationError("audience invalide (public ou internal)");
      const result = await service.submit(authOf(res), { originalName: req.file.originalname, bytes: req.file.buffer }, body.data);
      // 202 Accepted : « reçu, le travail se fait plus tard ». 200 : le même fichier était déjà là.
      res.status(result.queued ? 202 : 200).json(result);
    },
    list: async (req: Request, res: Response) => {
      const parsed = listQuery.safeParse(req.query);
      if (!parsed.success) throw new ValidationError("paramètres de liste invalides (limit 1-100, filter connu, after OU before)");
      const { limit, after, before, filter, q } = parsed.data;
      const cursor = after ? { value: after, direction: "after" as const } : before ? { value: before, direction: "before" as const } : undefined;
      res.json(await service.list(authOf(res), { limit, filter, ...(cursor && { cursor }), ...(q && { search: q }) }));
    },
    get: async (req: Request<{ id: string }>, res: Response) => {
      res.json(await service.get(authOf(res), idOf(req)));
    },
    chunks: async (req: Request<{ id: string }>, res: Response) => {
      const parsed = chunksQuery.safeParse(req.query);
      if (!parsed.success) throw new ValidationError("paramètres invalides (limit 1-50)");
      const { limit, after } = parsed.data;
      res.json(await service.listChunks(authOf(res), idOf(req), { limit, ...(after && { after }) }));
    },
    publish: async (req: Request<{ id: string }>, res: Response) => {
      res.json(await service.publish(authOf(res), idOf(req)));
    },
    remove: async (req: Request<{ id: string }>, res: Response) => {
      await service.remove(authOf(res), idOf(req));
      res.status(204).end();
    },
  };
}