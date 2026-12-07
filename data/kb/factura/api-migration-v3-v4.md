---
id: factura/api-migration-v3-v4
tenant: factura
title: Migrer de l'API v3 vers l'API v4
product: connect
version: v4
audience: public
lang: fr
updated_at: 2026-10-01
---

# Migrer de l'API v3 vers l'API v4

## Calendrier

- **2 mars 2026** : sortie de Factura v4 et de l'API v4.
- **31 décembre 2026** : fin du support de l'application Factura v3 (plus de correctifs, plus d'assistance).
- **30 juin 2027** : arrêt définitif de l'API v3 (sunset). Les appels à `/v3` renverront `410 Gone`.

## Principaux changements

| Sujet | API v3 | API v4 |
|---|---|---|
| URL de base | `https://api.factura.example/v3` | `https://api.factura.example/v4` |
| Authentification | Paramètre `?api_key=` dans l'URL | En-tête `Authorization: Bearer` |
| Montants | Décimaux en euros (`12.50`) | Entiers en centimes (`1250`) |
| Pagination | `page` et `per_page` | Curseur : `starting_after` et `limit` (100 max) |
| Dates | `JJ/MM/AAAA` | ISO 8601 (`2026-03-02T10:00:00Z`) |
| Webhooks | Non signés | Signés (HMAC-SHA256) |
| Factur-X | Non supporté | Supporté (`format=facturx`) |

## Étapes recommandées

1. Créez une clé `fk_test_` et testez vos appels sur le bac à sable v4.
2. Convertissez tous les montants en centimes : c'est la cause n°1 d'erreurs lors des migrations (factures 100 fois trop élevées ou trop faibles).
3. Migrez la pagination vers les curseurs.
4. Activez la vérification de signature des webhooks.
5. Basculez en production, puis révoquez vos anciennes clés v3.

Les clés API v3 ne fonctionnent pas sur l'API v4 : il faut générer de nouvelles clés.
