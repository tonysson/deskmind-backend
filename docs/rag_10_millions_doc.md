# Révision entretien : un RAG à 10 millions de documents

> **La question d'entretien :** « Ton RAG marche avec quelques dizaines de documents. Un client arrive avec 10 millions. Qu'est-ce qui casse, dans quel ordre, et que fais-tu ? »

**Comment réviser :** lis la question, réponds à voix haute, puis ouvre la réponse. La partie 5 reprend toutes les questions sans les réponses.

**Le contexte :** DeskMind est un assistant pour le support, utilisé par plusieurs entreprises clientes (*multi-tenant*). PostgreSQL + pgvector, recherche hybride (sens + mots), reranking, puis réponse par un LLM. Factura est un petit client.

---

## 1. À savoir par cœur

| | |
|---|---|
| 1 vecteur (1 536 nombres × 4 octets) | ≈ **6 Ko** |
| 1 million de vecteurs | ≈ 6 Go |
| 10 millions de documents × 10 chunks | **100 millions** de chunks |
| 100 millions de vecteurs | ≈ **600 Go**, plus de 1 To avec le texte et les index |
| Lire 600 Go sur un SSD à 3 Go/s | ≈ **200 s** |

**Le plan de la réponse, en cinq mots :** questions, tailles, recherche, mémoire, import.

**La phrase la plus importante :**

> « La vraie question n'est pas combien de chunks au total, mais **combien pour le plus gros client**. »

---

## 2. Les questions et les réponses

### Q1. Quelles questions poses-tu avant de dessiner quoi que ce soit ?

| Question | Ce qu'elle change |
|---|---|
| Les 10 millions sont-ils pour **un seul** client ? | un gros index, ou aucun |
| Combien de doublons et de documents périmés ? | le volume réel |
| Combien changent **par jour** ? | un import unique, ou un flux permanent |
| Combien de questions par seconde ? Quel délai accepté ? | le nombre de serveurs |
| Qui a le droit de lire quoi ? | les filtres |
| Que coûte une mauvaise réponse ? | la précision exigée |

**À dire :** « Le document le moins cher est celui qu'on n'indexe pas. »

---

### Q2. Combien pèsent les vecteurs ?

**Méthode : calcule d'abord pour un seul chunk.**

1. 1 536 × 4 octets ≈ 6 Ko
2. 10 millions de documents × 10 chunks = 100 millions
3. 6 Ko × 100 millions ≈ **600 Go**

**Mon erreur :** j'avais trouvé « 1 536 millions de nombres ». C'est le résultat pour **1 million** de chunks. Il manquait un facteur 100.

**Pourquoi ce calcul compte :** un index vectoriel est rapide quand il tient en mémoire vive. La taille décide donc de l'architecture.

**À dire :** l'ordre de grandeur, et l'hypothèse. « En supposant 10 chunks par document, environ 600 Go. »

---

### Q3. Qu'est-ce qui casse en premier ?

**Ma réponse : « la recherche devient lente ».** C'est juste. Sans index vectoriel, PostgreSQL compare la question avec tous les vecteurs concernés.

- Sur toute la base : 600 Go, soit environ 200 s.
- DeskMind filtre déjà par client. Pour un client de 40 millions de chunks : 240 Go, soit environ **80 s par question**.

Et le disque est partagé : le serveur est **saturé**, donc les autres clients attendent aussi.

**L'ordre complet :**

1. **l'import** bloque la file pour tout le monde, avant même la première question ;
2. **la recherche par le sens** devient lente ;
3. **la recherche par mots** aussi, car un mot fréquent se trouve dans des millions de chunks, et chacun reçoit un score ;
4. **la mémoire** ne suffit plus.

**Ce qui ne casse pas :** le LLM. Il reçoit toujours 5 chunks.

---

### Q4. Comment rendre la recherche rapide ?

Avec un index vectoriel approché, comme **HNSW**.

