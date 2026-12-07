---
id: factura/relances-automatiques
tenant: factura
title: Relances automatiques des impayés
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-08-05
---

# Relances automatiques

Disponible sur les plans Pro, Business et Enterprise.

## Calendrier par défaut

| Relance | Moment | Ton |
|---|---|---|
| Rappel amical | 3 jours avant l'échéance (J-3) | Courtois |
| Relance 1 | 1 jour après l'échéance (J+1) | Neutre |
| Relance 2 | J+7 | Ferme |
| Relance 3 | J+15 | Mise en demeure, avec rappel des pénalités et de l'indemnité de 40 € |

## Personnaliser

Dans Paramètres > Relances, vous pouvez modifier les délais, désactiver une étape et éditer le texte de chaque email. Il est possible de suspendre les relances pour un client précis depuis sa fiche (bouton « Suspendre les relances »).

## Conditions d'envoi

- Les relances sont envoyées à 9 h 00 (heure de Paris), du lundi au vendredi.
- Une facture partiellement payée continue d'être relancée pour le montant restant dû.
- Les relances s'arrêtent automatiquement dès que la facture est marquée comme payée.

## Dépannage

Si vos relances n'arrivent pas, consultez « Dépannage : PDF et emails » et la page de statut pour un éventuel incident en cours.
