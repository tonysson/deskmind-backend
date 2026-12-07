---
id: factura/plans-et-tarifs
tenant: factura
title: Plans et tarifs Factura
product: core
version: v4
audience: public
lang: fr
updated_at: 2026-09-15
---

# Plans et tarifs Factura

Factura propose quatre plans. Tous les prix sont indiqués **hors taxes (HT)**, par mois, pour une seule entité juridique. La TVA française de 20 % s'applique en sus.

## Comparatif des plans

| Plan | Prix mensuel HT | Utilisateurs inclus | Factures / mois | Entités | API (requêtes / jour) | Support |
|---|---|---|---|---|---|---|
| Starter | 15 € | 1 | 50 | 1 | Non incluse | Email, première réponse sous 48 h ouvrées |
| Pro | 39 € | 5 | Illimitées | 1 | 1 000 | Email et chat, sous 24 h ouvrées |
| Business | 89 € | 20 | Illimitées | 3 | 10 000 | Prioritaire, sous 4 h ouvrées |
| Enterprise | Sur devis | Illimités | Illimitées | Illimitées | 100 000 | CSM dédié, P1 sous 1 h, 24/7 |

## Facturation annuelle

En choisissant la facturation annuelle, vous bénéficiez d'une **remise de 20 %** sur le prix mensuel. Exemple : le plan Pro annuel coûte 39 € × 12 × 0,8 = 374,40 € HT par an.

## Utilisateurs supplémentaires

- Pro : 6 € HT par utilisateur supplémentaire et par mois.
- Business : 4 € HT par utilisateur supplémentaire et par mois.
- Starter : impossible d'ajouter un utilisateur, il faut passer au plan Pro.

## Fonctionnalités par plan

- **Relances automatiques** : Pro, Business, Enterprise.
- **Factura Pay** (paiement en ligne) : disponible sur tous les plans, frais de transaction en sus (voir « Factura Pay : frais et virements »).
- **Multi-devises** : Business et Enterprise.
- **SSO SAML et provisionnement SCIM** : Enterprise uniquement.
- **Factur-X et facturation électronique** : tous les plans depuis la version 4.1.
- **Export FEC** : Pro, Business, Enterprise.

## Changer de plan

- **Montée en gamme (upgrade)** : effective immédiatement, la différence est facturée au prorata des jours restants.
- **Descente en gamme (downgrade)** : effective à la prochaine date de renouvellement. Aucun remboursement au prorata n'est effectué pour la période en cours.
- Si vous dépassez la limite de 50 factures du plan Starter, la création de nouvelles factures est bloquée jusqu'au mois suivant ou jusqu'à un upgrade.

## Essai gratuit

Tout nouveau compte bénéficie de **14 jours d'essai gratuit** du plan Business, sans carte bancaire. À la fin de l'essai, le compte bascule en lecture seule tant qu'aucun plan n'est choisi.
