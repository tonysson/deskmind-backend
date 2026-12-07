---
id: factura/facturation-electronique-facturx
tenant: factura
title: Facturation électronique et Factur-X
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-09-10
---

# Facturation électronique et Factur-X

## La réforme en bref

En France, la facturation électronique entre entreprises assujetties à la TVA devient obligatoire progressivement :

- **1er septembre 2026** : toutes les entreprises doivent être capables de **recevoir** des factures électroniques. Les grandes entreprises et les ETI doivent les **émettre**.
- **1er septembre 2027** : les PME et micro-entreprises doivent à leur tour **émettre** des factures électroniques.

## Ce que fait Factura

- Depuis la **version 4.1** (juillet 2026), Factura génère des factures au format **Factur-X** (PDF lisible contenant un fichier XML structuré), sur tous les plans.
- Factura est connecté à une plateforme agréée qui transmet vos factures et reçoit celles de vos fournisseurs.
- Les factures reçues apparaissent dans Achats > Factures reçues.

## Activer la facturation électronique

1. Vérifiez que votre SIREN est renseigné (Paramètres > Entreprise).
2. Paramètres > Facturation électronique > Activer.
3. Vérifiez que chaque client professionnel a un SIREN valide : sans SIREN, la facture est émise en PDF classique et un avertissement s'affiche.

## Questions fréquentes

- **Mes clients particuliers sont-ils concernés ?** Non, la réforme concerne les échanges entre entreprises (B2B). Pour les particuliers, un PDF classique reste valable.
- **Factura v3 gère-t-il Factur-X ?** Non. Il faut migrer vers la v4.
