---
name: etape
description: Mène UNE étape numérotée de Vitro de bout en bout (plan, validation du fondateur, sous-agents, vérification, relecture, commit squashé sur main). À utiliser quand le fondateur tape /etape <numéro> <sujet>, ou demande de lancer, poursuivre ou enregistrer une étape.
---

# /etape [NN] [sujet]

Exemples : `/etape`, `/etape juridique`, `/etape 47 juridique`. Tout se fait en français. Les règles de `CLAUDE.md` priment sur cette skill.

## Arguments (tous facultatifs)
- **Numéro absent** : le déduire de `git log --format=%s | grep -m1 -oE '^Étape [0-9]+'`, puis ajouter 1. Si un numéro est donné mais ne suit pas le dernier, le signaler.
- **Sujet absent** : lire la feuille de route (non publiée) et proposer 2 ou 3 lignes non cochées (`- [ ]`) faisables maintenant (aucun achat, aucune dépendance non livrée, aucun blocage juridique). Pour chacune, donner en une ligne l'intérêt et la taille. Laisser le fondateur choisir et **ne rien commencer avant son choix**.
- **Nom de branche** : sujet en minuscules, sans accent ni espace, avec des tirets, en 1 à 3 mots (ex. `feat/47-juridique`).

## 0. Avant de commencer
- `git status` et `git log -3 --format='%h %ar %s'`. Des changements non commités qui ne viennent pas de cette session, ou un commit très récent, peuvent signaler une autre session au travail. Dans ce cas, **s'arrêter** et dire au fondateur quels fichiers sont concernés.
- Lire dans la feuille de route (non publiée) la ligne de l'étape et ses dépendances.
- Ne faire **que** cette étape. Si l'étape suivante paraît évidente, la proposer, ne pas la commencer.

## 1. Plan → « ok »
- Présenter un plan court : objectif, fichiers touchés, migration SQL éventuelle, tests prévus, risques, questions.
- Signaler toute nouvelle dépendance lourde et **tout test existant qui serait modifié**. Ces deux points demandent un accord explicite.
- **Attendre le « ok » du fondateur.** Sans « ok », aucune écriture.

## 2. Réalisation
- Déléguer l'implémentation à `vitro-backend` et `vitro-frontend`, avec un cahier des charges précis : fichiers, contrat, tests attendus, règles de `CLAUDE.md` concernées.
- Migration SQL : fichier `database/migrations/NNN_*.sql` idempotent, ajouté aussi à `database/schema.sql`. **Le fondateur l'applique lui-même** dans le SQL Editor : donner les clics pas à pas et attendre « c'est fait ».
- Jamais de policy RLS ni de GRANT sans validation humaine. Jamais de modification des `.env` du fondateur. Jamais de secret affiché dans la conversation.

## 3. Vérification (par moi, jamais sur parole)
Relancer moi-même, après chaque livraison de sous-agent :
- Backend : `cd backend && PYTHONPATH=. .venv/bin/python -m pytest -q`
- Dashboard et site-template (selon ce qui a changé) : `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run build`
- Relire le diff complet (`git diff`). Si l'étape a un écran ou une route, la vérifier en vrai (serveur local, requête ou navigateur).
- Donner le nombre exact de tests passés. En cas d'échec, le dire avec la sortie.

## 4. Relecture
- Faire relire le diff par `vitro-reviewer` : sécurité, RGPD, chiffres, budget, règles de `CLAUDE.md`.
- Corriger les points réels, écarter les faux positifs en disant pourquoi, puis revérifier (étape 3).
- Mettre à jour la feuille de route (non publiée) (case cochée) et, si une règle change, `CLAUDE.md`, avec l'accord du fondateur.

## 5. Bilan → « ok » pour enregistrer
- Résumer : ce qui est fait, les tests, ce qui reste à faire par le fondateur (migration, clés, achat), ce qui n'a pas pu être vérifié.
- **Attendre le « ok »** avant de commiter.

## 6. Enregistrement (après « ok »)
Ne commiter que les fichiers de l'étape (`git add` fichier par fichier, jamais `.env`, `.env.local` ni secret).

```bash
git checkout -b feat/NN-sujet        # docs/NN-sujet pour une étape de documentation
git add <fichiers de l'étape>
git commit -F <message>
git checkout main
git merge --squash feat/NN-sujet
git commit -C feat/NN-sujet
git branch -D feat/NN-sujet
git push origin main
```

Format du message :

```
Étape NN : <titre court>
- <point clé 1>
- <point clé 2>
```

Terminer par : « Étape NN enregistrée et poussée sur main. **Rien n'est déployé.** » La mise en production reste au fondateur (procédure de déploiement non publiée).
