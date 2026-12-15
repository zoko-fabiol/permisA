---
type: note
titre: Paiement SasPay (parcours complet)
date: 2026-12-14
tags: [paiement, saspay, netlify, firestore]
---
# Paiement SasPay

## Décision (14 déc., révisée) : tout sur le site, SoftPay par défaut
L'utilisateur ne veut pas de redirection vers l'interface SasPay : la méthode par défaut est **SoftPay** (demande MTN/Orange poussée sur le téléphone, le client reste sur le site), comme l'onglet Mobile Money de CSW-Arcade. Un seul nom et un e-mail vide sont acceptés (prénom = nom, e-mail de repli). Si SasPay renvoie malgré tout une `checkout_url` (opérateur qui l'exige), le navigateur y est redirigé : non évitable côté site.

## Page hébergée (`SASPAY_METHODE=checkout`, plus le défaut)
Parcours d'abord retenu puis écarté par l'utilisateur : `POST checkout-sessions/` → redirection `checkout_url`, le client choisit MTN/Orange chez SasPay. Configuration minimale : `SASPAY_SECRET_KEY` (ou `SASPAY_CLE_SECRETE`) seule ; URL déduite de la clé (`sk_test_` → sandbox, sinon live), voir `src/saspay-config.js`.
- La session est stockée dans `saspay_transaction_id` avec le préfixe `session:` (pas de migration MySQL, VARCHAR(100) suffit).
- Vérification : `GET checkout-sessions/{id}/status/` → `transaction_id` → `payments/{id}/verify/` (montant, XAF). `SUCCESS` → `SUCCES` ; session `EXPIRED/CANCELLED` → `EXPIRE` ; transaction `FAILED` laisse la commande en attente (le client peut réessayer sur la même page SasPay).
- Pas d'`Idempotency-Key` sur les sessions : `/initier` relit la commande et réutilise `saspay_checkout_url` au lieu de créer une seconde session.
- En checkout, un seul nom et un e-mail vide sont acceptés (e-mail de repli `client-<ref>@<hôte du site>`).
- Bug corrigé : `initiatePayment` recevait la commande sans `reference` → `return_url` valait `/?paiement=undefined`.
- Non vérifié : SasPay n'a jamais confirmé XAF/CM sur la page hébergée (exemples en XOF/BJ) ; à valider par un premier paiement sandbox.
- Différence voulue avec CSW-Arcade : CSW ne contrôle ni montant ni devise et crédite sur simple statut ; ici le lien PDF n'est donné qu'après vérification montant + XAF.

## Parcours (SoftPay, `SASPAY_METHODE=softpay`)
1. Navigateur `POST /api/paiement/initier` (`src/routes/paiement.js`) avec `requestId` UUID (idempotence) → commande `EN_ATTENTE` (Firestore sur Netlify, MySQL sur Hostinger).
2. Serveur appelle SasPay `POST payments/softpay/` (`src/services/saspay.js`), `Idempotency-Key = requestId`, réseau `mtn_cm` / `orange_cm`, montant chaîne `"2000.00"`, `return_url = /?paiement=REF`.
3. Si `checkout_url` : redirection ; sinon le navigateur interroge `GET /api/paiement/statut` toutes les 4 s (180 s max).
4. `/statut` → `commandes.obtenir()` vérifie auprès de SasPay (`payments/{id}/verify/`, limité à 1 appel / 4 s par `claimSasPayVerification`), contrôle id, `XAF`, `requested_amount`, puis `SUCCESS→SUCCES`, `FAILED→ECHEC`, `CANCELLED→EXPIRE`. Le jeton de téléchargement (72 h, 5 téléchargements) n'est créé qu'à `SUCCES`.
5. Webhook facultatif (`SASPAY_SECRET_WEBHOOK`) : HMAC-SHA256 sur `timestamp.corps`, tolérance 300 s, re-vérification SasPay ; `transaction.cancelled` acquitté (204) sans effet.

## Conformité à la doc SasPay (vérifiée le 14 déc.)
Statuts `PENDING/SUCCESS/FAILED/CANCELLED` (CANCELLED « jamais atteint » actuellement), aucun délai d'expiration documenté, réseaux `mtn_cm`/`orange_cm` actifs, en-têtes `X-Webhook-Signature/Timestamp/Event`.

## Reprise d'un paiement en attente (14 déc.)
`public/js/app.js` garde `pma_en_cours` ({reference, date}, 24 h) dans `localStorage` tant que le statut n'est pas final ; au rechargement, un bandeau « Vérifier mon paiement » relance `verifierCommande`. Effacé à `SUCCES`/`ECHEC`. Évite qu'un client qui valide l'USSD perde sa référence et paie deux fois.

## Messages d'échec (15 déc.)
`src/services/motifs-paiement.js` : SasPay ne publie pas de codes d'échec ; le motif est un texte libre (`attempts[].error_message/error_code`, `status_logs[].reason`, lus dans la vérification, sinon `GET transactions/{id}/`). Classement par mots-clés FR/EN : SOLDE_INSUFFISANT, CODE_PIN, DELAI, ANNULE, NUMERO, PLAFOND, OPERATEUR, SERVICE, AUTRE. Piège : « Solde opérateur insuffisant côté gateway » = problème côté SasPay/opérateur → SERVICE, pas le client.
- Stocké dans Firestore `motif_echec` ; `/statut` renvoie `motif` + message clair. MySQL : pas de colonne, message générique.
- Refus SasPay à la création (4xx : `invalid_customer`, `invalid_method`, `no_route_available`, 401…) → 422 avec message, commande passée en ECHEC, le navigateur propose « Réessayer » avec un nouveau requestId.
- Les mots-clés sont des suppositions : à ajuster avec les vrais textes vus dans les journaux (`npx netlify logs --source functions --function api`).

