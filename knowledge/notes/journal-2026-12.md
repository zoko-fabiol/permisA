---
type: note
titre: Journal 2026-12
date: 2026-12-14
tags: [journal]
---
# Journal 2026-12

- **14 déc.** : mémoire du projet initialisée (`knowledge/`, Graphify).
- **14 déc.** : paiement SasPay audité contre la doc (conforme) ; reprise d'un paiement en attente côté navigateur ([[paiement-saspay]]).
- **14 déc.** : paiement aligné sur CSW-Arcade : page hébergée SasPay par défaut, clé seule obligatoire ; bug `return_url` sans référence corrigé ([[paiement-saspay]]). Commits 1fd92f2 + 95d8e74, déployé sur Netlify (`npm run netlify:deploy`, deploy 6b2070611c3a0a60101a3f03, état ready). Depuis ce poste, la poignée de main TLS vers `*.netlify.app` échouait juste après (api.netlify.com OK) : vérification HTTP du site faite seulement via l'API Netlify.
- **15 déc.** : variables Netlify complétées, redéploiement par push d'un commit vide (36638af) ; site en ligne vérifié par HTTP, messages d'échec (c19961e) désormais servis ([[paiement-saspay]]).
- **15 déc.** : bouton admin « Valider le paiement » pour valider une commande sans SasPay (essais, paiements WhatsApp) ([[paiement-saspay]]).
- **15 déc.** : bouton « Simuler le paiement (admin) » sur la page d'achat, visible seulement pour l'admin connecté ([[paiement-saspay]]).
- **15 déc.** : bug corrigé, la connexion admin répondait 500 sur Netlify (IP vide + corps de formulaire en Buffer derrière serverless-http) ([[paiement-saspay]]).
- **15 déc.** : « Simuler le paiement » rendu public (sans admin) à la demande de l'utilisateur, coupé par `SIMULATION_PAIEMENT=non` ([[paiement-saspay]]).
- **15 déc.** : bouton « Simuler le paiement » entièrement retiré à la demande de l'utilisateur ; reste « Valider le paiement » dans l'admin ([[paiement-saspay]]).
- **15 déc.** : mot de passe du PDF (numéro de téléphone) affiché sur le site : confirmation, formulaire, bandeau, FAQ ([[paiement-saspay]]).
