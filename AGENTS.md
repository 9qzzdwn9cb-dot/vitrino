# AGENTS.md — règles communes à tous les agents de code (Claude, Antigravity/Gemini)

La spécification complète (business, architecture, contrat de données) est dans
`CLAUDE.md`. Ce fichier résume les règles **non négociables** pour tout agent qui
modifie ce dépôt.

## Projet
Vitro : usine de sites vitrines (WaaS) pour petits commerçants locaux.
Monorepo :
- `backend/` — FastAPI + agents IA (Python 3.11+, Pydantic v2)
- `site-template/` — UNE seule app Next.js 16 multi-tenant (App Router, Tailwind)
- `dashboard/` — QG de pilotage (Next.js + Tailwind + shadcn/ui)
- `database/schema.sql` — schéma Supabase/PostgreSQL (source de vérité)

## Règles d'architecture
- **Multi-tenant** : jamais un déploiement par client. `site-template/src/proxy.ts`
  (Next.js 16 : `middleware` renommé `proxy`) réécrit `<host>/<chemin>` en `/<host>/<chemin>` ;
  `app/[site]/` résout le hostname en slug (`<slug>.<PREVIEW_BASE_DOMAIN>`) ou `custom_domain`, puis lit
  `site_config` via la fonction SQL `get_public_site(p_slug, p_domain)` (mis en cache, tag `slug:<slug>`).
- **Next.js 16** : APIs différentes des versions antérieures (Cache Components, `use cache`,
  `cacheTag`, `proxy`). Lire `site-template/node_modules/next/dist/docs/` avant d'écrire du code.
- **Revalidation** : après toute écriture d'un `site_config` ou d'un `status`, le backend appelle
  `POST <site-template>/api/revalidate` (Bearer `REVALIDATE_SECRET`, body `{slug, domain?}`).
- **Contrat `site_config`** : toute écriture passe par `backend/schemas/site_config.py`
  (`SiteConfig.model_validate`). Ne jamais écrire un JSON non validé en base.
  Le JSON est en camelCase ; les champs Python en snake_case (alias automatiques).

## Sécurité (critique)
- RLS activé sur toutes les tables, **aucune policy publique**, droits révoqués à
  `anon`/`authenticated`. Ne jamais ajouter de policy ni de GRANT sans validation humaine.
- Clé secrète Supabase (`sb_secret_...`) : backend uniquement. Le front n'utilise que la
  clé publishable, côté serveur, et uniquement via les RPC `get_public_site` et `record_visit` (site-template).
- Ne jamais commiter `.env` ni écrire une clé en dur. Toute nouvelle variable va dans
  `.env.example` (préfixe `VITRO_` côté backend).
- Ne jamais toucher aux enregistrements DNS `MX` des clients (uniquement `A`/`CNAME`).

## Hébergement & prospection
- Vercel Hobby interdit en production (usage commercial). Voir `CLAUDE.md` §3.
- Prospection/RGPD : voir `CLAUDE.md` §8. Ne jamais envoyer de message soi-même, ni contourner
  `do_not_contact`, ni retirer la fin de message imposée (signature, source, STOP).

## Qualité du code
- Python : type hints partout, Pydantic v2 strict (`strict=True`, `extra="forbid"`),
  configuration via `core.config.get_settings()`, client DB via `core.database.get_supabase()`.
- TypeScript : `strict: true`, pas de `any`.
- Appels API externes (Gemini, Apify, PageSpeed, gouv.fr, WhatsApp, Stripe) : timeouts
  explicites, retries avec backoff (`tenacity`) sur 429/5xx, erreurs typées et loguées.
- Modèle Gemini : `settings.gemini_model` (par défaut `gemini-3.8-flash`), jamais en dur.

## UI du template client
- Mobile-first absolu ; bouton Appeler/Réserver sticky en bas sur mobile.
- Chargement instantané (Server Components, pas de JS client inutile). Images : WebP produites par le
  backend, optimisation d'images Next.js désactivée (pas de service facturé).
- Badge « Propulsé par <BRAND_NAME> » selon la **formule** : visible en démo, essai et Essentiel,
  retiré en Premium. Aucun domaine ni nom de marque en dur (variables d'environnement).
- Mentions légales générées depuis `site_config.legal` (SIRET) sur chaque site.

## Workflow
- Travailler étape par étape ; ne pas ajouter de fonctionnalités non demandées.
- Ne pas installer de dépendance lourde sans validation.
- Ne pas modifier les tests existants pour les faire passer.
- Ne commiter qu'après relecture et validation du fondateur (sinon laisser les changements non commités).