## Netlify : crédits épuisés (15 déc.)
Le déploiement de c19961e (messages d'échec) est refusé : « Skipped due to account credit usage exceeded » (CLI : `JSONHTTPError: Forbidden`). En ligne : bc8598f (SoftPay, 1000 FCFA, nouvelle clé). Piège : le site est relié à GitHub, donc chaque `git push` sur main lance un build en plus de `npm run netlify:deploy` → deux déploiements comptés. Choisir l'un ou l'autre (push seul suffit). Vérifier l'état : `npx netlify api listSiteDeploys`.
Résolu le 15 déc. : variables complétées par l'utilisateur, commit vide 36638af poussé → build GitHub en ligne (`/healthz` 200, `/api/config` 200, `public/js/app.js` servi identique au dépôt). La CLI de ce poste est connectée à un autre compte Netlify que celui du site (`listSiteDeploys` → Not Found) : déployer par `git push`, vérifier par HTTP.

## Incident du 14 déc. : « Paiement non abouti »
SasPay répond 401 « Clé API invalide » à toute requête : la clé live de Netlify (`SASPAY_CLE_SECRETE`) et celle du `.env` local de CSW-Arcade (différentes) sont toutes deux refusées. Diagnostic : `npx netlify logs --source functions --function api --since 2h`. Le code n'est pas en cause (mêmes 401 avant et après le passage en page hébergée).
Résolu : nouvelle clé live fournie par l'utilisateur, acceptée par SasPay (sonde lecture seule → 404 au lieu de 401), enregistrée en secret dans Netlify `SASPAY_SECRET_KEY` (production), `SASPAY_CLE_SECRETE` supprimée, redéployé. Une variable Netlify n'est prise en compte qu'après un nouveau déploiement. Cette clé a transité par la conversation : à renouveler plus tard.

## Validation manuelle (admin, 15 déc.)
Bouton « Valider le paiement » dans `/admin` sur toute commande EN_ATTENTE, ECHEC ou EXPIRE (route `POST /admin/commandes/:ref/valider`, session admin + CSRF, `repository.validateManually`). Passe la commande en SUCCES avec un lien 72 h affiché à l'admin ; la page client encore en attente affiche le téléchargement d'elle-même. Usage : essais sans argent sur le compte, paiements reçus hors SasPay (WhatsApp). Volontairement pas de bouton public : il donnerait le PDF gratuitement. Ces ventes comptent dans le total admin (Firestore : champ `valide_manuellement: true`).
Historique (15 déc.) : un bouton « Simuler le paiement » sur la page d'achat a existé (d'abord réservé à l'admin connecté, puis public via `SIMULATION_PAIEMENT`), puis a été **entièrement retiré** à la demande de l'utilisateur (route `/api/paiement/simuler`, champ `simulation` de `/api/config`, variable). Ne pas le recréer sans demande explicite. Pour un essai sans argent : passer la commande, puis « Valider le paiement » dans `/admin`.

## Mot de passe du PDF
Le PDF livré est chiffré avec le numéro de téléphone saisi à l'achat (9 chiffres, sans 237 ni espaces), `src/services/livraison.js` (`userPassword: telephone`). Affiché au client depuis le 15 déc. : encadré sur l'écran « Paiement confirmé » (numéro réel si connu, sinon « votre numéro de téléphone » après rechargement), aide sous le champ téléphone, bandeau « déjà acheté », question de la FAQ. Le numéro n'est pas gardé dans localStorage.

## Bug : connexion admin en 500 sur Netlify (15 déc.)
Toute requête POST sur `/admin/connexion` répondait « Une erreur interne est survenue. », même avec un mauvais jeton. Deux causes liées à serverless-http (`netlify/functions/api.mjs`) :
1. `request.ip` vide (l'événement Netlify n'a pas `requestContext.identity.sourceIp`) → express-rate-limit plante (`ERR_ERL_UNDEFINED_IP_ADDRESS`). Effet de bord : les limites par IP du paiement (Firestore) partageaient une même clé pour tous les visiteurs. Corrigé dans `normalizedEvent` : IP prise dans `x-nf-client-connection-ip` (sinon première entrée de `x-forwarded-for`), placée en `sourceIp`, et `x-forwarded-for` retiré.
2. Le corps du formulaire arrive en Buffer, ignoré par `express.urlencoded` → jeton CSRF jamais lu. Corrigé dans le routeur admin (décodage du Buffer, 10 Ko max), comme `parseServerlessPaymentJson` pour le JSON.
Test de non-régression : `src/routes/admin-netlify.test.js` rejoue les événements Netlify (formulaire en base64).

## Reste à faire (hors code)
- Parcours sandbox réel MTN + Orange avec une clé `sk_test_` (voir `DEPLOIEMENT.md` §3).
- Passage en live : nouvelle clé live (l'ancienne a été exposée, à révoquer), `SASPAY_URL_BASE=https://api.saspay.me/api/v1`.