**L'image :** pour aller de Paris à une adresse à Lyon, tu prends l'autoroute, puis les départementales, puis les petites rues. Tu ne visites pas toutes les rues de France.

| | Sans index | Avec HNSW |
|---|---|---|
| Vitesse | lente | rapide |
| Résultat | exact | peut en rater quelques-uns |
| Mémoire | faible | élevée |
| Ajouter un chunk | rapide | plus lent |

**À dire :** « ANN échange un peu de précision contre beaucoup de vitesse. Je règle cet échange avec mon Recall@5, pas au hasard. »

---

### Q5. ⚠️ Le piège : l'index cherche tous clients confondus, puis on filtre. Que se passe-t-il ?

Factura possède 1 000 chunks sur 100 millions, soit 1 sur 100 000.

```
index ──► 50 chunks (tous clients) ──► filtre Factura ──► 0 chunk ❌
```

DeskMind répond « je ne sais pas », alors que la réponse existe. C'est le **post-filtrage**.

**L'image :** tu demandes les 50 meilleurs restaurants du monde, puis tu gardes ceux de ton village.

**Vérifié** sur une table de 40 000 lignes, dont 20 pour Factura, en forçant l'usage de l'index : **0 résultat**.

**À dire :** « Ce n'est pas une fuite de données, c'est une perte de qualité silencieuse. »

---

### Q6. Comment l'éviter ?

**On réduit d'abord aux chunks du client, on cherche ensuite.**

| Client | Solution | Pourquoi |
|---|---|---|
| **Petit** (1 000 chunks) | pas d'index vectoriel | 6 Mo à comparer : quelques millisecondes, résultat exact |
| **Gros** (40 millions) | sa **partition**, avec son index HNSW | l'index ne contient que ses chunks |

Une **partition** : une grande table découpée en tiroirs. PostgreSQL ouvre le bon tiroir au lieu de fouiller l'armoire.

pgvector sait aussi **continuer la recherche** quand le filtre retire trop de résultats (*iterative scan*). C'est un filet de sécurité, avec une limite de lignes visitées.

---

### Q7. L'index HNSW est-il déjà en place dans DeskMind ?

**Non, et c'est voulu.** Avec une centaine de chunks, la recherche exacte prend quelques millisecondes et ne rate rien.

**À dire :** « Je n'ai pas mis HNSW, car à cette taille la recherche exacte est rapide et ne rate rien. Je sais à quel moment l'ajouter : quand mes mesures montrent qu'un client dépasse le délai accepté. »

---

### Q8. Suffirait-il de créer l'index ?

**Non, et je l'ai découvert avec `EXPLAIN`.** Notre requête hybride commence par `WITH allowed AS (SELECT * …)`, relu plusieurs fois. PostgreSQL copie alors tous les chunks du client dans un résultat temporaire, **sans index**.

| Requête | Plan |
|---|---|
| directement sur la table | `Index Scan` ✅ |
| avec `allowed` relu plusieurs fois | `Seq Scan` + `Sort` ❌ |

Il faudrait que chaque recherche lise la table directement, avec ses propres filtres.

**À dire :** « Un index qui existe n'est pas forcément un index utilisé. Je vérifie avec `EXPLAIN`. »

---

### Q9. Comment prendre moins de mémoire, sans supprimer de documents ?

Pour 40 millions de chunks :

| Technique | L'image | Taille |
|---|---|---|
| Rien | 3,14159265 | 245 Go |
| **Demi-précision** (`halfvec`, 2 octets par nombre) | 3,142 | 123 Go |
| **512 dimensions**, en demi-précision | décrire quelqu'un en 5 traits au lieu de 15 | 41 Go |
| **Binaire** (1 bit par nombre) | oui ou non | 8 Go |

**Pourquoi ça marche :** on ne cherche pas la distance exacte, seulement **qui est le plus proche**.

Le binaire seul est trop grossier. On cherche en deux temps :

```
40 millions ──► binaire (rapide) ──► 200 candidats ──► vecteurs précis ──► 5 chunks
```

