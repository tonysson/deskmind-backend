---
id: factura/cgv-abonnement-remboursement
tenant: factura
title: Conditions générales de vente (extrait) - abonnement, résiliation, remboursement
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-06-01
---

# Conditions générales de vente (extrait)

Ce document reprend les articles des CGV de Factura SAS relatifs à l'abonnement. La version intégrale fait foi.

## Article 4 - Durée et renouvellement

4.1. L'abonnement mensuel est conclu pour une durée d'un mois, renouvelée tacitement.
4.2. L'abonnement annuel est conclu pour douze mois, renouvelé tacitement. Le client est informé par email 30 jours avant la date de renouvellement.

## Article 5 - Paiement

5.1. Les abonnements sont payables d'avance par carte bancaire ou prélèvement SEPA.
5.2. En cas d'échec de paiement, Factura effectue trois nouvelles tentatives à J+3, J+7 et J+14. Le compte passe au statut « impayé » (past_due) dès le premier échec.
5.3. Après l'échec de la troisième nouvelle tentative (J+14), le compte est suspendu : les données restent accessibles en lecture seule, mais la création de documents est bloquée.

## Article 6 - Résiliation

6.1. Le client peut résilier à tout moment depuis Paramètres > Abonnement. La résiliation prend effet à la fin de la période en cours.
6.2. Après résiliation, les données sont conservées 30 jours puis supprimées, à l'exception des factures émises, archivées 10 ans conformément aux obligations légales françaises.

## Article 7 - Remboursement

7.1. **Abonnement mensuel** : aucun remboursement, y compris au prorata, sauf erreur de facturation imputable à Factura.
7.2. **Abonnement annuel** : remboursement au prorata des mois non entamés si la demande est faite dans les **30 jours suivant la date de renouvellement**. Au-delà, aucun remboursement.
7.3. **Erreur de facturation imputable à Factura** (double prélèvement, mauvais tarif appliqué) : remboursement intégral du trop-perçu, quelle que soit la formule, sous 10 jours ouvrés.
7.4. Les frais de transaction Factura Pay ne sont jamais remboursables.

## Article 9 - Niveau de service (SLA)

9.1. Factura s'engage sur une disponibilité mensuelle de 99,5 % pour les plans Pro et Business, et de 99,9 % pour le plan Enterprise. Aucun engagement de disponibilité ne s'applique au plan Starter.
9.2. Pour le plan Enterprise, si la disponibilité mensuelle est inférieure à 99,9 %, le client reçoit un crédit de service de 10 % de l'abonnement mensuel. En dessous de 99 %, le crédit est de 25 %.
9.3. Pour les plans Pro et Business, si la disponibilité est inférieure à 99,5 %, le crédit est de 10 %.
9.4. Le crédit doit être demandé par le client dans les 30 jours suivant la fin du mois concerné. Il est appliqué sous forme d'avoir sur la facture suivante et n'est jamais versé en numéraire.
