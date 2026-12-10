# site-template — every client site, one deployment

A single multi-tenant Next.js 16 app serves all merchant sites, demos and the agency's home page.

- `src/proxy.ts` rewrites `<host>/<path>` to `/<host>/<path>`; `src/app/[site]/` resolves the host (demo
  subdomain or the merchant's own domain) and reads the validated `site_config` through a public read-only
  database function, cached per site and revalidated on every edit.
- The root domain serves the agency home page and two fictitious example sites (`/exemples/coiffure`,
  `/exemples/boulangerie`) rendered by the same engine.
- No visitor cookies and no personal data in analytics (only the merchant `/gerer` area sets one HttpOnly session
  cookie); no paid image optimisation (images are pre-converted to WebP).

```bash
npm install
npm run dev        # needs site-template/.env.local (see ../.env.example, "site-template" section)
npm test           # unit tests (node:test) for src/**/*.test.ts
npx tsc --noEmit && npm run lint
```
