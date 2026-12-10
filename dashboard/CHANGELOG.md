# Journal des modifications du dashboard

Chaque modification est datée et documente : les fichiers touchés, le changement
visible, la raison et la vérification effectuée.

## 2026-11-24 — Barre d’énergie renommée « Budget IA »

- **Fichiers** : `src/components/game/energy-bar.tsx`, `src/lib/game.ts` (commentaire).
- **Changement** : les libellés visibles « Énergie » deviennent « Budget IA »
  (état normal, état « backend arrêté », infobulle). Aucun changement de logique,
  de calcul ni d’identifiants internes (`Energy`, `EnergyBar`, `getEnergy` restent
  inchangés).
- **Raison** : la barre représente le budget API quotidien restant, pas une jauge
  de jeu. Le libellé « Budget IA restant » était déjà utilisé dans les tuiles de la
  page « Aujourd’hui » ; tout est désormais cohérent.
- **Vérification** : `npm run lint`, `npx tsc --noEmit`.
