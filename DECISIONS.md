# Key decisions

The nine decisions that shaped this project, written as short decision records: the context, the options that
were considered, what was chosen, and what it costs. Dates are when the decision was taken (Paris time).
The full set of rules that follows from them is in [`CLAUDE.md`](CLAUDE.md).

---

## 1. One application serves every site

**Context.** Each client gets a website. The usual agency approach is one project and one deployment per client.

**Options.** One deployment per client · a static-site generator rebuilding each site · **one multi-tenant app**.

**Decision.** A single Next.js app (`site-template/`) serves every demo, every client domain and the agency home
page. `src/proxy.ts` maps the host name to a site; the site's content is one JSON document (`site_config`),
read through a public database function, cached per site and revalidated after every edit.

**Cost.** A bug reaches every site at once, and nothing can be customised outside the data contract. That is why
every `site_config` is validated by a strict schema before it is written (Pydantic v2 in the backend, a mirrored
zod schema in the app), and why per-client options are typed modules rather than free-form code.

## 2. One European server instead of a serverless platform

**Date.** 28/11/2026.

**Context.** Three apps to host (client sites, the founder's dashboard, the Python backend) on a very small starting
budget. The backend runs background missions, notifications and scheduled jobs, so it must be up 24/7.

**Options.** Vercel (free "Hobby" tier) · Cloudflare Workers (tried, then dropped) · a container platform ·
**a single EU virtual server**.

**Decision.** One VPS at €7.19/month hosts all three, as hardened systemd services with one system account each.
Public access goes only through a named Cloudflare tunnel: no web port is open and the API has no public address.
Client domains are attached through Cloudflare for SaaS (free TLS). Images are converted to WebP at upload so no
paid image-optimisation service is needed.

**Why not Vercel.** Its free tier's terms exclude commercial use, which covers client sites and even an internal
dashboard. Workers was tried and dropped: the Python backend needs an always-on machine
anyway.

**Cost.** Server maintenance, updates and backups are the founder's job; there is no autoscaling. A deployment
script and a written procedure (`deploy/deploy.sh`) keep it repeatable.

## 3. Agents propose, a human approves

**Context.** Four AI agents find businesses, write sites, draft messages and edit sites on request. A wrong
action can mean a false claim on a shop's site or an unwanted message to a real person.

**Options.** Fully autonomous agents · **agents that create tasks for approval** · no agents.

**Decision.** An agent's mission creates tasks (`agent_tasks`, status `PENDING_APPROVAL`) that the founder approves
in one click. Today this includes every site edit proposed by the Concierge agent: nothing is published before
approval, and every published version is kept and can be restored. Applying simple edits directly (for a premium
"WhatsApp assistant" offer) is planned, never for layout changes, which stay with the founder. Each agent reads its instructions
from the database at every run, so they can be changed without a deployment.

**Cost.** Throughput is limited by the founder's attention. An explicit circuit breaker adds safety: time limit
per mission (5 minutes, longer for a search), budget reservation before any paid call, and automatic pause after
3 consecutive failures, resumed only by hand.

## 4. Fact-checking in code, not in the prompt

**Date.** Strengthened on 09/12/2026.

**Context.** Generated sites must not invent anything: a made-up price, a fake review or a customer's name taken
from a review would be both misleading and a legal risk. Prompt instructions reduce this but cannot guarantee it.

**Options.** Trust the model with careful prompting · ask a second model to check · **deterministic checks in
Python**.

**Decision.** The model fills a simple, flat schema; then plain code checks it before anything is saved:
- every price and every quoted review must exist word for word in the scraped data;
- a product from the old website is kept only if the code finds it on that page;
- no site text may reuse 6 or more consecutive words of a review;
- first names from reviews are kept out of generated text;
- a headline is refused if it is generic or nearly identical to another demo of the same trade;
- scraped data is passed inside a dedicated tag, as data only; generated text with links or domains is rejected.

Logs and task records keep only codes and counts, never an extract or a name.

**Cost.** Some demos are refused or flagged "headline to review" and need a second attempt or a human edit.

## 5. First contact by hand, opt-out enforced by the code

**Context.** French law allows B2B prospecting without prior consent when the message concerns the recipient's
business, but it requires identifying the sender, saying where the number came from, and offering a simple way to
object. Messaging platforms also filter bulk texts.

**Options.** Automated text campaigns · email · **one text message at a time, sent by the founder**.

**Decision.**
- The first contact is a text message sent manually from the founder's phone (a pre-filled `sms:` link), on
  weekdays between 9:00 and 19:00 Paris time. WhatsApp only after the business replies.
- The model writes only the body. The code adds the demo link and a fixed ending: sender and brand, the source of
  the number, and "Répondez STOP pour ne plus recevoir de message", kept in the basic SMS character set.
- A do-not-contact list blocks a whole company for good after any objection (the shop's phone number and listing
  when its company number is not verified), and a single shop for 3 years after a first contact. Values are stored as HMAC-SHA256 hashes (key kept in the database, never in code or config files).
  If the list cannot be read, prospecting stops: the system fails closed.

**Cost.** It does not scale, on purpose. Volume is limited to what one person can send and follow up.

## 6. The database is closed by default

**Context.** Client sites are public and anonymous; they must read site content and record visits, quote
requests and contact messages, without exposing anything else.

**Options.** Row-level security policies per table · a separate public API · **no policies at all, plus a few
validated functions**.

**Decision.** Row-level security is enabled on every table with no policy, and all rights are revoked from the
anonymous and authenticated roles. The public can only call six `SECURITY DEFINER` functions with a fixed
`search_path` (`get_public_site`, `record_visit`, `record_click`, `submit_quote_request`, `submit_contact_request`,
`record_opt_out`), each validating its input. The two forms are capped per day against spam (quote requests per
shop, contact messages overall). The secret key stays on the server. No policy or
grant is added without the founder's explicit approval.

**Cost.** Every new public feature needs its own function and migration; nothing can be read "just for a test".

## 7. Minimal personal data, purged automatically

**Date.** Daily purge decided on 27/11/2026.

**Context.** The system stores data about businesses and, indirectly, about people (owners' phone numbers,
visitors). GDPR requires a purpose, a retention period and actual deletion.

**Decision.**
- Visitor analytics use no cookie, no IP address and no visitor ID; bots, headless browsers and link previews are
  filtered; the founder's own previews are not counted.
- Retention is written in code: inactive prospects after 12 months, a site's content 30 days after a trial or
  contract ends, former clients archived at 3 years and deleted at 5. Each purge phase has a ceiling (for example 10 sites, or
  50 prospects and at most 25% of them): above it, nothing is deleted. The do-not-contact list survives every purge.
- The purge runs every day as a GitHub Action, with logs limited to counts.

**Cost, accepted.** To run that job, the database's secret key is stored as a GitHub secret: the one exception to
"the secret key never leaves the server". It is exposed only to the workflow steps that need it, and is to be
rotated with the other keys.

## 8. No lawyer yet, a documented review instead

**Date.** 30/11/2026.

**Context.** The business needs legal notices, a privacy policy, terms of sale with a cooling-off waiver, and a
data-processing clause. The budget does not cover a lawyer.

**Decision.** Texts are drafted from official sources only (Légifrance, CNIL, service-public.fr), then reviewed twice
before the first real message and the first payment: a review with legal-review tools, then an article-by-article
cross-check against the sources. Any uncertain point is flagged to the founder, never settled silently.

**Cost, accepted.** A real legal risk until a lawyer reviews the texts, which is planned as soon as the budget
allows. It is listed in the README's limitations.

## 9. Renaming the brand from Vitro to Vitrino

**Date.** 08/12/2026.

**Context.** The project started as "Vitro". A trademark search before buying the domain found an existing EU
trademark VITRO in classes 35 and 42, the classes that cover the services this business sells.

**Options.** Keep "Vitro" and accept the risk · a variant of it · **a new, unregistered name**.

**Decision.** The brand gets a new name, checked against the French trademark office (INPI) before the domain was
bought. (In this public copy it appears under the fictitious name **Vitrino**.) The code was ready for this: brand and domains were already environment variables
(`BRAND_NAME`, `MARKETING_DOMAIN`, `PREVIEW_BASE_DOMAIN`), so the switch required no code change. The repository
keeps "Vitro" as its technical name.

**Cost.** Some earlier documents carry the old name; until the trademark is filed, the new name is not protected
either.
