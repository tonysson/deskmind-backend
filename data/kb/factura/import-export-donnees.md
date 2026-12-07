---
id: factura/import-export-donnees
tenant: factura
title: Import et export de données
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-06-12
---

# Import et export de données

## Importer des clients ou des produits (CSV)

- Menu Contacts > Importer (ou Produits > Importer).
- Fichier CSV encodé en **UTF-8**, séparateur point-virgule `;` ou virgule `,`.
- **5 000 lignes maximum par fichier**. Découpez les fichiers plus volumineux.
- Colonnes obligatoires pour les clients : `nom`, `email`. Colonnes recommandées : `siren`, `adresse`, `code_postal`, `ville`, `pays`.
- Les doublons sont détectés sur l'email : la ligne existante est mise à jour, pas dupliquée.

### Erreurs d'import fréquentes

| Message | Cause | Solution |
|---|---|---|
| « Encodage non reconnu » | Fichier enregistré en ANSI ou Windows-1252 | Réenregistrer en UTF-8 |
| « Colonne obligatoire manquante » | En-tête `nom` ou `email` absent | Vérifier la première ligne |
| « Fichier trop volumineux » | Plus de 5 000 lignes | Découper le fichier |

## Exporter

- **Export comptable FEC** (Fichier des écritures comptables) : Pro, Business et Enterprise, via Rapports > Export FEC.
- **Export CSV** des factures, clients et paiements : tous les plans.
- **Export complet** (toutes vos données, au format JSON et PDF) : Paramètres > Données > Exporter tout. Le lien de téléchargement est envoyé par email et reste valable 7 jours.

## Intégrations comptables

Factura se synchronise avec les logiciels comptables ComptaPlus et Ledgr (Pro et plus). La synchronisation a lieu toutes les heures.
