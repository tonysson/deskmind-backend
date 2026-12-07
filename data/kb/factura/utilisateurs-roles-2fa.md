---
id: factura/utilisateurs-roles-2fa
tenant: factura
title: Utilisateurs, rôles et double authentification
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-05-28
---

# Utilisateurs, rôles et double authentification (2FA)

## Rôles

| Rôle | Peut faire |
|---|---|
| Owner | Tout, y compris l'abonnement, la suppression du compte et le transfert de propriété. Un seul Owner par compte. |
| Admin | Tout sauf l'abonnement et la suppression du compte. Gère les utilisateurs et les clés API. |
| Comptable | Lecture de tous les documents, exports (CSV, FEC), rapprochements. Ne peut pas émettre de facture. |
| Commercial | Crée devis et factures, gère les clients. N'accède ni aux paramètres ni aux exports. |

## Inviter un utilisateur

Paramètres > Utilisateurs > Inviter. L'invitation expire au bout de 7 jours.

## Double authentification (2FA)

- Factura utilise des codes TOTP (applications type authenticator).
- Depuis la v4, la 2FA est **obligatoire pour les rôles Owner et Admin**.
- À l'activation, 10 codes de secours à usage unique sont fournis : conservez-les.

## Téléphone perdu, plus d'accès à la 2FA

1. Utilisez l'un de vos codes de secours.
2. Sans code de secours, un autre Admin ou l'Owner peut réinitialiser votre 2FA depuis Paramètres > Utilisateurs.
3. Si vous êtes le seul Owner sans code de secours, contactez le support : une **vérification d'identité** (pièce d'identité et extrait Kbis) est obligatoire. Délai : 2 jours ouvrés. Le support ne réinitialise jamais une 2FA sur simple demande par email.

## Mot de passe oublié

Lien « Mot de passe oublié » sur la page de connexion. Le lien de réinitialisation est valable 1 heure. Après 5 tentatives de connexion échouées, le compte est verrouillé 15 minutes.
