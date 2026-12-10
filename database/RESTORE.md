# Sauvegarde et restauration de la base Vitro

## Ce qui est sauvegardé
- **Sauvegardé :** tout le schéma `public` (structure, données, fonctions, triggers, RLS, droits `GRANT`/`REVOKE`).
  - Le workflow `.github/workflows/backup.yml` le fait chaque nuit (2h à Paris en hiver, 3h en été), et on peut le lancer à la main (onglet **Actions** → **Sauvegarde nocturne** → **Run workflow**).
  - Chaque sauvegarde est chiffrée (AES-256, phrase secrète `BACKUP_PASSPHRASE`) et conservée **14 jours** dans les artefacts privés du dépôt.
- **Testé chaque nuit :** le fichier chiffré est déchiffré puis restauré dans une base PostgreSQL vide. Le nombre de lignes de chaque table est comparé à la vraie base.
  - En cas d'échec, le workflow passe au rouge et GitHub envoie un e-mail.
- **Non sauvegardé :**
  - les photos du bucket `site-media` : on les recopie en régénérant les démos (`run_copywriter(slug, refresh_material=True)`) ;
  - le compte admin du QG (schéma `auth`) : on le recrée dans Supabase → Authentication.

## Secrets GitHub (Settings → Secrets and variables → Actions)
| Secret | Valeur |
|---|---|
| `SUPABASE_DB_URL` | Supabase → bouton **Connect** → **Session pooler** (port 5432), avec le mot de passe de la base à la place de `[YOUR-PASSWORD]`. Un caractère spécial du mot de passe (`@`, `#`, `/`, `%`…) doit être encodé (`@` → `%40`), ou alors on choisit un mot de passe sans caractère spécial. |
| `BACKUP_PASSPHRASE` | Phrase secrète longue (20 caractères minimum), rangée dans le gestionnaire de mots de passe. **Sans elle, les sauvegardes sont illisibles.** |
| `SUPABASE_URL` | Supabase → **Project Settings** → **API** → URL du projet (`https://<ref>.supabase.co`). Utilisé par la purge RGPD quotidienne (`.github/workflows/purge.yml`). |
| `SUPABASE_SECRET_KEY` | Clé secrète `sb_secret_...` (même page, section clés API). Donne un accès complet à la base : ne jamais l'afficher ni la coller ailleurs que dans les secrets. La purge n'utilise aucun autre secret. |

> Après un changement du mot de passe de la base (rotation des clés), mettez à jour `SUPABASE_DB_URL`. Sinon la sauvegarde suivante échoue.
>
> **Rotation de la clé secrète Supabase :** à chaque régénération de `sb_secret_...`, mettez à jour `SUPABASE_SECRET_KEY` ici (et dans les `.env` du backend et du QG). Sinon la purge quotidienne passe au rouge. Prévoir cette rotation au moins une fois par an, et sans attendre en cas de fuite.

## Restaurer (incident réel)
Prérequis sur l'ordinateur :
- `gpg` (`brew install gnupg`) ;
- un client PostgreSQL **de la même version que le serveur, ou plus récent** (`brew install postgresql@17`). La version du serveur s'obtient dans le SQL Editor avec `SHOW server_version;`.

> Une exécution **rouge** peut quand même avoir conservé un fichier (sauvegarde gardée même si le test de restauration a échoué) : prenez de préférence celui d'une exécution **verte**.

1. **Télécharger** : GitHub → **Actions** → **Sauvegarde nocturne** → une exécution verte → section **Artifacts** → `vitro-<date>`.
   - Le `.zip` téléchargé contient `vitro-<date>.dump.gpg`.
2. **Déchiffrer** (la phrase secrète est demandée) :
   ```bash
   gpg --output vitro.dump --decrypt vitro-<date>.dump.gpg
   ```
3. **Choisir la cible :**
   - **Recommandé : un nouveau projet Supabase** en région UE.
     - Y recréer le bucket **public** `site-media`.
     - Ne basculer les variables d'environnement (`SUPABASE_URL`, clés) vers ce projet qu'**après l'étape 5**.
   - **Le projet actuel :** l'option `--clean` ci-dessous **supprime puis recrée** chaque table du schéma `public`. Toutes les données écrites depuis la sauvegarde sont perdues. Arrêtez d'abord l'API et les workers.
