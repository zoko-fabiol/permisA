# Déploiement et validation

## Netlify + Firebase (parcours visé)

Le projet sert les pages statiques depuis `public/`; les routes de paiement,
webhook, administration et téléchargement sont traitées par une fonction
Netlify Node.js 22. Firestore est utilisé uniquement depuis cette fonction via
Firebase Admin SDK. Les règles empêchent le navigateur de lire ou modifier les
commandes.

1. Dans Firebase Console, ouvrir le projet `livre-permis-a`, créer la base
   Cloud Firestore en mode production et choisir une région proche des clients
   (par exemple `europe-west1`). La région ne peut pas être changée après
   création. Firestore peut utiliser le forfait Spark dans ses quotas; aucune
   Cloud Function Firebase n’est utilisée.
2. Créer un compte de service dédié avec les droits de lecture/écriture
   Firestore (pas le rôle Owner), télécharger son JSON une seule fois et le
   garder privé.
3. Depuis un environnement connecté à Firebase CLI, publier les règles,
   index et politiques TTL du dépôt :
   `npx firebase-tools deploy --only firestore:rules,firestore:indexes --project livre-permis-a`.
4. Relier le dossier du projet à un site Netlify. Le PDF est ignoré par Git et
   reste privé dans le document Firestore `private_assets/permis-a-guide`.
   Après avoir relié Netlify (`netlify link`, choisir `permisa`), exécuter une
   fois `npm run firestore:sync-pdf`. Cette commande lit le compte de service
   depuis les variables de fonction Netlify sans l’afficher, puis stocke le PDF
   dans Firestore. Le document est limité à 576 Ko; le PDF actuel fait 458 539
   octets. Les règles Firestore interdisent l’accès client; seul le serveur
   utilise le SDK Admin. Sous Windows, lancer ensuite `npm run netlify:deploy`
   pour publier manuellement, ou pousser le commit sur `main` pour le
   déploiement Git. La préparation utilise le binaire Linux de Muhammara et
   restaure le binaire Windows local. Ne lancez pas directement
   `netlify deploy --build` sous Windows.
5. Dans les variables d’environnement Netlify, configurer les valeurs de
   [`.env.netlify.exemple`](./.env.netlify.exemple). À renseigner :
   `URL_SITE`, `FIREBASE_PROJECT_ID=livre-permis-a`,
   `FIREBASE_SERVICE_ACCOUNT_JSON` (JSON du compte de service), `PRIX_FCFA`,
   `SASPAY_URL_BASE`, `SASPAY_CLE_SECRETE`, `ADMIN_MOT_DE_PASSE_HASH`,
   `SESSION_SECRET` et
   `VENDEUR_WHATSAPP=237694116078`.
   `SASPAY_SECRET_WEBHOOK` est facultatif : laissez-le vide pour fonctionner
   sans webhook.
   Node 22 est fixé par `.nvmrc` et `netlify.toml`; définir aussi
   `AWS_LAMBDA_JS_RUNTIME=nodejs22.x` dans Netlify pour le runtime des fonctions.
6. Commencer avec `https://sandbox-api.saspay.me/api/v1` et une clé `sk_test_`.
   Sans webhook, le retour du client lance la vérification du statut directement
   auprès de SasPay. Si vous choisissez d’activer les webhooks, configurez
   `https://votre-site.netlify.app/api/webhooks/saspay` dans SasPay et copiez
   son secret signé dans `SASPAY_SECRET_WEBHOOK`.
7. Tester l’intégralité du parcours sandbox : MTN/Orange, redirection checkout
   si fournie, retour navigateur, vérification du statut, idempotence,
   montant/devise, administration et téléchargement protégé du PDF. Sans
   webhook, le statut est vérifié lorsque le client revient sur le site.
8. Ne configurer l’URL live et les nouveaux secrets live qu’après validation.
   Révoquer la clé live qui a été partagée dans la conversation; ne jamais
   envoyer une clé par chat ni la mettre dans le code.
