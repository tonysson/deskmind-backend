---
id: factura/changelog-v4
tenant: factura
title: Notes de version Factura v4
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-11-18
---

# Notes de version Factura v4

## 4.2.2 - 18 novembre 2026

- Correction : les relances J+15 n'incluaient pas le rappel de l'indemnité de 40 € dans certains modèles personnalisés.
- Amélioration : l'export FEC est 3 fois plus rapide sur les comptes de plus de 10 000 factures.

## 4.2.1 - 28 octobre 2026

- **Correction : l'export PDF échouait lorsque le logo dépassait 2 Mo** (erreur « PDF_RENDER_TIMEOUT »). Les logos trop lourds sont désormais redimensionnés automatiquement.
- Correction : le filtre par date du tableau de bord ignorait le fuseau horaire.

## 4.2.0 - 14 octobre 2026

- Nouveau tableau de bord : chiffre d'affaires, encours clients, délai moyen de paiement (DSO).
- Nouveau : suspension des relances par client.
- Problème connu (corrigé en 4.2.1) : export PDF en échec avec des logos de plus de 2 Mo.

## 4.1.0 - 7 juillet 2026

- **Factur-X** et facturation électronique sur tous les plans.
- Réception des factures fournisseurs (Achats > Factures reçues).
- API : paramètre `format=facturx`.

## 4.0.0 - 2 mars 2026

- Nouvelle interface.
- 2FA obligatoire pour Owner et Admin.
- API v4 (montants en centimes, pagination par curseur, webhooks signés).
- Multi-devises (Business et Enterprise).
- Factura v3 : fin du support le 31 décembre 2026.
