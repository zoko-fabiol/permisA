# Mémoire du projet et graphe de connaissances

Tout est local : aucun fichier n'est envoyé à un service extérieur.

- **Notes** : `notes/`, au format Obsidian. Point d'entrée : `notes/index.md`. Le dossier s'ouvre tel quel comme coffre Obsidian.
- **Graphe** :
  - `node knowledge/build-graph.mjs` le met à jour en ne relisant que les fichiers modifiés (`--full` pour tout relire) ;
  - ouvrir `knowledge/knowledge-graph.html` dans le navigateur, puis recharger la page après chaque mise à jour ;
  - dossiers indexés, catégories, alias et libellés : `config.json`.
- **Graphify** : `graphify-out/`, non versionné, en mode « code seulement » (local, sans IA). Les exclusions sont dans `.graphifyignore`.
  - `graphify def NOM`, `graphify callers NOM`, `graphify importers FICHIER` : retrouver une définition, qui appelle quoi, qui importe un fichier ;
  - `graphify query "question"` : une vue d'ensemble sur une question.
- **Mise à jour automatique** : les hooks de `.claude/settings.local.json` lancent `knowledge/hook-sync.mjs` après chaque modification faite par Claude.
- **Installé par** `node "%USERPROFILE%\.claude\project-memory\init-project.mjs"`. Le relancer met les scripts à jour sans toucher aux notes.

## Écrire une note

```
---
type: decision        # decision | regle | bug | note
titre: Titre lisible
date: AAAA-MM-JJ
fichiers:
  - src/chemin/du/fichier.ts
tags: [mot]
---
# Titre lisible

Texte, liens vers d'autres notes : [[autre-note]].
```

Ajouter chaque nouvelle note dans `notes/index.md`, et une ligne au journal du mois. Jamais de secret, de mot de passe, d'e-mail ni de donnée personnelle dans une note.