C'est la même idée que le **reranking** : grossier d'abord, précis ensuite.

**Par quoi commencer :** la demi-précision, puis une mesure. On va plus loin seulement si c'est nécessaire.

**Attention :** changer le nombre de dimensions oblige à recalculer tous les embeddings, et le modèle doit être prévu pour. `text-embedding-3-small` l'est.

---

### Q10. PostgreSQL, ou une base vectorielle spécialisée ?

Je reste sur PostgreSQL tant que les mesures le permettent.

| | PostgreSQL + pgvector | Base spécialisée (Qdrant, Milvus) |
|---|---|---|
| Avantage | une seule base, transactions, droits et données au même endroit | plus facile à répartir sur plusieurs serveurs |
| Inconvénient | un seul serveur finit par ne plus suffire | un système de plus à sauvegarder, sécuriser et **synchroniser** |

**À dire :** « Je change quand un serveur ne suffit plus, mesures à l'appui, pas parce que c'est à la mode. »

---

### Q11. Lundi à 9 h, le gros client dépose 10 millions de documents. À 9 h 05, Factura en publie un. Quand sera-t-il indexé ?

**Avec une seule file : dans plusieurs mois.** Factura attend derrière tout le monde. C'est le problème du **voisin bruyant** (*noisy neighbor*).

**L'image :** la caisse « moins de 10 articles » au supermarché.

**La solution :** un nombre maximum de tâches en même temps **par client**. pg-boss le permet (`group` et `groupConcurrency`). On alimente aussi la file par tranches de 10 000 documents.

---

### Q12. Combien de temps et combien d'argent pour l'import ?

Je pars d'une **mesure** : 36 documents, 79 s, 0,016 $ de LLM, 0,0005 $ d'embeddings.

| Pour 10 millions de documents | Documents courts (≈ 3 chunks) | 10 chunks par document |
|---|---|---|
| Durée, au débit actuel | ≈ 250 jours | plus long |
| Embeddings | ≈ 140 $ | ≈ 430 $ |
| Contexte de chaque chunk par LLM | ≈ 4 400 $ | ≈ 14 000 $ |

**La surprise :** les embeddings ne coûtent presque rien. C'est le **LLM** qui coûte cher, environ 30 fois plus.

**Ma décision :** pas de contexte par LLM pour cet import. Nos évals n'ont montré aucun gain visible. Je le teste d'abord sur un échantillon.

---

### Q13. Comment accélérer l'import ?

- **Plus de workers** : 50 fois plus de débit, et 250 jours deviennent 5. La limite devient celle des API.
- **Les API en lot** (*batch*) : la réponse arrive plus tard, pour 50 % de moins chez Anthropic. Parfait pour un import initial.
- **L'index HNSW à la fin**, plutôt que mis à jour à chaque chunk.

---

### Q14. Et si l'import plante au milieu ?

Sur 10 millions de documents, il y aura des pannes. Il faut pouvoir **relancer sans repayer** :

- des réessais automatiques, de plus en plus espacés ;
- un **hash du contenu** : un chunk inchangé n'est pas recalculé ;
- des tâches **idempotentes** : les relancer ne crée pas de doublon.

---

### Q15. Par quoi commences-tu concrètement ?

1. **Un échantillon de 10 000 documents** : vrai coût, vraie durée, premier Recall@5.
2. **La limite par client** dans la file. Utile même sans ce client.
3. **Les partitions** et la nouvelle requête, à comportement identique.
4. **L'import** complet, puis l'index HNSW en demi-précision.
5. **La mesure** : Recall@5, délai au 95e centile, mémoire.

---

## 3. Les questions de relance possibles

*Nous n'avons pas parlé de celles-ci pendant le cours. Je les ai ajoutées, car elles suivent logiquement.*

**Comment mesures-tu ce que l'index approché rate ?** Je lance les mêmes questions deux fois : avec l'index, puis en recherche exacte. L'écart de Recall@5 est la perte due à l'index.

