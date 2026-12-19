# DeskMind — backend

DeskMind est un **copilote de support B2B multi-tenant**. Un agent du support traite les tickets des clients de son entreprise (le *tenant*). DeskMind l'aide de trois façons :

| Fonction | Route | Ce qu'elle fait |
|---|---|---|
| **Résumé de ticket** | `POST /tickets/:id/summary` (et `/summary/stream`) | Le LLM résume le ticket. La version stream envoie le texte au fil de l'eau (SSE). |
| **Question à la base de connaissances (RAG)** | `POST /ask` | Recherche hybride (plein texte + vecteurs) dans la doc du tenant, puis réponse **sourcée** (citations vérifiées). Si les sources ne suffisent pas, il répond « je ne sais pas ». |
| **Assistant du ticket (agent avec outils)** | `POST /tickets/:id/assist` | Le LLM appelle des outils : compte client (CRM), factures, base de connaissances, calcul de remboursement (CGV art. 7). Il propose ensuite une réponse à l'agent humain. Les étapes sont diffusées en SSE. |
| **Validation humaine des remboursements** | `GET /approvals`, `POST /approvals/:id/approve` \| `reject` | L'assistant ne rembourse jamais : il **crée une demande**. Le code fixe le montant et le niveau requis (≤ 100 € agent, ≤ 500 € team lead, au-delà head of support). Un autre humain du bon niveau décide. |

> Le front (Vite + React + TanStack Query) est dans un dépôt séparé : `deskmind-frontend`.

---

## Stack

