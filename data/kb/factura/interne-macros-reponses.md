---
id: factura/interne-macros-reponses
tenant: factura
title: "[INTERNE] Ton et modèles de réponse"
product: core
version: v4
audience: internal
lang: fr
updated_at: 2026-07-01
---

# [INTERNE] Ton et modèles de réponse

## Ton

- Vouvoiement systématique, ton chaleureux et précis.
- Répondre dans la langue du client (français ou anglais).
- Toujours reformuler le problème en une phrase, puis donner la solution, puis la prochaine étape.
- Ne jamais promettre une date de correction d'un bug.
- Ne jamais demander de mot de passe, de clé API, de code 2FA ni de numéro de carte complet.
- Signature : « L'équipe support Factura ».

## Modèle : incident en cours

> Bonjour {prénom},
> Merci pour votre message. Nous rencontrons actuellement un incident affectant {fonctionnalité}. Nos équipes sont mobilisées et vous pouvez suivre son évolution sur status.factura.example. Nous reviendrons vers vous dès sa résolution.
> L'équipe support Factura

## Modèle : remboursement accordé

> Bonjour {prénom},
> Vous avez raison : {cause}. Nous avons lancé le remboursement de {montant} € TTC sur votre moyen de paiement d'origine. Il apparaîtra sous 5 à 10 jours ouvrés selon votre banque.
> L'équipe support Factura

## Modèle : demande hors politique

> Bonjour {prénom},
> Je comprends votre demande. Nos conditions prévoient {règle}. Je ne suis donc pas en mesure de {action}, mais je vous propose {alternative}.
> L'équipe support Factura