4. **Restaurer.** L'adresse « Session pooler » de la cible est mise dans une variable, pour ne pas laisser le mot de passe dans l'historique du terminal : `read -s` attend qu'on la colle, sans l'afficher.
   ```bash
   read -s PGURL && export PGURL
   pg_restore --dbname="$PGURL" --clean --if-exists --no-owner --single-transaction --exit-on-error vitro.dump
   ```
   - `--single-transaction` : en cas d'erreur, rien n'est modifié.
5. **Vérifier les droits (obligatoire).** Sur un nouveau projet, Supabase donne par défaut tous les droits à `anon` et `authenticated`, sur chaque table et chaque fonction. La sauvegarde **ne retire pas** ces droits. La RLS (activée, sans policy) protège encore les données, mais il faut remettre les verrous. Dans le SQL Editor :
   ```sql
   -- Attendu : aucune ligne.
   SELECT grantee, table_name, privilege_type
   FROM information_schema.role_table_grants
   WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated');

   -- Attendu : seulement les RPC publiques (get_public_site, record_visit, record_click, submit_quote_request).
   SELECT DISTINCT grantee, routine_name
   FROM information_schema.routine_privileges
   WHERE routine_schema = 'public' AND grantee IN ('anon', 'authenticated', 'PUBLIC');
   ```
   - Si une ligne en trop apparaît, relancez toutes les lignes `REVOKE …` puis `GRANT EXECUTE …` de `database/schema.sql`.
   - Pour une fonction non publique encore listée : `REVOKE ALL ON FUNCTION public.<nom>(<types>) FROM PUBLIC, anon, authenticated;`.
   - Refaites ensuite les deux vérifications.
6. **Nettoyer :** supprimer `vitro.dump` (données en clair) et le `.zip`, puis faire `unset PGURL`.
7. **Après la restauration :**
   - Relancer la purge RGPD **avant toute prospection** : la sauvegarde peut contenir des prospects purgés depuis.
     - Une purge planifiée existe (`.github/workflows/purge.yml`, chaque jour à 4h UTC), mais elle ne suffit pas : lancez-la tout de suite, sans attendre le lendemain (**Actions** → **Purge RGPD** → **Run workflow**, d'abord en simulation).
     - Après une restauration, le garde-fou massif (plafond de 50 prospects ou 25 % des commerces) peut bloquer la purge (code de sortie 3). Vérifiez les nombres de la simulation, puis cochez `apply` **et** `force` seulement si ces nombres sont normaux.
     - Ou en local :
       ```bash
       cd backend
       PYTHONPATH=. .venv/bin/python -m scripts.purge_prospects          # simulation : liste
       PYTHONPATH=. .venv/bin/python -m scripts.purge_prospects --apply  # suppression réelle (--force : lève le garde-fou)
       ```
   - Vérifier que `do_not_contact` est bien présent, ainsi que la clé de la liste d'opposition (migration 020) : sans elle, les empreintes ne correspondent plus à rien et la prospection s'arrête (« dnc secret missing »).
    ```sql
    SELECT count(*) FROM public.dnc_secret;  -- attendu : 1
    SELECT grantee FROM information_schema.routine_privileges
     WHERE routine_schema = 'public' AND routine_name = 'dnc_digests';  -- attendu : service_role seulement (et le propriétaire)
    ```
    Ne recréez **jamais** une nouvelle clé : toutes les oppositions existantes deviendraient introuvables. Restaurez-la depuis une sauvegarde.
   - Recréer le compte admin du QG si besoin.
   - Régénérer les photos manquantes.
   - Revalider les sites : une modification depuis le QG suffit pour chaque site.

## RGPD
Les sauvegardes, qui contiennent des données de prospects, sont stockées chez GitHub, possiblement hors UE. Elles sont chiffrées avec une phrase secrète que seul le fondateur détient. À inscrire au registre des traitements et à confirmer par double relecture (CLAUDE.md §8).
