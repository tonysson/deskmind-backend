---
id: factura/sso-saml-scim
tenant: factura
title: SSO SAML et provisionnement SCIM
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-04-02
---

# SSO SAML et provisionnement SCIM

Fonctionnalité réservée au plan **Enterprise**.

## Fournisseurs d'identité compatibles

Tout fournisseur SAML 2.0, avec des guides testés pour Okta, Microsoft Entra ID (anciennement Azure AD) et Google Workspace.

## Configurer le SSO

1. Paramètres > Sécurité > SSO.
2. Copiez l'URL ACS et l'Entity ID de Factura dans votre fournisseur d'identité.
3. Importez les métadonnées XML de votre fournisseur dans Factura.
4. Testez avec un compte Admin **avant** d'activer « SSO obligatoire ».

Quand le SSO obligatoire est actif, la connexion par mot de passe est désactivée pour tous les utilisateurs, sauf pour l'Owner, qui conserve un accès de secours.

## Provisionnement SCIM 2.0

- Crée, met à jour et désactive automatiquement les utilisateurs depuis votre annuaire.
- Endpoint : `https://api.factura.example/scim/v2`, authentifié par un jeton SCIM dédié.
- Le rôle est attribué via l'attribut de groupe `factura_role` (valeurs : `admin`, `comptable`, `commercial`).

## Problèmes fréquents

- **Erreur « Invalid SAML response »** : horloge du serveur d'identité décalée de plus de 3 minutes, ou certificat expiré.
- **Utilisateur créé avec le mauvais rôle** : vérifier la valeur de `factura_role` dans le groupe.