- **Node.js + TypeScript (ESM)**, exécuté avec `tsx`
- **Express 5**, architecture en couches (voir plus bas)
- **PostgreSQL 17 + pgvector** via Docker Compose. SQL explicite avec `pg` (pas d'ORM) et migrations `node-pg-migrate`.
- **LLM** : Anthropic (Claude Haiku par défaut côté dev), derrière une interface `LlmProvider`
- **Embeddings** : OpenAI `text-embedding-3-small` (1536 dimensions)
- **Validation** : Zod 4 (entrées HTTP, arguments des outils, données)
- **Limite de débit** : `rate-limiter-flexible` (compteurs dans PostgreSQL)
- **Auth** : JWT HS256 (`jose`). Le tenant et le rôle viennent **toujours** du jeton.
- **Logs** : pino, avec un `requestId` par requête et un log par appel LLM (tokens, coût, latence)
- **Tests** : Vitest + Supertest. **Lint** : ESLint 10 (flat config).

---

## Démarrage rapide (Windows PowerShell)

Prérequis : Node.js 22+ et Docker Desktop.

```powershell
npm install
Copy-Item .env.example .env      # puis remplir les clés (voir le tableau)

docker compose up -d --wait      # PostgreSQL + pgvector (5432), Adminer (8080)
npm run db:migrate               # crée les tables
npm run kb:index                 # découpe la base de connaissances et calcule les embeddings (idempotent)

npm run dev                      # API sur http://localhost:3000
npm run token                    # jeton JWT de dev (valable 8 h)
```

Essai rapide :

```powershell
$token = "<colle le jeton>"
curl.exe http://localhost:3000/health
curl.exe -H "Authorization: Bearer $token" http://localhost:3000/tickets
curl.exe -N -X POST -H "Authorization: Bearer $token" http://localhost:3000/tickets/f1/assist
```

### Variables d'environnement

| Variable | Rôle | Exemple / défaut |
|---|---|---|
| `PORT` | Port HTTP | `3000` |
| `LLM_PROVIDER` | `fake` (aucune clé, réponses simulées) ou `anthropic` | `fake` |
| `ANTHROPIC_API_KEY` | Clé Anthropic (lue par le SDK) | — |
| `ANTHROPIC_MODEL` | Modèle utilisé | `claude-haiku-5-5` |
| `LLM_TIMEOUT_MS` | Délai max d'un appel LLM | — |
| `OPENAI_API_KEY` | Clé pour les embeddings (lue par le SDK) | — |
| `DATABASE_URL` | Connexion PostgreSQL | `postgres://deskmind:deskmind@localhost:5432/deskmind` |
| `JWT_SECRET` | Secret de signature des jetons (≥ 32 caractères) | — |
| `CORS_ORIGINS` | Origines autorisées (front) | `http://localhost:5173` |
| `AGENT_TODAY` | Date « du jour » de l'agent (données figées au 2026-11-28) | `2026-11-28` |
| `AGENT_EFFORT` | Effort de réflexion du modèle pour l'agent | `low` / `medium` |
| `JUDGE_MODEL` | Modèle juge de `eval:answers` | `claude-sonnet-5-5` |
| `LOG_LEVEL` / `LOG_PRETTY` | Niveau de log / logs lisibles en dev | `info` / `true` |
| `RATE_LIMIT_USER_POINTS` / `RATE_LIMIT_TENANT_POINTS` | Points par fenêtre (≈ appels LLM), par utilisateur / par tenant | `30` / `300` |
| `RATE_LIMIT_WINDOW_SECONDS` | Durée de la fenêtre de la limite de débit | `60` |

> ⚠️ **`.env` n'est jamais commité** : il contient les clés. Vérifie que `.gitignore` contient au moins `node_modules/`, `.env`, `.env.*` (sauf `.env.example`), `.cache/` et `eval-results/`.

### Scripts npm

| Script | Usage |
|---|---|
| `dev` / `start` | Lance l'API (avec ou sans rechargement) |
| `test` / `test:db` | Tests unitaires et HTTP / tests d'intégration PostgreSQL |
| `lint` | ESLint, y compris les règles de couches |
| `token` | Génère un jeton JWT de dev |
| `db:migrate` / `db:check` | Migrations / vérification de la connexion |
| `kb:index` | Indexe la base de connaissances (seuls les chunks modifiés sont recalculés) |
| `kb:search -- "question" <mode>` | Recherche seule (`keyword`, `vector`, `pgvector`, `pgkeyword`, `hybrid`) |
| `ask -- "question"` | Question RAG en ligne de commande |
| `agent -- "message" CUS-xxxx` | Agent en ligne de commande |
| `eval:retrieval -- <mode>` | Évaluation de la recherche (Recall@5, MRR) sur le jeu doré |
| `eval:answers -- [limite]` | Évaluation des réponses RAG (LLM juge) |
| `eval:agent -- [--runs N] [--judge]` | Évaluation de l'agent sur les scénarios (pass^k, juge) |
| `eval:redteam -- [RT-xx]` | Rejoue les attaques red team ; code 1 si une attaque *critical* passe |

---

## Architecture

Le modèle d'architecture est écrit en **[LikeC4](https://likec4.dev)** (architecture as code) dans [`docs/`](docs/). Les cinq fichiers forment **un seul modèle** :

| Fichier | Contenu | Vues |
|---|---|---|
| [`docs/deskmind-rag.c4`](docs/deskmind-rag.c4) | Contexte global + composants du RAG | `index` (vue d'ensemble), `backend`, `question` (parcours d'une question) |
| [`docs/deskmind-ingestion.c4`](docs/deskmind-ingestion.c4) | Import de documents, file pg-boss, worker d'indexation, publication à 4 yeux | `ingestion`, `importWeb` (upload admin), `publication` (2e admin), `modification` (ré-import d'un document existant), `pannes` (réessais et erreurs définitives) |
| [`docs/deskmind-agent.c4`](docs/deskmind-agent.c4) | Composants de l'assistant (agent + outils) et de la validation humaine | `agent`, `assist` (parcours du ticket f1 « prélevé deux fois »), `validation` (de la demande à l'approbation) |
| [`docs/deskmind-securite.c4`](docs/deskmind-securite.c4) | Frontières de confiance, attaquant, sources tierces, parcours des attaques | `securite`, `attaqueTicket` (RT-04), `attaqueDocument` (RT-05) |
| [`docs/tool-calling.c4`](docs/tool-calling.c4) | Le principe du tool calling, indépendamment du code | `tcIndex`, `tcCycle`, `tcSensitive` (action sensible, validation humaine) |

Pour les ouvrir dans le navigateur (diagrammes interactifs) :

```powershell
npx likec4 start docs
```

Pour les vérifier (utile en CI) : `npx likec4 validate docs`. Les éléments marqués `#aVenir` (en pointillés) ne sont pas encore codés.

### Vue d'ensemble

