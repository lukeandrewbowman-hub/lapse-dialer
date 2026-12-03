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

The set-password link only works while `pnpm dev` is running.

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

## Changing the database

Edit `apps/server/src/db/schema.ts`, run `pnpm db:generate`, and commit the new migration.
