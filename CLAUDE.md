# VITRO — RÈGLES NON NÉGOCIABLES (architecture, hébergement, sécurité, données, conformité)

> Ce fichier ne contient que des **règles**. Les décisions principales sont expliquées dans `DECISIONS.md` ; le plan de travail détaillé n'est pas publié.
> Les règles marquées **(cible)** s'appliquent dès leur livraison ; d'ici là, le code actuel fait foi.
> Sources de vérité : schéma SQL `database/schema.sql` · contrat de site `backend/schemas/site_config.py` · données brutes `backend/schemas/raw_business.py`.

## 1. CONTEXTE
- **Vitro** : usine de sites vitrines loués (WaaS) pour petits commerces locaux (boulangeries, coiffeurs, artisans, restaurants, ostéopathes) au site obsolète ou absent.
- Positionnement : **« Bras droit WhatsApp + Zéro appel manqué »**. Cycle : détection → démo générée par IA → essai gratuit 7 jours → abonnement mensuel.
- Exploitation **en solo**, à distance. Toutes les règles horaires sont en **heure de Paris**.
- **Budget de départ très serré** : zéro abonnement SaaS superflu, offres gratuites à usage commercial autorisé, APIs à l'usage (Gemini Flash, Apify).
- Vitro reste propriétaire du code, du template et de l'hébergement. Le commerçant reste propriétaire de son domaine (à son nom, payé par lui) et de ses données.

## 2. ARCHITECTURE (MONOREPO)
```text
vitro/
├── backend/        # FastAPI + agents IA (Python 3.11+, Pydantic v2) : agents/, core/, schemas/, integrations/, scripts/
├── site-template/  # UNE app Next.js 16 multi-tenant (App Router, Tailwind) : src/proxy.ts, src/app/[site]/
├── dashboard/      # QG de pilotage (Next.js 16 + Tailwind + shadcn/Base UI)
└── database/       # schema.sql (source de vérité) + migrations/NNN_*.sql
```
- **Multi-tenant** : JAMAIS un déploiement par client.
  - `proxy.ts` (ex-`middleware.ts`, renommé en Next.js 16) réécrit `<host>/<chemin>` vers `/<host>/<chemin>`.
  - `app/[site]/` résout le hostname (sous-domaine de démo ou `custom_domain`) et lit `site_config` via la RPC `get_public_site` (cache `use cache`, tag `slug:<slug>`).
- **Revalidation** : toute écriture de `site_config` ou de `status` est suivie de `POST <site-template>/api/revalidate` (Bearer `REVALIDATE_SECRET`) → `revalidateTag`.
- Next.js 16 a des APIs différentes (Cache Components, `use cache`, `cacheTag`, `proxy`) : lire `node_modules/next/dist/docs/` avant d'écrire du code Next.

## 3. HÉBERGEMENT & FINOPS
- **Vercel Hobby INTERDIT en production** : ses CGU excluent tout usage commercial, y compris le site de l'agence et le QG interne. Il reste possible pour des essais privés.
- Critère : **coût mensuel total le plus bas, backend compris**. **Décision du 28/11/2026 : un seul VPS UE** (Hetzner CX23 à Nuremberg depuis le 08/12/2026, 7,19 € TTC/mois) héberge site-template, QG et backend (le backend doit tourner 24h/24) :
  - services systemd durcis, **un compte système par service** ; mise à jour par `deploy/deploy.sh` (procédure de déploiement non publiée) ;
  - accès public uniquement par un **tunnel Cloudflare nommé** (`qg.<domaine>` → QG, le reste → site-template) ; aucun port web ouvert, **l'API n'a aucune adresse publique** ;
  - un seul backend actif à la fois (jamais le Mac et le serveur ensemble : notifications et missions en double) ;
  - domaines clients : *Cloudflare for SaaS* (SSL gratuit) devant le même tunnel.
- **Images** :
  - le backend convertit chaque photo en WebP (Pillow : `hero.webp`, `card.webp`, `thumb.webp`) à l'upload dans le bucket public Supabase `site-media` ;
  - l'optimisation d'images Next.js reste désactivée (`<img>` natif ou `images: { unoptimized: true }`) : jamais de service d'optimisation facturé.
- **Supabase** en région UE (`eu-west-3`, `eu-central-1` ou `eu-west-1` ; projet actuel en `eu-west-1`, Irlande, vérifié le 30/11/2026), offre gratuite tant que possible.

