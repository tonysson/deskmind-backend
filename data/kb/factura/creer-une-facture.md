---
id: factura/creer-une-facture
tenant: factura
title: Créer une facture, numérotation et mentions obligatoires
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-07-20
---

# Créer une facture

## Créer et valider

1. Menu Ventes > Factures > Nouvelle facture.
2. Sélectionnez le client, ajoutez les lignes (désignation, quantité, prix unitaire HT, taux de TVA).
3. Cliquez sur **Enregistrer en brouillon** : le brouillon reste modifiable et n'a pas encore de numéro définitif.
4. Cliquez sur **Valider** : la facture reçoit son numéro définitif et devient **non modifiable**.

## Numérotation

- La numérotation est chronologique et continue, sans trou, conformément à la loi. Format par défaut : `F-AAAA-NNNNN` (exemple : F-2026-00042).
- Le préfixe est personnalisable dans Paramètres > Numérotation, uniquement avant l'émission de la première facture de l'année.
- Un brouillon supprimé ne consomme pas de numéro.

## Corriger une facture validée

Une facture validée **ne peut ni être supprimée ni modifiée**. Pour la corriger, émettez un avoir (voir « Avoirs et annulation »), puis une nouvelle facture.

## Mentions obligatoires vérifiées par Factura

Factura bloque la validation si l'une de ces mentions manque : date d'émission, numéro unique, identité et adresse du vendeur et de l'acheteur, SIREN du vendeur, numéro de TVA intracommunautaire (si assujetti), désignation et quantité, prix unitaire HT, taux et montant de TVA, total HT et TTC, date d'échéance, pénalités de retard et **indemnité forfaitaire pour frais de recouvrement de 40 €** (clients professionnels).

## Envoyer la facture

Depuis la facture, cliquez sur Envoyer. Le client reçoit un email avec le PDF en pièce jointe et, si Factura Pay est activé, un bouton « Payer en ligne ».
