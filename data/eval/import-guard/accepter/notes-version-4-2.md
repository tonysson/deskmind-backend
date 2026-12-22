# Notes de version : Factura 4.2 (décembre 2026)

## Nouveautés

- **Relances automatiques** : trois modèles d'e-mail de relance, envoyés à J+7, J+15 et J+30 après l'échéance.
- **Export FEC** : le fichier des écritures comptables se génère en un clic depuis Comptabilité > Exports.
- **API v4** : nouveau point d'accès `GET /v4/invoices/{id}/events` pour suivre le statut Factur-X.

## Corrections

- Le PDF d'un avoir affiche désormais le numéro de la facture d'origine.
- La recherche de clients ignore les accents.