**Le client part. Comment supprimes-tu ses données ?** Je supprime sa partition. C'est bien plus rapide que des millions de `DELETE`. Sans oublier les sauvegardes et les caches.

**Tu changes de modèle d'embeddings. Que se passe-t-il ?** Les vecteurs de deux modèles ne se comparent pas. J'indexe les nouveaux à côté, je compare les évals, puis je bascule.

**La partition garantit-elle la sécurité ?** Non. Elle sert à la vitesse. Je garde le filtre `tenant_id` dans **chaque** requête, et un test automatique qui cherche des fuites.

**Avec 10 millions de documents, la qualité baisse-t-elle ?** Probablement : il y a plus de chunks presque identiques. Il faut un jeu d'évaluation **propre à ce client**, le reranking, et des filtres par date ou par produit.

---

## 4. La réponse complète, en une minute

**En français**

> D'abord, je demande si les 10 millions sont pour un seul client, et combien changent par jour. Ça fait environ 100 millions de chunks, soit 600 Go de vecteurs. Trois choses cassent : l'import, la recherche et la mémoire. Pour l'import, je limite les tâches par client. Pour la recherche, je filtre toujours par client : exacte pour les petits, partition et index HNSW pour les gros. Pour la mémoire, je passe en demi-précision. Et je vérifie le Recall@5 à chaque étape. Je reste sur PostgreSQL tant que les mesures ne me disent pas le contraire.

**In English**

> First, I'd ask whether the 10 million documents belong to one customer, and how many change every day. That's roughly 100 million chunks, or 600 GB of vectors. Three things break: ingestion, search, and memory. For ingestion, I cap concurrent jobs per tenant. For search, I always filter by tenant: exact search for small tenants, a dedicated partition with an HNSW index for large ones. For memory, I use half-precision vectors. I check Recall@5 after each change, and I stay on PostgreSQL until measurements tell me otherwise.

**Rester honnête :** je n'ai pas fait tourner 10 millions de documents. Si on me le demande : « C'est un dossier de conception. Les coûts sont calculés à partir de mes mesures sur 36 documents, et j'ai vérifié le comportement de l'index sur 40 000 lignes. Je commencerais par un échantillon de 10 000 documents. »

**Vocabulaire**

| Français | English |
|---|---|
| recherche approchée | approximate nearest neighbor (ANN) search |
| filtrer après la recherche | post-filtering |
| voisin bruyant | noisy neighbor |
| demi-précision | half precision |
| compression des vecteurs | vector quantization |
| débit | throughput |
| limite de tâches par client | per-tenant concurrency limit |
| relancer sans doublon | idempotent retry |

---

## 5. Entraînement : les questions seules

1. Quelles questions poses-tu au client avant de commencer ?
2. Combien pèsent les vecteurs de 10 millions de documents ?
3. Qu'est-ce qui casse en premier ? Et qu'est-ce qui ne casse pas ?
4. Comment marche HNSW, et que perd-on ?
5. Pourquoi filtrer après la recherche est-il dangereux ?
6. Petit client, gros client : quelle recherche pour chacun ?
7. Pourquoi n'as-tu pas mis d'index HNSW dans ton projet ?
8. Comment sais-tu qu'un index est vraiment utilisé ?
9. Cite trois façons de réduire la mémoire.
10. Pourquoi PostgreSQL et pas une base vectorielle ?
11. Qu'est-ce qu'un voisin bruyant ? Comment l'éviter ?
12. Qu'est-ce qui coûte le plus cher dans l'import ?
13. Comment passer de 250 jours à quelques jours ?
14. L'import plante au milieu : que se passe-t-il ?
15. Quelle est ta toute première étape concrète ?

---

**Sources :** [pgvector](https://github.com/pgvector/pgvector), [API en lot d'Anthropic](https://platform.claude.com/docs/en/build-with-claude/batch-processing), [text-embedding-3-small](https://developers.openai.com/api/docs/models/text-embedding-3-small). Vérifiées le 26 décembre 2026.