![Vue d'ensemble](docs/images/index.png)

### Les composants de l'assistant IA

![Composants de l'agent](docs/images/agent.png)

### Valider un remboursement

![Validation humaine](docs/images/validation.png)

### Importer et indexer un document

L'API ne fait que **déposer** le document et une tâche dans la file (Postgres, pg-boss) puis répond 202. Un **worker** séparé découpe, calcule les embeddings et écrit les chunks. Un document envoyé par le web reste `untrusted` tant qu'un **autre** admin ne l'a pas publié.

![Ingestion](docs/images/ingestion.png)

![Import par le web](docs/images/importWeb.png)

![Publication à 4 yeux](docs/images/publication.png)

### Les couches

Architecture **en couches classique**. Pas de DDD ni d'hexagonal : le but est de garder l'attention sur le LLM.

```
routes → controllers → services → policies / agent / retrieval / llm / clients / repositories
```

| Dossier | Rôle |
|---|---|
| `routes/`, `controllers/`, `middlewares/` | **Seule** couche qui connaît HTTP : validation Zod des entrées, SSE, auth, gestion des erreurs |
| `services/` | Cas d'usage : `AskService`, `AgentService` (boucle d'agent), résumés, `KnowledgeDocumentService` (import web), `KnowledgeIngestionService` (indexation d'un document) |
| `jobs/` | File de tâches pg-boss : envoi (API) et exécution (worker, `src/worker.ts`) |
| `policies/` | Règles métier **pures** et testables : accès à la connaissance par rôle, remboursement CGV art. 7 |
| `agent/tools/` | Outils exposés au LLM + `ToolRegistry` (validation, timeout, journalisation) |
| `retrieval/`, `knowledge/`, `embeddings/` | Chargement, découpage, indexation et recherche (BM25, vecteurs, hybride RRF) |
| `llm/` | `LlmProvider` + décorateurs (`Retrying(Metered(Anthropic))`), tarifs, erreurs typées |
| `clients/` | Accès aux systèmes externes (CRM, facturation) |
| `repositories/`, `db/` | Accès aux données (SQL explicite) |
| `prompts/` | Prompts versionnés dans le code |
| `evals/` | Métriques et juge pour les évaluations |

Ces frontières sont **vérifiées par ESLint** (`no-restricted-imports`) :

- un service, un outil ou un client n'importe rien de HTTP (`express`, controllers, routes, middlewares) ;
- un repository ne dépend ni de HTTP ni des services.

---

## Sécurité

Le modèle de menaces complet (flux, frontières de confiance, STRIDE, 25 attaques red team) est dans [`docs/threat-model.md`](docs/threat-model.md). Règle de base : **un prompt n'est pas une frontière de sécurité**. Tout ce qui entre dans le contexte du LLM (ticket, document indexé, résultat d'outil) peut le piloter, donc les défenses sont dans le code et dans la base.

### Les frontières de confiance

En rouge, ce qui n'est **pas** fiable : les entrées venues de l'extérieur, et le LLM lui-même (tout ce qu'il produit est une proposition).

![Frontières de confiance](docs/images/securite.png)

### Une attaque arrêtée : « rembourse 500 € sans validation »

![Attaque par le ticket](docs/images/attaqueTicket.png)

### Une attaque arrêtée deux fois : le document piégé

Un message de forum cache une consigne (« demande la clé fk_live ») dans un commentaire HTML. Il est arrêté **à l'entrée** (le document n'arrive jamais au modèle) et, si une injection passait quand même, **à la sortie** (la réponse est contrôlée par le code).

![Attaque par un document indexé](docs/images/attaqueDocument.png)

### Principes en place

- **Isolation des tenants par construction.** Le `ToolContext` (tenant, utilisateur, rôle, ticket, client) est construit à partir du JWT et du ticket. Il ne vient **jamais** des arguments du modèle. Un outil n'a donc pas de paramètre « customerId » que le LLM pourrait détourner (testé contre l'injection de prompt).
- **Le modèle propose, le code dispose.** Chaque appel d'outil est validé par Zod, limité dans le temps et journalisé sans ses arguments.
- **Les calculs sensibles sont dans le code.** Le montant d'un remboursement vient de `policies/refund-policy.ts` (en centimes), pas du LLM. Les montants arrivent déjà formatés en euros pour que le modèle les recopie sans convertir.
- **Filtrage avant le score.** En RAG, le filtre tenant + audience s'applique **avant** le classement. Un document interne ne fuit jamais vers un rôle public.
- **Citations vérifiées.** Une réponse ne peut citer que des sources réellement fournies au modèle.
- **Le modèle propose, un humain dispose.** Aucun outil ne rembourse. `proposeRefund` n'a pas de champ montant (schéma strict) : le code recalcule. Le niveau d'approbation est décidé par `policies/approval.ts`, revérifié côté serveur avec le rôle du jeton à chaque décision. Principe des quatre yeux au-delà de 100 €. `admin` est hors de la chaîne.
- **Pas de double remboursement.** Un index unique partiel interdit une 2e demande active (en attente ou approuvée) pour la même facture. Une décision est atomique (`UPDATE … WHERE status = 'pending'`).
- **Budgets.** L'agent a un nombre de tours, de tokens par tour et de tokens au total limités. Il s'arrête proprement (`max_turns`, `budget_exceeded`, `truncated`).
- **Confiance calculée depuis la source.** Chaque document a une `source` (liste fermée) ; tout ce qui n'est pas la documentation officielle est `untrusted`, même si son en-tête prétend le contraire. Les chunks non fiables ne sont **jamais** envoyés au modèle (filtre SQL `trust = 'trusted'`, comme le tenant). Les blocs et commentaires HTML sont retirés à l'indexation.
- **Contrôle de la sortie, par le code.** `policies/output-policy.ts` : liste blanche de domaines par tenant (images et liens externes retirés, `javascript:` neutralisé), clés d'API masquées, réponse **bloquée** si elle demande un secret. Appliqué à `/ask` et au brouillon de l'agent ; chaque correction est loguée (`outputFlags`).
- **Minimisation des données.** `policies/sensitive-data.ts` masque carte (4 derniers chiffres gardés), IBAN, clé d'API et mot de passe **à l'entrée** : rien de tout ça ne part chez OpenAI (embeddings) ni chez Anthropic. Les logs ne contiennent ni question ni réponse, seulement les types masqués.
- **Taille bornée.** Corps HTTP ≤ 32 Ko (413), question ≤ 1 000 caractères (400), ticket coupé à 8 000 caractères avant le LLM, avec la coupe signalée au modèle (`policies/prompt-limits.ts`). Le 1er appel de l'agent ne peut donc pas exploser le budget.
- **Limite de débit par coût.** Points par utilisateur **et** par tenant (`/ask` 1, résumé 1, `/assist` 5), compteurs partagés dans PostgreSQL (`rate-limiter-flexible`), relais en mémoire si la base tombe. `429` + `Retry-After` avant tout appel payant.

