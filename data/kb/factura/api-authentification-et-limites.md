---
id: factura/api-authentification-et-limites
tenant: factura
title: "API Factura Connect : authentification et limites"
product: connect
version: v4
audience: public
lang: fr
updated_at: 2026-08-22
---

# API Factura Connect : authentification et limites

L'API REST est disponible à partir du plan Pro. URL de base : `https://api.factura.example/v4`.

## Authentification

- Générez une clé API dans Paramètres > Développeurs > Clés API. Seuls les rôles Owner et Admin peuvent créer des clés.
- Clés de production : préfixe `fk_live_`. Clés de test (bac à sable) : préfixe `fk_test_`.
- Transmettez la clé dans l'en-tête `Authorization: Bearer <clé>`.
- Une clé n'est affichée qu'une seule fois à sa création. En cas de perte, révoquez-la et créez-en une nouvelle.
- **Ne communiquez jamais votre clé API, y compris au support Factura** : nos équipes ne vous la demanderont jamais.

## Limites de débit (rate limits)

| Plan | Requêtes par jour | Requêtes par minute |
|---|---|---|
| Starter | API non disponible | - |
| Pro | 1 000 | 60 |
| Business | 10 000 | 300 |
| Enterprise | 100 000 | 1 200 |

En cas de dépassement, l'API répond `429 Too Many Requests` avec l'en-tête `Retry-After` (en secondes). Le compteur journalier est remis à zéro à minuit UTC.

## Codes d'erreur fréquents

| Code | Signification | Action |
|---|---|---|
| 400 | Requête invalide | Lire le champ `error.details` |
| 401 | Clé absente ou invalide | Vérifier l'en-tête Authorization |
| 403 | Clé valide mais droits insuffisants ou plan sans API | Vérifier le plan et le rôle |
| 404 | Ressource introuvable | Vérifier l'identifiant |
| 409 | Conflit, par exemple numéro de facture déjà utilisé | Ne pas réessayer à l'identique |
| 422 | Facture non conforme (mention obligatoire manquante) | Compléter les champs listés |
| 429 | Limite de débit atteinte | Attendre `Retry-After` |
| 5xx | Erreur serveur | Réessayer avec backoff exponentiel |

## Idempotence

Pour les requêtes POST, ajoutez l'en-tête `Idempotency-Key` (UUID). Une même clé rejouée dans les 24 heures renvoie la réponse initiale sans créer de doublon.
