# Vitrino

[![Tests](https://github.com/9qzzdwn9cb-dot/vitrino/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/9qzzdwn9cb-dot/vitrino/actions/workflows/tests.yml)

**Websites for neighbourhood shops, ready before the first conversation.**

Vitrino finds local businesses (bakeries, hair salons, craftsmen, restaurants) whose website is missing, slow or
unreadable on a phone, generates a first version of their site from public data, and offers it to them: look at it,
try it free for 7 days, keep it for a monthly fee or let it go.

> Status: built and deployed, **no paying client yet**. See [Honest limitations](#honest-limitations).
>
> This is a public copy of a private repository. The brand, domains and personal details are fictitious
> ("Vitrino", `vitrino.test`), and working documents (detailed roadmap, server procedure, legal drafts) are not
> included.

![Home page](docs/images/home.webp)

## The problem

A customer looking for a bakery or a hairdresser does it on their phone, from the Google listing. Many small shops
have no website, or one built years ago: slow, hard to read on mobile, outdated opening hours, no obvious way to
call. Calls get missed and customers go elsewhere. The owners rarely have the time to fill in a questionnaire, pick
a template and write texts.

## The solution

1. **Detect.** An agent searches Google Maps for a trade in a city, measures the mobile speed of the existing site
   (PageSpeed Insights), matches the business with the official French company registry, and scores how useful a
   new site would be.
2. **Generate.** A second agent writes the site from the shop's real data (listing, opening hours, photos, reviews,
   old website). The founder reviews it.
3. **Offer.** The owner receives a link to their site, already online at a temporary address. First contact is a
   text message sent **by hand** by the founder, never automatically.
4. **Trial, then subscription.** 7 days free, then €49/month (Essentiel) or €89/month (Premium), no commitment.
   The owner keeps their own domain name.
5. **Maintain.** Change requests ("closed for holidays next week") are turned into validated site edits by another
   agent, published after the founder's approval.

| Example site on a phone: the call button follows the visitor | Example bakery site on desktop |
| --- | --- |
| ![Example salon on mobile](docs/images/example-salon-mobile.webp) | ![Example bakery](docs/images/example-bakery.webp) |

Both examples are **fictitious businesses** (fiction phone range, fake address and company number), rendered by the
same engine as real client sites. Photos: Unsplash licence (photo IDs noted in
`site-template/src/lib/examples/`).

## Architecture

```mermaid
flowchart LR
    subgraph VPS["One EU server (systemd services, no public port)"]
        API["backend<br/>FastAPI + AI agents"]
        SITE["site-template<br/>one Next.js app for every site"]
        QG["dashboard<br/>founder's control room"]
    end
    CF["Cloudflare tunnel<br/>+ custom domains"] --> SITE
    CF --> QG
    QG -- "shared secret" --> API
    API --> DB[("Supabase Postgres<br/>EU region, RLS")]
    SITE -- "read-only public functions" --> DB
    QG --> DB
    API --> EXT["Gemini · Apify (Google Maps)<br/>PageSpeed · company registry"]
```

| Folder | What it is |
| --- | --- |
| `backend/` | FastAPI API and the agents: **Hunter** (finds and qualifies businesses), **Copywriter** (generates the site), **Outreach** (drafts the first text message), **Concierge** (turns client requests into site edits). Python 3.11+, Pydantic v2 strict. |
| `site-template/` | A single multi-tenant Next.js 16 app. It serves every demo (`<slug>.vitrino.test`), every client domain and the agency home page. |
| `dashboard/` | The founder's private dashboard: pipeline, one-click approval of what the agents propose, CRM, messages, finances. |
| `database/` | `schema.sql` (source of truth) and numbered, idempotent migrations. |
| `deploy/` | systemd units and deployment scripts for the server. |

## Key choices, and why

- **One app for all sites, never one deployment per client.** The host name selects the site; its content is a
  validated JSON document, cached and revalidated on every edit. Adding a client costs nothing.
- **One €7/month server instead of a serverless platform.** Vercel's free tier forbids commercial use, and the
  backend must run 24/7 anyway. Everything sits behind a Cloudflare tunnel: no open web port, and the API has
  no public address.
- **Agents propose, a human approves.** An agent's mission creates tasks to approve, never a direct action; every
  published site version is kept and can be restored.
- **First contact by hand.** The founder sends each first text message from their own phone, on weekdays during office
  hours. The code fixes the message ending: sender, where the number was found, and how to opt out.
- **No personal data in visitor analytics.** Visits and clicks are counted without cookies, IP addresses or visitor IDs;
  bots and link previews are filtered out.
- **The database is closed by default.** Row-level security is on everywhere with no policy; the public can only
  call a handful of read or submit functions that validate their input.

## AI guardrails

The language model writes; **the code checks**, before anything is saved.

- **Strict data contract.** Every site is validated against a strict schema (`backend/schemas/site_config.py`,
  mirrored in zod on the front end). Unvalidated JSON is never written to the database.
- **No invented facts.** Every price and every quoted review must exist word for word in the scraped data. A product
  from the old website is kept only if the code finds it on the page.
- **No copied reviews, no customer names.** Site texts may not reuse 6 or more consecutive words of a review, and
  first names from reviews are kept out of generated text.
- **Prompt-injection boundary.** Scraped data is passed inside a dedicated tag and treated as data, never as
  instructions; generated text containing links or domains is rejected.
- **Real photos only.** Images come from the shop's own listing or old site, are checked for watermarks, and are
  copied to our own storage. No stock illustration when a real photo exists.
- **Cost and failure limits.** Each mission has a time limit and a budget reservation; an agent is paused after 3
  consecutive failures and only restarted by hand.
- **Do-not-contact list.** Opt-outs block the whole company for good. The list is stored as keyed hashes, and if it
  cannot be read, prospecting stops (fail closed).

## Running it locally

Requirements: Python 3.11+, Node 22, a Supabase project. Apply `database/schema.sql` in the Supabase SQL editor.
All variables are documented in one file, [`.env.example`](.env.example): the backend section goes to `.env` at the
repository root, the two front-end sections to `site-template/.env.local` and `dashboard/.env.local`.

```bash
# backend — API on port 8000
cd backend
python -m venv .venv && .venv/bin/pip install -r requirements.txt -r requirements-dev.txt
.venv/bin/uvicorn main:app --port 8000
.venv/bin/python -m pytest -q        # 1933 tests
```

```bash
# client sites — port 3000 (second terminal)
cd site-template
npm install && npm run dev
npm test                             # 164 tests
```

```bash
# founder's dashboard — port 3001 (third terminal)
cd dashboard
npm install && npm run dev
npm test                             # 283 tests
```

The same checks run on every push with GitHub Actions ([`tests.yml`](.github/workflows/tests.yml)): the backend
tests on Python 3.11, the minimum supported version, and types, lint and tests for both Next.js apps on Node 22. No
secret is needed: tests run against mocks and dummy keys.

Fictitious data to try the pipeline without scraping: `python -m scripts.seed_raw_business` then
`python -m agents.copywriter atelier-lea-coiffure` (from `backend/`).

## Honest limitations

- **No client yet.** The product is deployed, but no prospecting message has been sent and nobody pays for it. Every
  number in this repository is a test or a target, not a result.
- **Solo project.** One person decides, builds and would run it. There is no on-call, no second reviewer.
- **Legal texts not reviewed by a lawyer.** Terms, privacy policy and data-processing clause were written from
  official sources only and cross-checked, but no lawyer has read them yet. That is required before the first client.
- **Large files.** `backend/main.py` (≈2,400 lines) and `agents/concierge.py` (≈2,000) should be split by topic.
- **Some code is mirrored between the two Next.js apps** (opening hours, photo framing) instead of living in a shared
  package. Each copy says so at the top.

## How this was built

I defined the product, the rules and every decision: the offer and prices, what the agents may and may not do, the
legal constraints, the guardrails above, and what to cut. Most of the code was written by an AI coding assistant
(Claude), working under the written rules in [`CLAUDE.md`](CLAUDE.md), one numbered step at a time: plan, my
approval, implementation, automated tests, a separate review pass, then my approval before each commit.

The reasoning behind the main decisions is in [`DECISIONS.md`](DECISIONS.md).