9. Pour lier `livre.flashbb.live`, ajouter le domaine personnalisé dans Netlify
   et suivre les instructions DNS affichées. Ne change pas encore les DNS
   Hostinger tant que l’URL Netlify n’a pas passé les tests; le contenu
   Hostinger existant reste intact jusqu’à ce changement.

La configuration Web Firebase fournie (apiKey, authDomain, appId) n’est pas le
compte de service. L’API utilise le projet Firebase uniquement côté serveur;
le `apiKey` client n’est ni une clé SasPay ni un secret Firestore.

Le paquet natif utilise sa variante avec sources et Netlify est configuré pour
la compiler directement, sans tenter de télécharger le binaire précompilé.
Après compilation, la préparation Netlify retire les sources C++ inutiles au
runtime avant d’empaqueter la fonction. Le build Linux nécessite un compilateur
C/C++, `make` et Perl. Le PDF n’est inclus ni dans Git ni dans le paquet Netlify;
la fonction le lit depuis Firestore au démarrage.

**Limite de vérification :** le build hébergé et les limites runtime Netlify
doivent être testés sur le site lié avant tout paiement réel.

## Option alternative : Hostinger avec MySQL

Cette procédure est une architecture distincte de la configuration Netlify +
Firebase ci-dessus. L’offre Premium v6 repérée sur le compte ne fait pas tourner
cette application Node.js; le site ne peut y être déployé comme API sans
changer d’offre ou d’architecture. La racine `livre.flashbb.live` contient déjà
un site. Ne pas déployer dessus sans sauvegarde et confirmation explicite, car
un déploiement remplace son contenu.

Pour Business/Cloud Node.js :

1. Dans hPanel, créer l’application Node.js Web App depuis le dépôt ou une
   archive du projet.
2. Sélectionner **Node.js 22** (la dépendance `tar` est forcée à une version
   corrigée qui exige Node 22) et le script de démarrage `npm start`.
