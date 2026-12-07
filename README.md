# Vente du guide Permis A moto

Le parcours Netlify utilise des fonctions Node.js 22 et Firestore via le SDK
administrateur Firebase. Les clés SasPay, le compte de service et le PDF source
restent côté serveur. Les règles Firestore refusent tout accès direct depuis le
navigateur.

## Préparer le projet Firebase et Netlify

Suivre [DEPLOIEMENT.md](./DEPLOIEMENT.md) pour créer la base Firestore, publier
les règles/index, configurer les variables secrètes Netlify et relier le domaine.
Le projet Firebase attendu est `livre-permis-a`.

La configuration Web Firebase (`apiKey`, `appId`, etc.) identifie l’application
navigateur; elle ne donne pas les droits serveur et n’est volontairement pas
utilisée ici. Les fonctions Netlify utilisent `FIREBASE_SERVICE_ACCOUNT_JSON`
comme variable d’environnement privée. Ne pas placer le compte de service dans
`public/` ni dans le dépôt.

Les paiements réels ne fonctionnent qu’avec les identifiants SasPay configurés
dans Netlify. Aucun mode démo n’est activé dans le déploiement Netlify. La clé
live partagée précédemment doit être révoquée et renouvelée avant toute
utilisation réelle.

## Développement et tests

- `npm ci` installe les dépendances Node.js 22.
- `npm test` lance les tests du serveur, de l’administration, de la livraison
  PDF, de la configuration Netlify/Firestore et des appels SasPay simulés.
- `npm run test:pdf` valide la structure et le chiffrement du PDF source.
- `npm start` reste l’entrée locale du déploiement MySQL/Hostinger.

Le PDF source est ignoré par Git. Pour Netlify, il doit être présent localement
au moment du build afin que `netlify.toml` l’inclue uniquement dans le paquet de
la fonction privée, jamais dans le dossier public.
