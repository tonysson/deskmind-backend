---
id: factura/api-webhooks
tenant: factura
title: "API Factura Connect : webhooks"
product: connect
version: v4
audience: public
lang: fr
updated_at: 2026-08-22
---

# Webhooks

Les webhooks notifient votre système en temps réel. Configuration : Paramètres > Développeurs > Webhooks (10 endpoints maximum par compte).

## Événements disponibles

- `invoice.created`, `invoice.validated`, `invoice.sent`
- `invoice.paid`, `invoice.overdue`
- `credit_note.created`
- `payment.succeeded`, `payment.failed`, `payment.refunded`
- `dispute.opened`, `dispute.closed`

## Vérifier la signature

Chaque requête contient l'en-tête `X-Factura-Signature`, une signature HMAC-SHA256 du corps brut calculée avec le secret de l'endpoint (préfixe `whsec_`). Calculez la signature côté serveur et comparez-la en temps constant. L'en-tête `X-Factura-Timestamp` permet de rejeter les requêtes de plus de 5 minutes (protection contre le rejeu).

## Réponse attendue et nouvelles tentatives

- Votre endpoint doit répondre un code 2xx en moins de **10 secondes**.
- Sinon, Factura réessaie **5 fois** : après 1 minute, 10 minutes, 1 heure, 6 heures et 24 heures.
- Après 5 échecs, l'événement est marqué en échec et visible dans le journal des webhooks pendant 30 jours, d'où il peut être rejoué manuellement.
- Un endpoint en échec continu pendant 3 jours est désactivé automatiquement, et le propriétaire du compte est prévenu par email.

## Ordre et doublons

L'ordre de livraison n'est pas garanti et un même événement peut être livré plusieurs fois : dédupliquez avec le champ `event.id`.
