---
id: factura/avoirs-et-annulation
tenant: factura
title: Avoirs et annulation de factures
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-05-10
---

# Avoirs et annulation

## Qu'est-ce qu'un avoir ?

Un avoir est une facture négative qui annule tout ou partie d'une facture déjà validée. C'est le seul moyen légal de corriger une facture émise.

## Créer un avoir

1. Ouvrez la facture concernée.
2. Cliquez sur Actions > Créer un avoir.
3. Choisissez **Avoir total** (annule toute la facture) ou **Avoir partiel** (sélection des lignes ou d'un montant).
4. Validez. L'avoir reçoit un numéro au format `AV-AAAA-NNNNN` et référence la facture d'origine.

## Avoir et paiement en ligne

Si la facture d'origine a été payée via Factura Pay, la création de l'avoir **ne rembourse pas automatiquement** le client. Il faut lancer le remboursement depuis Factura Pay > Transactions > Rembourser. Le remboursement est possible jusqu'à 180 jours après le paiement.

## Annuler un brouillon

Un brouillon n'a pas de valeur légale : il peut être supprimé librement depuis la liste des factures.