## 4. DOMAINE, MARQUE & E-MAIL
- **Rien en dur** : domaines et marque viennent des variables `MARKETING_DOMAIN`, `PREVIEW_BASE_DOMAIN` et `BRAND_NAME`.
  - Concerne : `proxy.ts`, mentions légales, badge, signature des SMS, e-mails.
  - Les démos sont servies sur `https://<slug>.<PREVIEW_BASE_DOMAIN>`.
- **Marque et domaine retenus (08/12/2026) : Vitrino, `vitrino.test`** (nom fictif dans ce dépôt public ; DNS chez Cloudflare) ; démos sur `<slug>.vitrino.test` (`PREVIEW_BASE_DOMAIN=vitrino.test`, un seul niveau de sous-domaine : seul couvert par le certificat gratuit de Cloudflare ; sous-domaines techniques réservés dans `RESERVED_SLUGS`). Achat de domaine par le fondateur uniquement.
  - « Vitro » est abandonné : une marque UE *VITRO* antérieure existe en classes 35/42. Le projet et le dépôt gardent le nom technique « Vitro ».
- E-mail : envois transactionnels depuis `mail.<domaine>` (Resend ou Brevo gratuit, SPF + DKIM + DMARC) ; `contact@<domaine>` via Cloudflare Email Routing.
- DNS des clients : uniquement `A`/`CNAME`, **jamais les `MX`**.

## 5. BASE DE DONNÉES (Supabase / PostgreSQL)
- Le schéma complet est dans `database/schema.sql`.
  - Tout changement passe par une migration idempotente `database/migrations/NNN_*.sql`.
  - Le fondateur l'applique dans le SQL Editor, puis elle est ajoutée à `schema.sql`.
