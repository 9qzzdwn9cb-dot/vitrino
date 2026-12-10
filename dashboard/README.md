# dashboard — the founder's control room ("QG")

Private Next.js 16 app used by the single admin to run the business: lead pipeline, one-click approval of
the AI agents' proposed actions, client records (CRM), messages, finances and daily tasks.

- Access: Supabase Auth, one whitelisted admin account. Every Server Action starts with `requireAdmin()` and
  validates its input with zod.
- Talks to the FastAPI backend (`../backend`) with a shared secret; reads Supabase with the server-side key only.
- Numbers shown in the "game" views come from real data only (`src/lib/game.ts`).

```bash
npm install
npm run dev        # http://localhost:3001 — needs dashboard/.env.local (see ../.env.example, "QG" section)
npm test           # unit tests (node:test) for src/**/*.test.ts
npx tsc --noEmit && npm run lint
```
