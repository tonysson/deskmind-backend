import { AsyncLocalStorage } from "node:async_hooks";

// Ce qu'on sait de la requête en cours. Rempli au fil du traitement.
export interface RequestContext {
  requestId: string;
  tenantId?: string;
  userId?: string;
  degraded?: boolean; // 5.8b : la réécriture ou le reranking s'est replié : la réponse ne va pas dans le cache
}

const storage = new AsyncLocalStorage<RequestContext>();

// Exécute fn « à l'intérieur » d'un contexte : tout le code appelé (même async) y a accès.
export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

// Le contexte de la requête en cours, ou undefined hors requête (script, test…).
export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}