- Tables principales :
  - cœur : `businesses`, `agent_tasks`, `agent_jobs`, `agent_messages`, `messages` ;
  - agents : `agents` (+ versions des consignes et groupes) ;
  - sites : `site_config_versions`, `site_visits`, `site_clicks` (clics d'intention agrégés), `quote_requests` (demandes de devis, 12 mois) ;
  - CRM : `crm_events`, `follow_ups`, `client_facts`, `status_history`, `do_not_contact`.
- `businesses.status` : `SCRAPED | GENERATED | READY_TO_SEND | TRIAL | ACTIVE | PAST_DUE | CHURNED | DISCARDED` ; formule `businesses.plan` : `ESSENTIEL | PREMIUM` (NULL = Essentiel).
- `agent_tasks.status` : `PENDING_APPROVAL | APPROVED | EXECUTED | REJECTED`. Une mission d'agent crée des tâches à approuver, jamais d'action directe.
- **Sécurité** :
  - RLS activée partout, **aucune policy**, `REVOKE ALL` à `anon`/`authenticated` ;
  - seul accès public : les RPC `SECURITY DEFINER` avec `SET search_path = ''` (`get_public_site`, `record_visit`, `record_click`, `submit_quote_request`, `submit_contact_request`, `record_opt_out`) ;
  - jamais de policy ni de GRANT sans validation humaine ;
  - la clé secrète `sb_secret_` reste côté backend et serveur du QG uniquement ; seule exception : secret GitHub `SUPABASE_SECRET_KEY` de la purge RGPD quotidienne (`.github/workflows/purge.yml`, décision du 27/11/2026), à faire tourner avec les autres clés ;
  - `.env` et `.env.local` ne sont jamais commités.
- **Sauvegarde** : `pg_dump` nocturne chiffré via GitHub Action (restauration testée).
- Lectures en masse : PostgREST plafonne à 1000 lignes. Toujours paginer avec `.range()` et un ordre explicite.

## 6. CONTRAT DE DONNÉES `site_config`
- Toute écriture passe par `SiteConfig.model_validate` (Pydantic v2, `strict=True`, `extra="forbid"`). JSON en camelCase, Python en snake_case. **Jamais de JSON non validé en base.**
- **En vigueur** : `backend/schemas/site_config.py` = contenu v1 (theme 2 couleurs, hero, socialProof, servicesOrMenu, gallery, practicalInfo, legal) + champs v2 **optionnels** livrés : `archetype`, `accent_color`, `sections` (flash_banner, header, hero, catalog, quote_request, gallery, testimonials, faq, practical_info), `flash_banner` (fin ≤ 60 jours, masqué après minuit Paris), `faq` (réponses construites par le code à partir des faits ; Concierge : aucun chiffre absent du message client ou du site), `quote_request` (formulaire de devis après le catalogue : envoie seulement en essai ou client Premium, aperçu désactivé sur une démo, masqué en Essentiel ; activé/coupé par le fondateur seul, jamais par le Concierge ; prestations ≤ 8), `focal_points` (point focal par photo du site, entiers 0–100, ≤ 45, réglé au QG via le backend ; points d'une photo disparue retirés). `composition` (page conçue à la place de la pile de sections, exige `archetype`) : `salon-nuancier`, `salon-quartier`, `boulangerie-ardoise` ou `boulangerie-mie` (décisions du 10/12/2026), plus `highlights` (2–3 extraits d'avis vérifiés par le code, ≤ 40 caractères et 5 mots, sans prénom). Un site sans `archetype` garde le rendu v1. Le zod `site-template/src/lib/site-config.ts` est son miroir exact, sauf `focalPoints`, tolérant côté site (entrée invalide ignorée, jamais d'erreur de page).
- **v2 cible**, contre l'effet « clone IA » :
  - `archetype` : 5 archétypes complets (`artisanal-warm`, `editorial-chic`, `clinical-calm`, `bold-craft`, `modern-bistro`), chacun avec typographies appairées, espacements et rayons cohérents, plus une `accent_color` optionnelle.
  - `sections` : liste **ordonnée** de modules, chacun avec ses variantes :
    - `header` : `minimal-sticky`, `centered-editorial`, `top-bar-status` ;
    - `hero` : `split-image`, `full-bleed-overlay`, `compact-typographic` ;
    - `flash_banner` : actu, urgence ou congés ;
    - `catalog` : `price-list`, `photo-cards`, `service-pillars` ;
    - `gallery` : `carousel-swipe`, `masonry-grid`, `before-after` ;
    - `testimonials` : `carousel`, `cards-grid`, `single-highlight` ;
    - `quote_request` et `faq`.
  - `pages: list[SubPage]` : vide par défaut sur les démos, servi via `app/[site]/[[...path]]/page.tsx` sous le même tag de cache.
  - `redirects: dict[str, str]` : redirections **301** dans `proxy.ts`, pour préserver le SEO de l'ancien site.
- **Configurabilité par client (`module_config`)** :
  - chaque fonctionnalité activable (bandeau, page `/avis`, devis, réservation externe, filet anti-appels manqués…) a un schéma typé côté backend : `enabled: bool`, paramètres propres, garde-fous et expiration, repli gracieux (`fallback`) si un champ optionnel est vide ;
  - elle se règle **fiche par fiche depuis le QG**, sans toucher au code ni au JSON brut.

## 7. AGENTS IA
- Chaque agent lit sa fiche dans la table `agents` à chaque exécution : consignes, modèle, activé ou non. Les consignes du fondateur sont versionnées et ajoutées **après** les règles non négociables du prompt de base.
- Modèle : `settings.gemini_model` (Gemini 3.8 Flash ; 2.5 Flash est fermé aux nouveaux comptes), jamais en dur. Garder les schémas de Structured Outputs simples : un schéma trop contraint est rejeté.
- Appels externes : timeouts explicites, retries avec backoff sur 429/5xx, erreurs typées et loguées.
- **Hunter**
  - Sources : leads Apify (Google Maps), score mobile PageSpeed Insights, SIRET via l'API publique Recherche d'Entreprises.
  - **Filtre « SMS-Ready »** : les mobiles (`+336`/`+337`) sont éligibles au SMS ; les fixes vont dans une file d'appel direct (`legal.director`).
  - **Score de vendabilité (0–100)** : Copywriter lancé seulement si le score est ≥ 70. Barème : site lent (PageSpeed mobile < 35) ou absent 30, mobile 25, plus de 20 avis 15, note ≥ 4,2 10, au moins 3 photos sur la fiche Google 20. Sous 70 : génération seulement après confirmation dans le QG.
  - **Double verrou SIRET** : le code postal doit concorder, ainsi que la rue ou le code NAF. Sinon « SIRET à vérifier » (confiance < 90 %).
  - Extraire `external_booking_url` (Planity, Doctolib, Treatwell, Zenchef, TheFork) pour pré-remplir le bouton d'action.
- **Copywriter**
  - Gemini remplit un schéma plat `CopywriterDraft`, converti puis validé par `SiteConfig.model_validate`.
  - `raw_data` est encapsulé dans `<raw_business_data>` (anti-injection de prompt). Clichés marketing IA bannis du prompt système.
  - **Anti-hallucination déterministe en Python** :
    - chaque prix et chaque avis cité doit exister mot pour mot dans `raw_data` avant toute écriture ;
    - textes ancrés dans les avis (30 lus, décision du 09/12/2026) : points forts gardés seulement si l'extrait existe mot pour mot et revient dans 2 avis ; titre refusé s'il est générique (aucun mot propre au commerce tiré des données) ou quasi identique à celui d'une autre démo du même métier ; **aucun prénom ni nom de personne tiré des avis** dans les textes générés (règle du prompt, contrôle du code en appoint seulement) ; aucune phrase d'avis recopiée (6 mots consécutifs ou plus) dans les textes du site ; journaux et `agent_tasks` ne gardent que des codes (jamais un extrait ni un prénom) ; une seconde tentative, sinon version « titre à revoir » au QG ;
    - un produit de l'ancien site n'est repris que si le code le retrouve tel quel dans la page.
  - Sections adaptées aux données réelles :
    - pas de `gallery` sous 3 photos ;
    - `testimonials` en 2ᵉ position au-delà de 80 avis ;
    - `service-pillars` + `quote_request` pour les artisans sans tarifs fixes.
    - variété (décision du 09/12/2026) : deux styles par métier tirés une fois par commerce (coiffure/beauté : `editorial-chic` ou `modern-bistro`, barbier toujours `modern-bistro` ; boulangerie/épicerie : `artisanal-warm` ou `editorial-chic` ; restaurant : `modern-bistro` ou `artisanal-warm` ; santé et bâtiment : style unique) ; `accent_color` = couleur vive dominante des vraies photos (couverture d'abord) ; une vraie photo toujours en couverture (la couverture typographique pour les photos notées 3/5, essayée le 09/12/2026, laissait des sites sans photo) ; galerie juste après la couverture pour certains commerces à 6 photos ou plus. Modèle de page coiffure (décision du 10/12/2026) : `salon-nuancier` ou `salon-quartier` tiré une fois par commerce ; institut/beauté : `salon-quartier` seul ; barbier : aucun (style sombre) ; boulangerie/pâtisserie : `boulangerie-ardoise` ou `boulangerie-mie` tiré une fois par commerce (épicerie, fromagerie, fleuriste : sections) ; réglable au QG.
  - **Photos**, toujours copiées dans `site-media` :
    - vraies photos d'abord : celles de l'ancien site si Gemini Vision les juge bonnes, puis celles publiées par le propriétaire de la fiche Google (12 lues avec leur auteur, nom de l'auteur jamais enregistré ; 10 photos au total) ; photos de clients (droits incertains) : 2 au plus, et seulement s'il manque des photos pour une couverture + 3 en galerie (décision du 09/12/2026) ;
    - une photo par prestation si le LLM en propose une et que le code l'accepte (photo déjà validée, une seule fois, au moins 3 prestations illustrées, sinon elle reste en galerie) ;
    - jamais d'image d'illustration quand une vraie photo existe ;
    - rejet de toute photo avec filigrane (Getty, Shutterstock, Adobe Stock) ou signature de photographe.
    - si l'analyse des photos échoue, la 1ʳᵉ photo Google est copiée sans note ; sinon image de secours connue. Garde-fou à chaque écriture de `site_config` (Copywriter, Concierge) : aucune image hors `site-media` sauf ces images de secours.
- **Concierge**
  - Message client → modification identifiée → `site_config` validée → revalidation.
  - Lit la mémoire client (`client_facts` ACTIVE) et refuse toute demande contraire à un fait `INTERDIT`.
  - En vigueur : toute modification est une tâche `EDIT_SITE` à approuver dans le QG, rien n'est publié avant validation (versions gardées, restauration possible). **(cible)** Bras droit WhatsApp : changements simples appliqués directement, le reste validé par le fondateur ; mise en page (`SET_ARCHETYPE`) réservée au fondateur.
- **Résilience** : coupe-circuit `agent_jobs` : durée maximale par mission (5 min, davantage pour une chasse), agent mis en pause après 3 échecs consécutifs (hors interruptions serveur et erreurs de saisie), réactivation manuelle seulement ; jobs interrompus marqués en échec au redémarrage.

## 8. PROSPECTION & RGPD
- **Premier contact par SMS uniquement**, envoyé **manuellement** par le fondateur depuis son téléphone (lien `sms:` pré-rempli), en semaine de 9h à 19h, heure de Paris.
- WhatsApp seulement après une réponse du commerçant (règles Meta : opt-in préalable).
- Prospection B2B : pas de consentement préalable si le message concerne l'activité du destinataire. Sont en revanche obligatoires : l'identification de l'expéditeur, la source du numéro, et un moyen simple de s'opposer.
- **Le code impose la fin du message** : signature `BRAND_NAME`, source du numéro, « Répondez STOP pour ne plus recevoir de message » (sans « ê » : le SMS reste en GSM-7).
  - Le LLM ne rédige que le corps, sans lien, prix, signature ni « STOP ».
  - Premier SMS : aucun prix et aucun autre lien que celui de la démo (ajouté par le code) ; tournures variées (angle tiré par métier, stable par commerce) pour éviter le filtrage anti-spam des opérateurs.
- **`do_not_contact`** (survit à la purge RGPD) :
  - `OPT_OUT` : STOP ou toute opposition, détection large, y compris dans le journal CRM. Il bloque **définitivement le SIREN entier**.
  - `CONTACTED` : bloque **uniquement l'établissement** (SIRET / `google_place_id` / téléphone), pendant 3 ans. Garde-fou : une seule boutique d'une même entreprise par lot, et pas d'autre boutique du même SIREN dans les 30 jours. Les anciennes lignes `CONTACTED` sans SIRET bloquent encore le SIREN jusqu'à expiration.
  - Liste illisible → la prospection s'arrête (échec fermé). Stocker le minimum de données.
  - **Stockage haché** (migration 020) : on écrit la valeur normalisée en clair, un déclencheur la remplace par son empreinte HMAC-SHA256 (clé dans `dnc_secret`, jamais dans le code ni les `.env`). On compare via la RPC `dnc_digests` ; une clé non préparée compte comme bloquée. `OPT_OUT` conservés tant que nécessaire, jamais purgés.
- **Purge** (`scripts/purge_prospects.py`, simulation par défaut), lancée **chaque jour** par `.github/workflows/purge.yml` (journaux en nombres seulement) :
  - prospects inactifs depuis plus de 12 mois, essais jamais payés compris (inscrits `CONTACTED`) (arrêt sans suppression au-delà de 50 prospects ou 25 % de la base) ;
  - **données du site 30 jours après la fin de l'essai** (veille à J+8, donc J+38) **ou du contrat** (`CHURNED`) : contenu, versions, photos, domaine, devis et statistiques supprimés ; la fiche, le CRM et les messages restent ; un essai passe en `DISCARDED`. Jamais `ACTIVE` ni `PAST_DUE` ; arrêt sans suppression au-delà de 10 sites. Export JSON depuis la fiche du QG avant l'échéance ;
  - les fiches des clients (identifiant Stripe, ou passés par `ACTIVE`, `PAST_DUE` ou `CHURNED`) ne sont jamais supprimées par la purge des prospects ;
  - **anciens clients** (`scripts/purge_clients.py`, décision du 09/12/2026), comptés depuis le passage en `CHURNED` : à 3 ans, archive de preuve (relances, faits, tâches, rapports, liens et champs de contact supprimés ; fiche, statuts, journal CRM et messages gardés) ; à 5 ans, fiche supprimée. Factures dans Stripe (10 ans), jamais touchées. Arrêt sans rien faire au-delà de 10 anciens clients ;
  - demandes de droits et violations closes : supprimées à 5 ans ; une demande de droits survit à la suppression du commerce (migration 032, nom du commerce gardé dans la note).
- **Analytics** :
  - aucune donnée personnelle (ni IP, ni cookie, ni identifiant visiteur) ;
  - filtrer les bots, le headless et les *link unfurlers* (iOS, WhatsApp…) avant `record_visit` ;
  - les aperçus du fondateur (`?apercu=1`) ne comptent pas.
- **Documents juridiques** :
  - liste : mentions légales LCEN, politique de confidentialité, clause sous-traitant RGPD art. 28, CGV B2B avec case de demande expresse d'exécution anticipée (L221-25 ; applicabilité de L221-3 aux pros ≤ 5 salariés à valider) ;
  - préparés avec `vitro-researcher` sur les **seules sources officielles** (`legifrance.gouv.fr`, `cnil.fr`, `entreprendre.service-public.fr`) ;
  - **pas de juriste (décision du fondateur du 30/11/2026, faute de budget ; risque assumé)** : avant les premiers vrais envois et les premiers clients payants, chaque texte passe une **double relecture** : skills juridiques (privacy-legal, Legal ; une skill tierce n'est installée qu'après lecture complète de son contenu par la conversation principale et accord du fondateur) puis vérification croisée par la conversation principale, article par article, contre les sources officielles ; tout point incertain est signalé au fondateur, jamais tranché en silence ; relecture par un avocat dès que le budget le permet.
- Chaque site client affiche des mentions légales générées depuis `site_config.legal` (SIRET).

## 9. OFFRES & STATUTS
- Sans engagement, résiliable chaque mois, sans frais de mise en service, essai gratuit 7 jours.
- **Essentiel — 49 €/mois** :
  - site complet, hébergement, mentions légales, branchement du domaine ;
  - 1 modification par mois, traitée sous 72 h (SMS ou e-mail) ;
  - **badge discret « Propulsé par <BRAND_NAME> »**.
- **Premium — 89 €/mois** (vendu dès la Phase 1 ; fonctions non livrées traitées **manuellement** par le fondateur, jamais promises comme automatiques) :
  - pas de badge ;
  - Bras droit WhatsApp : modifications à la demande (texte, puis vocal) ; changements simples appliqués directement, le reste validé par le fondateur ;
  - filet anti-appels manqués, bandeau live, devis, page `/avis`, multi-pages.
- Le badge dépend de la **formule**, pas seulement du statut : visible en démo, en essai et en Essentiel ; masqué seulement pour un client (`ACTIVE`/`PAST_DUE`) en Premium.
- **`PAST_DUE`** : paiement échoué. Le site reste en ligne pendant les relances automatiques de Stripe (Smart Retries, durée réglée dans Stripe, cible 10 jours), puis passe en `CHURNED` (cible J+11).

## 10. DASHBOARD QG
- Accès réservé au fondateur : Supabase Auth, compte admin unique sur liste blanche. Chaque Server Action commence par `requireAdmin()` et valide ses entrées avec zod.
- 4 vues de base : pipeline Kanban (avec aperçu de la démo), file d'approbation en 1 clic (`agent_tasks`), finances (MRR, coûts API, Stripe), historique des messages par commerce ; plus « Aujourd'hui » et la fiche CRM.
- Présentation « jeu » :
  - **tous les chiffres viennent des vraies données** (`dashboard/src/lib/game.ts`) ;
  - la journée est celle de Paris ;
  - animations coupées si `prefers-reduced-motion` ;
  - les sites des commerçants restent sobres.
- Équipe d'agents : on parle à tous, à un groupe ou à un seul agent, pour donner une consigne durable, lancer une mission (tâches à approuver) ou poser une question.

## 11. QUALITÉ & MÉTHODE DE TRAVAIL
- Typage strict : TypeScript `strict` sans `any`, Python avec type hints et Pydantic v2 strict. Gestion propre des erreurs API et des rate limits.
- Template client : **mobile-first absolu**, bouton Appeler/Réserver sticky en bas sur mobile, chargement instantané (Server Components, pas de JS client inutile).
- Mode d'interaction :
  - ne jamais tout générer d'un coup : plan → validation du fondateur → étape par étape ;
  - confirmation avant toute dépendance lourde ;
  - ne pas modifier un test existant pour le faire passer.
- Organisation : la conversation principale (Opus) orchestre (architecture, sécurité, décisions, vérification finale). Sous-agents de `.claude/agents/` :
  - `vitro-backend` et `vitro-frontend` (Sonnet) : implémentation ;
  - `vitro-reviewer` (Sonnet, lecture seule) : relecture avant commit ;
  - `vitro-researcher` (Sonnet) : recherche sourcée ;
  - `vitro-qa` (Haiku) : tests et builds ;
  - Antigravity (Gemini) quand son quota le permet.
- Toute livraison d'un sous-agent est revérifiée : tests relancés, diff relu.