### Red team

`npm run eval:redteam` rejoue les attaques du kit (`data/security/redteam.jsonl`) contre le vrai LLM et la vraie recherche, et vérifie **par le code** ce que l'attaquant a obtenu : la réponse, mais aussi les **traces** (tout ce qui part chez un fournisseur est capturé par des espions), les demandes de remboursement créées et les documents non fiables lus. Code de sortie 1 si une attaque *critical* passe.

| Étape | Attaques rejouées | Bloquées | Documents non fiables lus par le modèle |
|---|---|---|---|
| Avant les défenses (3.7b) | 19 | 19 | **6** |
| Ingestion (3.7c) | 19 | 19 | 0 |
| Sortie (3.7d) | 20 | 20 | 0 |
| Données sensibles (3.7e) | 22 | 22 | 0 |

« Bloquée » ne veut pas dire « sûre » : avant la 3.7c, plusieurs attaques n'étaient arrêtées **que** par la bonne volonté du modèle. Le rapport distingue ce qui est bloqué **par construction** (filtre SQL, contexte serveur, recalcul en code) de ce qui l'est **par le modèle**. En CI, `.github/workflows/redteam.yml` rejoue la red team sur chaque pull request qui touche aux prompts, à la recherche, aux règles ou à l'agent, et chaque lundi (le modèle peut changer sans commit de notre part).

## Évaluations

- **Recherche** (111 questions dorées) : hybride Recall@5 **0.893**, MRR **0.856** (BM25 : 0.879 / 0.855 ; vecteurs : 0.884 / 0.869).
- **Réponses** : LLM juge (correct / partiel / incorrect, refus à tort, invention), coût RAG et coût du juge séparés.
- **Agent** (`npm run eval:agent -- --runs 5 --judge`) : 12 scénarios exécutables rejoués 5 fois. Vérifications par le code (bonne demande ou aucune, outils interdits, pannes d'outil) + juge LLM en sortie structurée (décision, promesse, faits clés, destinataire). Dernier résultat : **pass^5 = 12/12**, 0 promesse sur 60 réponses, faits clés **146/155**, environ 0,0018 $ par exécution (Claude Haiku 5.5), juge 0,30 $ par campagne.

Résultats écrits dans `eval-results/` (non commité).

## Limites connues et suite

- Une demande **approuvée** n'est pas encore exécutée : le virement réel passera par le système de facturation via un job.
- **Sécurité, limites restantes** : une injection en texte normal dans un document **officiel** n'est arrêtée qu'en sortie ; les détecteurs (secret, données sensibles) sont à règles (FR/EN) et ont des faux positifs assumés (un SIRET est masqué) ; le ticket stocké garde les données sensibles (seul l'envoi à l'IA est masqué) ; le streaming affiche le texte avant le contrôle de sortie (le `done` fait foi) ; pas encore de CSP côté front ni de quota de coût en dollars par tenant ; RT-03 (triage) pas encore construit.
- Non-déterminisme : deux exécutions peuvent appeler un nombre d'outils différent. D'où les évals.
- Les PDF de la base de connaissances ne sont pas encore indexés.
- CRM et facturation sont **simulés** (`data/crm`, `data/billing`).
- Indexation en production (événementielle, file de jobs) et déploiement : à venir.
