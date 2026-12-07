---
id: factura/depannage-pdf-et-emails
tenant: factura
title: "Dépannage : PDF et emails"
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-10-29
---

# Dépannage : PDF et emails

## Mes clients ne reçoivent pas mes factures

1. Vérifiez l'adresse email du client sur sa fiche.
2. Consultez Ventes > Factures > (facture) > Historique : le statut d'envoi est indiqué (« envoyé », « délivré », « rejeté »).
3. Demandez au client de vérifier ses spams.
4. Si vous utilisez votre propre domaine d'envoi (Paramètres > Emails), vérifiez que les enregistrements **SPF** et **DKIM** sont correctement configurés. Sans eux, la plupart des emails finissent en spam.
5. Consultez la page de statut status.factura.example : un incident d'envoi peut être en cours.

## Statut « rejeté »

L'adresse n'existe pas ou la boîte est pleine. Corrigez l'adresse et renvoyez la facture.

## L'export PDF échoue (PDF_RENDER_TIMEOUT)

- Cause la plus fréquente : un logo de plus de 2 Mo. Problème corrigé en **version 4.2.1** (redimensionnement automatique). Si vous êtes encore en v3, réduisez le logo à moins de 2 Mo.
- Deuxième cause : une facture de plus de 500 lignes. Scindez-la en plusieurs factures.

## Caractères mal affichés dans le PDF

Les polices personnalisées doivent être au format TTF. Les caractères non latins (arabe, chinois) ne sont pris en charge qu'avec la police « Noto Sans ».
