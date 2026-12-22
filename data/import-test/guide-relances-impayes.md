---
id: factura/test/guide-relances-impayes
tenant: factura
title: Gérer les relances d'impayés
product: core
version: v4
audience: internal
lang: fr
updated_at: 2026-12-21
---

# Gérer les relances d'impayés

Usage interne au support Factura. Ce guide explique comment aider un client à configurer et suivre ses relances automatiques de factures impayées.

## Principe des relances automatiques

Factura envoie des relances par e-mail aux clients finaux de nos utilisateurs lorsqu'une facture dépasse sa date d'échéance. Chaque relance part depuis l'adresse d'envoi configurée par l'entreprise, jamais depuis une adresse Factura. Le contenu des relances est modifiable dans **Paramètres > Relances > Modèles**.

Trois niveaux sont proposés par défaut :

| Niveau | Délai après échéance | Ton |
|---|---|---|
| 1 | 3 jours | Rappel courtois |
| 2 | 15 jours | Relance ferme |
| 3 | 30 jours | Mise en demeure (plan Pro et Enterprise) |

Le client peut désactiver un niveau, modifier son délai ou ajouter un niveau personnalisé (5 niveaux maximum).

## Configurer les relances

1. Ouvrir **Paramètres > Relances**.
2. Activer l'option **Relances automatiques**.
3. Choisir les niveaux à utiliser et leurs délais.
4. Vérifier l'adresse d'envoi dans **Paramètres > E-mails** : elle doit être validée (lien de confirmation reçu par l'administrateur du compte).
5. Enregistrer. Les relances partent chaque matin à 8 h, heure de Paris.

Une facture marquée comme payée, même partiellement, sort automatiquement du circuit de relance. Une facture en litige (statut **Contestée**) n'est jamais relancée.

## Questions fréquentes des clients

**« Mes relances ne partent pas. »** Vérifier dans l'ordre : l'option est-elle activée ? L'adresse d'envoi est-elle validée ? La facture a-t-elle une date d'échéance ? Les factures sans échéance ne sont jamais relancées.

**« Un client final dit ne rien avoir reçu. »** Consulter le journal d'envoi de la facture (onglet **Historique**). Un statut **Rejeté** signale un rebond : l'adresse du client final est invalide ou sa boîte est pleine. Le support Factura ne peut pas corriger l'adresse d'un client final : c'est à l'utilisateur de la modifier dans sa fiche client.

**« Je veux arrêter les relances pour un client précis. »** Ouvrir la fiche du client final et cocher **Ne pas relancer**. Les factures déjà en cours de relance s'arrêtent au prochain passage.

**« Peut-on relancer par SMS ? »** Non. Les relances SMS sont prévues pour 2027 ; aucune date n'est engagée.

## Escalade

Escalader au niveau 2 si :

- une relance est partie alors que la facture était payée depuis plus de 48 h ;
- le journal d'envoi est vide alors que l'option est activée depuis plus de 24 h ;
- le client signale qu'une relance a été envoyée au mauvais destinataire.

Le dernier cas est un **incident de confidentialité** potentiel : ouvrir le ticket en priorité haute et prévenir le responsable du support le jour même.

## Bonnes pratiques à recommander

- Garder un ton courtois aux deux premiers niveaux : la plupart des retards sont des oublis.
- Ajouter le lien de paiement en ligne dans chaque modèle : le délai moyen de paiement baisse nettement.
- Relire les modèles une fois par an (mentions légales, pénalités de retard, indemnité forfaitaire de 40 €).

## Paramètres avancés

**Fuseau horaire.** Les relances partent à 8 h dans le fuseau du compte (**Paramètres > Entreprise > Fuseau horaire**). Un compte créé hors de France garde par défaut le fuseau de Paris : le vérifier si le client signale des envois en pleine nuit.

**Copie cachée.** L'utilisateur peut recevoir une copie de chaque relance (option **Me mettre en copie cachée**). Utile les premières semaines pour contrôler le ton des modèles ; à désactiver ensuite, sinon sa boîte se remplit vite.

**Pièce jointe.** Par défaut, la facture est jointe en PDF. Pour les factures électroniques (Factur-X), le PDF joint contient aussi le fichier XML : certains clients finaux pensent recevoir un virus. Rassurer le client : c'est le format légal depuis la réforme de la facturation électronique.

**Langue.** Le modèle utilisé dépend de la langue de la fiche client final (français, anglais, espagnol). Sans langue renseignée, le modèle français est utilisé.

## Mentions obligatoires

Une relance de niveau 3 (mise en demeure) doit rappeler le montant dû, la date d'échéance d'origine, le taux des pénalités de retard et l'indemnité forfaitaire pour frais de recouvrement. Factura insère ces mentions automatiquement à partir des **Conditions de paiement** du compte. Si le client les a supprimées de son modèle, l'éditeur affiche un avertissement mais n'empêche pas l'envoi : lui conseiller de les remettre.

## Retour d'expérience : un cas réel de 2026

En mars 2026, Sophie Lambert, comptable de la Boulangerie Martin à Lyon, a contacté le support après qu'une relance de niveau 3 a été envoyée à l'un de ses plus anciens clients alors que la facture avait été réglée par virement la veille. Elle était en arrêt maladie la semaine précédente et n'avait pas pu marquer la facture comme payée. Le client a menacé de rompre leur contrat. Depuis, nous recommandons de suspendre les relances de niveau 3 pendant les congés de la personne qui gère la facturation.

## Voir aussi

- Procédure : escalader un ticket au niveau 2.
- Guide : marquer une facture comme payée.