3. Configurer les variables d’environnement dans hPanel, pas dans le dépôt.
   Hostinger documente la configuration Node.js dans son
   [guide de déploiement](https://www.hostinger.com/tutorials/how-to-deploy-a-codex-app/).
4. Créer une base et un utilisateur MySQL. Importer `sql/schema.sql` dans une
   base neuve. Si la base a déjà l’ancien schéma, sauvegarder la base puis
   exécuter une fois `sql/migrations/001-admin-saspay-upgrade.sql`; ne pas
   appliquer cette migration après avoir importé le schéma complet.
5. Placer le PDF source dans un répertoire privé hors de `public/` et fournir
   son chemin absolu dans `LIVRE_PDF_CHEMIN`. Le processus doit pouvoir lire ce
   fichier et écrire dans `DOSSIER_TMP`.
6. Déployer, puis vérifier `https://votre-domaine/healthz` et l’écran
   d’administration `/admin`.

## 2. Variables d’environnement

Configurer au minimum :

- `NODE_ENV=production`, `PORT` fourni par Hostinger et `URL_SITE` avec
  l’origine HTTPS du domaine.
- `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` avec les valeurs
  fournies par hPanel.
- `PRIX_FCFA`, `LIVRE_PDF_CHEMIN`, `DOSSIER_TMP` et
  `VENDEUR_WHATSAPP=237694116078`.
- `ADMIN_MOT_DE_PASSE_HASH`, généré avec `npm run hash:password`, et un
  `SESSION_SECRET` aléatoire d’au moins 32 caractères.
- Ne pas activer le mode démo sur le site. Pour les essais, configurer SasPay
  avec les identifiants sandbox ci-dessous. Le fichier `.env.exemple` ne
  contient aucune vraie clé.

Les variables `SASPAY_URL_BASE` et `SASPAY_CLE_SECRETE` sont nécessaires avec
`PAIEMENT_MODE=saspay` :

- `SASPAY_URL_BASE=https://sandbox-api.saspay.me/api/v1` pour la sandbox.
- `SASPAY_CLE_SECRETE` : clé secrète sandbox. SasPay l’utilise comme Bearer;
  elle n’est jamais transmise au navigateur.
- `SASPAY_SECRET_WEBHOOK` (facultatif) : secret de signature configuré lors de
  la création ou rotation du webhook dans le tableau de bord SasPay. Sans cette
  variable, le serveur n’expose pas la route webhook et vérifie le paiement
  auprès de SasPay lorsque le client revient consulter sa commande.

La documentation SasPay n’exige pas de clé publique pour ces appels serveur.
Ne pas réutiliser une clé live précédemment partagée dans la conversation :
la révoquer et la renouveler dans SasPay avant toute configuration en direct.

## 3. Essais SasPay sandbox

1. Utiliser uniquement des identifiants `sk_test_...` et l’URL sandbox.
2. Pour tester sans webhook, ne configurez pas d’URL webhook dans SasPay.
   Pour activer les webhooks, configurez
   `https://votre-domaine/api/webhooks/saspay` et abonnez-vous au minimum à
   `transaction.success` et `transaction.failed`.
3. Si les webhooks sont activés, copiez le secret de signature affiché par
   SasPay dans `SASPAY_SECRET_WEBHOOK` et vérifiez qu’il correspond.
4. Passer `PAIEMENT_MODE=saspay`, redéployer, puis effectuer un paiement sandbox
   MTN et Orange avec des coordonnées de test SasPay.
5. Vérifier la notification SoftPay ou la redirection `checkout_url`, le retour
   navigateur vers la commande, le statut vérifié côté serveur, le montant XAF,
   la devise `XAF` et le téléchargement après confirmation. Si les webhooks
   sont activés, vérifier aussi leur réception et leur signature.
6. Rejouer une requête avec le même `requestId` et confirmer qu’elle ne crée pas
   un second paiement. Si les webhooks sont activés, vérifier aussi une
   signature invalide, un horodatage de plus de cinq minutes, un montant/devise
   incohérent et un événement en double.
7. Gardez les identifiants sandbox après les essais. N’activer le mode live
   qu’après validation du parcours, du domaine HTTPS et des identifiants live
   renouvelés.

Le webhook utilise le corps HTTP brut, la signature HMAC-SHA256 sur
`timestamp.corps`, une tolérance de cinq minutes, puis vérifie aussi la
transaction auprès de SasPay. L’application n’accorde le lien qu’après
confirmation et concordance du montant/devise.

## 4. Vérifications manuelles du PDF

Télécharger un PDF d’essai et l’ouvrir dans Adobe Acrobat Reader sur ordinateur,
Android et iOS :

- vérifier que le PDF demande le numéro client à neuf chiffres (sans `+237`)
  comme mot de passe utilisateur;
- vérifier les 70 pages, les formulaires et les QCM interactifs;
- remplir et enregistrer quelques champs, puis fermer et rouvrir le fichier;
- vérifier le filigrane nominatif et le pied de page sur plusieurs pages;
- vérifier l’impression et le remplissage de formulaire, et que la modification
  du contenu est restreinte;
- télécharger cinq fois, vérifier le refus du sixième téléchargement et
  l’expiration du lien après 72 heures avec un jeton de test.

Les lecteurs PDF mobiles peuvent gérer différemment les actions JavaScript
AcroForm; confirmer le fonctionnement réel des QCM dans Acrobat mobile avant
de promouvoir cette compatibilité.

## Sources techniques

- [API SasPay — paiements](https://docs.saspay.me/api-reference/payments)
- [API SasPay — SoftPay](https://docs.saspay.me/api-reference/payments/softpay)
- [API SasPay — vérification](https://docs.saspay.me/api-reference/payments/verify)
- [API SasPay — webhooks et signature](https://docs.saspay.me/api-reference/webhooks)
