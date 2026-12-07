---
id: factura/interne-procedure-escalade
tenant: factura
title: "[INTERNE] Priorités et procédure d'escalade"
product: core
version: v4
audience: internal
lang: fr
updated_at: 2026-09-12
---

# [INTERNE] Priorités et procédure d'escalade

## Définition des priorités

| Priorité | Définition | Exemples |
|---|---|---|
| P1 - Critique | Service indisponible, paiements bloqués, perte ou fuite de données | « Impossible de se connecter pour toute l'équipe », « Factura Pay ne verse plus rien depuis 3 jours », suspicion de piratage |
| P2 - Haute | Fonctionnalité majeure en panne sans contournement, erreur de facturation | Double prélèvement, export FEC impossible à la veille d'une clôture, API en erreur 5xx |
| P3 - Normale | Question d'usage, problème avec contournement | « Comment créer un avoir ? », import CSV en erreur |
| P4 - Basse | Demande d'évolution, retour d'expérience | « Ce serait bien d'avoir un mode sombre » |

Un client Enterprise remonte d'un niveau de priorité (P3 devient P2), sans dépasser P1.

## Délais cibles de première réponse

Voir les engagements par plan (« Plans et tarifs »). En interne, les P1 sont pris en charge en 30 minutes, quel que soit le plan.

## Escalade

- **P1** : alerter l'astreinte technique via le canal #incident et ouvrir un incident sur la page de statut si plusieurs clients sont touchés.
- **Sécurité** (suspicion de piratage, fuite de données) : escalader immédiatement à l'équipe sécurité, ne rien promettre au client.
- **Factura Pay** (KYC, virements, litiges) : file « Paiements », traitée par l'équipe conformité.
- **Bug confirmé** : créer un ticket dans l'outil de suivi de l'équipe produit avec les étapes de reproduction.
- **Demande juridique ou RGPD** : transférer au DPO (dpo@factura.example).
