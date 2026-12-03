# North Point Dialer

Lapse-save auto-dialer and light CRM (CTM calls, TLD lookups).

- Live app today: `index.html` (GitHub Pages) + Google Sheets back end (`legacy/LapseDialer.gs`).
- Rebuild: `apps/`, `packages/`. Plan: [docs/PLAN.md](docs/PLAN.md). Context for Claude Code: [CLAUDE.md](CLAUDE.md).

**This repo is public.** No keys, no passwords, no client files.

## Run it on your computer

Needs Node 22.12+ and Docker Desktop running. One time: `npm install -g pnpm@10`.

```sh
pnpm install
pnpm db:up          # Postgres in Docker
pnpm db:migrate     # create tables and default outcomes
pnpm create-admin   # asks for your email and name, prints a set-password link
pnpm dev            # http://localhost:5173
```

The set-password link only works while `pnpm dev` is running. To try the CTM phone locally, put the three
`CTM_*` values in an untracked `.env` file at the repo root (see `.env.example`).

## Checks

```sh
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm e2e
```

`test` and `e2e` need `pnpm db:up`. The first `e2e` run also needs `pnpm exec playwright install chromium`.

## Put it on Render (first time)

1. Merge to `main`, and wait for the CI check on GitHub to pass.
2. In Render: New → Blueprint → pick this repo. It reads `render.yaml` and creates the web service and database (paid plans; see the cost table in the plan).
3. Open the web service's **Shell** tab and run `node apps/server/dist/create-admin.js`. Open the link it prints.
4. Invite everyone else from the **Users** page. There is no email service: you copy each one-time link and send it yourself.

After that, every push to `main` deploys once CI passes, and database changes apply automatically.

With a custom domain, set `APP_URL` on the web service to that address.

**CTM keys:** on the web service's Environment tab, fill in `CTM_ACCOUNT_ID`, `CTM_ACCESS_KEY` and
`CTM_SECRET_KEY` (Render asks for them when the blueprint is first applied). Until they are set, phones
stay signed out and talk time comes only from the page's own timer. Saving them restarts the service.

**TLD and import keys:** add `TLD_API_ID` and `TLD_API_KEY` on the same tab to show each client's TLD file.
`ANTHROPIC_API_KEY` is optional: it lets Haiku match columns when a carrier file has unusual headings. Without
it, anyone importing picks those columns by hand.

**Automatic outcomes:** add `DEEPGRAM_API_KEY` on the same tab (the CTM keys and `ANTHROPIC_API_KEY` are needed too, and
CTM must record calls). Calls under 2 minutes then get their outcome from the recording and agents aren't asked.

**Voicemail detection:** also turned on by `DEEPGRAM_API_KEY`. Each agent is asked to share the tab with its sound when they start
dialing. The dialer then hangs up on voicemail greetings and calls again, except on the last try.

**Each agent's CTM user ID** (for transfers later) goes in the Users page.

## Changing the database

Edit `apps/server/src/db/schema.ts`, run `pnpm db:generate`, and commit the new migration.
