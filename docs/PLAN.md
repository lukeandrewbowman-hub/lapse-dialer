# North Point Dialer — Software Build Plan

Dec 2, 2026 · Luke Bowman · Living copy: https://claude.ai/artifact/VB15xAs3GsxphhtiHu7L5d

## Summary

We rebuild the North Point lapse-save dialer as one TypeScript web app: a React front end and a Node server on Render, backed by a Postgres database. It replaces the Google Sheets and Apps Script back end. CTM keeps carrying the calls, TLD stays read-only, and every feature built so far carries over.

Why move off Sheets:

- **Every back-end change needs a manual redeploy** of the Apps Script, by hand, in the sheet.
- **Sheets is not a database.** Row locks, concurrent agents and large lists are slow and fragile, and there are no real relations or indexes.
- **One shared key** gets anyone with the link in, and nothing is tied to a person.
- **No background work.** There's no live team view and no scheduled callbacks; talk time comes from polling with sleeps.

| Layer | Choice |
| --- | --- |
| Language | TypeScript everywhere (front end, server, scripts) |
| Front end | React 19 + Vite, TanStack Router + TanStack Query, Tailwind CSS + shadcn/ui, XState for the dialer and softphone |
| Server | Node.js 22 LTS + Fastify, Zod validation, WebSockets for live updates |
| Database | PostgreSQL 16 on Render, Drizzle ORM + migrations |
| Background jobs | pg-boss (job queue stored in Postgres, no Redis needed) |
| Logins | Email + password per agent, admin / manager / agent roles, httpOnly session cookies |
| Hosting | Render: one web service + one Postgres database, auto-deploy from GitHub `main` |
| Tests and CI | Vitest, Playwright with a mock CTM phone, GitHub Actions |
| Phones and data | CTM embedded phone + CTM REST API, TLD egress API (read-only), Anthropic API (Haiku) for import column matching |

## What exists today

The working version is a single 170 KB page (`index.html` at the repo root, served by GitHub Pages at https://lukeandrewbowman-hub.github.io/lapse-dialer/) talking to a ~1,400-line Apps Script (`legacy/LapseDialer.gs`) over JSONP. Everything below must carry over.

| Area | What it does today | Where it lives now |
| --- | --- | --- |
| Auto-dialer | Start, pause, resume, back, next, redial; dials the queue through CTM; up to 3 tries per client | Page + `dialer_next` / `prev` / `dialing` / `end` / `skip` / `release` |
| Client claiming | A client is reserved for the agent calling them for 20 minutes so two agents never dial the same person | `CLAIM_MINUTES` in the script |
| Attempt streaks | Dials more than 15 minutes apart start a new attempt count | `STREAK_MINUTES`, Dial Log index |
| Calling hours | Dials only between 8 am and 9 pm | `CALL_HOURS` |
| Outcomes | Payment fixed, Will pay, Callback scheduled, Not interested, Wrong number, Do not call, Left voicemail, No answer, Other. The dialer waits for an outcome; a 30-second auto-save timer | `OUTCOMES`, outcome sheet in the page |
| Answered rule | 20+ seconds of talk time counts as answered; talk time read from CTM's call log | `dialer_end` |
| Callbacks | Callback date and time; the client comes back to the top when due | Outcome extra field |
| Converted / Do not call | Payment fixed moves the client to a Converted tab; Do not call goes to a DNC tab | Sheet tabs |
| Missed-call text | Optional SMS after a missed call from a template with placeholders; blocked until CTM A2P registration is done | `sendText_`, Team settings |
| Campaigns | Campaign picker grouped by folder; rename, move, archive, delete | `dialer_campaigns`, `CAMPAIGN_META` |
| Carrier file import | CSV or Excel from carrier portals; rule-based column matching plus Haiku fallback; remembered mappings; drops rows with no phone and paid-up rows; sorts most urgent first | SheetJS in page, `dialer_import`, `dialer_aiMap` |
| Dial history | Lifetime dials, dials from this dialer, today, recent, CTM count | `dialer_history` |
| TLD lookup | Read-only match by phone: client contact, address, county, DOB, sold policies (premium, face amount, sold date), notes; quoted policies hidden; total benefit package | `dialer_tld` + page |
| Screen pop | Inbound answered calls and outbound calls placed outside the dialer open the caller's file; manual phone search | Page CTM event handlers |
| Softphone | Our own dial pad and call screen; mute, hold, transfer, add call, hang up, answer, status menu, caller-ID picker, click-to-transfer team list; CTM phone hidden in a drawer | Page + `dialer_ctmDir` |
| Home and dashboard | Home page with stats and campaign cards; team dashboard for today | `dialer_dashboard`, `dialer_stats` |
| Recent activity | Per-agent feed of dials, outcomes, calls and lookups | Page (browser storage only) |
| Product names | Agents rename product codes (for example AOBGFSL1) | Page (browser storage only) |
| Agent profile | Name, email, settings | Page (browser storage) + Team sheet |

Two softphone behaviors are built but **not yet confirmed on a live CTM account**: choosing the caller-ID number (`dialFrom`) and transfer to a teammate (`what: 'agent'`). Both need one real test call before the rebuild copies them.

## Architecture

The browser talks only to our server, and the server talks to the database and to every outside service. The one exception is call audio, which goes straight from CTM's phone in the browser to CTM, as it does today.

```
 Agent's browser                    Render (our server)                 Outside services
 ┌──────────────────────┐          ┌──────────────────────────┐        ┌──────────────────────┐
 │ React app            │  HTTPS   │ Web service              │ ─────► │ Anthropic (Haiku)    │
 │ dialer, softphone,   │ ◄──────► │ Node 22 + Fastify        │        │ import column match  │
 │ client file, import  │  + WS    │ REST /api, WebSocket /ws │ ─────► │ TLD CRM (read-only)  │
 │ XState + TanStack Q. │          │ pg-boss jobs, serves app │        └──────────────────────┘
 ├──────────────────────┤          │ all keys in env vars     │ ◄────► ┌──────────────────────┐
 │ CTM phone (hidden)   │          └────────────┬─────────────┘        │ CallTrackingMetrics  │
 │ <ctm-phone-embed>    │                       │ Drizzle ORM          │ REST, phone sign-in, │
 │                      │                ┌──────▼──────┐               │ webhooks, call audio │
 └──────────┬───────────┘                │ Postgres 16 │               └──────────▲───────────┘
            └──────────────────── call audio, direct to CTM ─────────────────────┘
```

The web service is one Node process. It serves the React app, answers the API, holds the WebSocket connections and runs the background jobs, so there is only one thing to deploy. If the team grows past one server's capacity, the jobs move to a separate Render background worker with no code changes.

## Tech stack and frameworks

One language, TypeScript, front to back, so the types for a client, a dial or an outcome are written once and shared by the page and the server. Every pick below is widely used, well documented and runs on any host, so we are never locked to Render.

| Piece | Choice | Why | Passed over |
| --- | --- | --- | --- |
| Language | TypeScript 5, strict mode | One set of types shared by page, server and scripts; catches mistakes before they reach agents | Plain JavaScript (today's page): no safety net at this size |
| Package manager | pnpm workspaces (monorepo) | Front end, server and shared code in one repo, one install, one CI run | Separate repos: types drift apart |
| Front-end build | Vite | Fast dev server and builds; plain static output the server can serve | Next.js: server rendering adds nothing to a logged-in tool and ties hosting to Vercel |
| UI library | React 19 | Biggest ecosystem; the dialer screen is many small parts that update live | Vue, Svelte: fine, fewer ready components for this layout |
| Routing | TanStack Router | Type-safe URLs (`/campaigns/:id`, `/clients/:phone`) | React Router: also fine |
| Server data | TanStack Query | Caching, background refresh, retries; live socket events just mark queries stale | Hand-written fetch code (today) |
| Dialer + softphone state | XState 5 | The dialer is a true state machine (idle, dialing, ringing, live, wrap-up, paused). Most of this session's bugs, like the stuck "On a call", were state bugs | Loose flags (today's `on`, `cur`, `inCall`) |
| Styling | Tailwind CSS 4 + shadcn/ui (Radix underneath) | Matches the navy-and-card design quickly; accessible menus, dialogs, selects | Hand-written CSS (today, 1,000+ lines) |
| File import | SheetJS in the browser | Already proven on carrier files; the server only receives clean rows | Server-side parsing: large uploads for no gain |
| Server framework | Fastify 5 on Node.js 22 LTS | Fast, typed routes, built-in schema validation, WebSocket plugin | Express: older, slower; NestJS: heavy for one small team |
| Validation | Zod | One schema checks requests on the server and forms in the page | — |
| Database | PostgreSQL 16 | Real relations, row locks for claiming clients, indexes on phone numbers, JSON columns for TLD snapshots | Sheets (today), MongoDB: our data is relational |
| Database access | Drizzle ORM + drizzle-kit migrations | SQL-shaped, typed, versioned schema changes | Prisma: heavier, slower cold starts |
| Background jobs | pg-boss | Queue stored in Postgres: talk-time sync, callbacks coming due, retries, nightly cleanup. No extra service to pay for | Redis + BullMQ: one more service |
| Live updates | WebSockets (`@fastify/websocket`) | Team dashboard, claimed-client locks and callbacks pushed instantly | Polling |
| Logins | Better Auth (email + password, sessions, admin plugin) | Hashed passwords, httpOnly cookies, invite and reset flows without writing crypto ourselves | Clerk or Auth0: monthly per-user fees |
| Logging and errors | pino logs + Sentry (free tier) | See what failed for which agent and when | — |
| Tests | Vitest (unit), Playwright (end to end with a mock CTM phone) | We already test this way; it caught real bugs this session | — |
| CI/CD | GitHub Actions → Render auto-deploy | Every push is type-checked and tested; `main` deploys itself | Manual Apps Script deploys (today) |

## Database design

The core idea: a **client** (one person, keyed by normalized 10-digit phone) can sit in many **campaigns**. Each placement is a **campaign entry** that carries its own queue state, and every call is one row in **calls**. That replaces today's sheet tabs, the Dial Log and the CAMPAIGN_META property.

| Table | Key columns | Notes |
| --- | --- | --- |
| `users` | id, email (unique), name, role (`admin`, `manager`, `agent`), ctm_user_id, active, created_at | Login identity; ctm_user_id links to CTM for transfers and per-agent stats |
| `sessions`, `accounts`, `verifications` | managed by Better Auth | Hashed passwords, login sessions, invite and reset tokens |
| `campaign_folders` | id, name, sort_order | Today's "folder" (usually the carrier) |
| `campaigns` | id, folder_id, name, carrier, source_file, max_tries (default 3), archived_at, created_by, created_at | One uploaded list |
| `clients` | id, phone (10 digits, unique), first_name, last_name, email, address, city, state, zip, county, dob, timezone, created_at | One row per real person; timezone from state for calling hours |
| `campaign_entries` | id, campaign_id, client_id, position, status (`new`, `in_progress`, `answered`, `callback`, `done`, `converted`, `dnc`), tries, streak_started_at, last_dialed_at, callback_at, claimed_by, claimed_until, outcome, outcome_at | The queue. Unique (campaign_id, client_id). Claiming = `SELECT … FOR UPDATE SKIP LOCKED`, so two agents can never grab the same client |
| `entry_policies` | id, entry_id, product_code, product_kind, premium_cents, lapse_date, last_payment, last_payment_amount_cents, raw (jsonb) | The "At risk" lines from the carrier file; raw keeps every original column |
| `calls` | id, entry_id (nullable), client_id, user_id, direction (`out`, `in`), from_number, to_number, ctm_call_id, started_at, answered_at, ended_at, talk_seconds, outcome, notes, source (`dialer`, `softphone`, `inbound`) | Replaces the Dial Log; feeds dial history, stats, dashboard and recent activity |
| `outcomes` | id, name, is_final, counts_as_answered, moves_to (`converted`, `dnc`, null), needs_callback_time, sort_order, active | Today's OUTCOMES list, now editable by an admin |
| `client_notes` | id, client_id, user_id, body, created_at | Dialer notes (TLD notes stay in TLD) |
| `do_not_call` | phone (primary key), reason, added_by, added_at | Checked before every dial, across all campaigns |
| `import_jobs` | id, campaign_id, user_id, file_name, rows_in, rows_kept, rows_skipped, mapping (jsonb), created_at | Audit trail for each upload |
| `column_mappings` | id, signature (hash of header row), mapping (jsonb), carrier, updated_at | Team-wide remembered mappings (today: one browser only) |
| `product_names` | code (primary key), display_name, kind, updated_by | Team-wide renames such as AOBGFSL1 (today: one browser only) |
| `tld_cache` | phone (primary key), payload (jsonb), fetched_at | TLD answers cached for 10 minutes to stay under API limits |
| `sms_messages` | id, client_id, user_id, from_number, to_number, body, ctm_status, created_at | Missed-call texts, once A2P is approved |
| `settings` | key (primary key), value (jsonb) | Team settings: SMS template, calling hours, answered threshold, streak minutes, claim minutes |
| `audit_log` | id, user_id, action, target_type, target_id, detail (jsonb), at | Who changed or deleted what |

Indexes that matter: `clients(phone)`; `campaign_entries(campaign_id, status, position)` for the queue; `campaign_entries(callback_at)` for due callbacks; `calls(client_id, started_at desc)` for history; `calls(user_id, started_at)` for stats. Money is stored in cents. Every time is stored as UTC (`timestamptz`) and shown in the agent's time zone.

## Server API

A plain JSON REST API under `/api`, called only by our own page with the login cookie. Every request is checked by a Zod schema and a role check. It replaces today's ~40 JSONP functions and the shared `k` key.

| Area | Endpoints | Replaces today |
| --- | --- | --- |
| Auth | `POST /api/auth/sign-in`, `sign-out`, `forgot-password`, `reset-password`; `GET /api/me` | Shared key in the link, profile in browser storage |
| Users (admin) | `GET/POST /api/users`, `PATCH /api/users/:id` (role, active, CTM link), `POST /api/users/:id/invite` | Team sheet |
| Campaigns | `GET /api/campaigns` (with folders and counts), `POST`, `PATCH /:id` (rename, folder, archive), `DELETE /:id`; `GET/POST/PATCH/DELETE /api/folders` | `dialer_campaigns`, `campaignEdit`, `campaignDelete`, `tabs`, `sheets` |
| Import | `POST /api/campaigns/:id/import` (clean rows as JSON), `POST /api/import/ai-map` (headers + sample rows → Haiku), `GET/PUT /api/column-mappings` | `dialer_import`, `aiMap`, browser mappings |
| Queue | `GET /api/campaigns/:id/entries?filter=&sort=`, `POST /api/campaigns/:id/next` (claims the next client atomically), `POST /api/entries/:id/release`, `POST /api/entries/:id/skip`, `POST /api/entries` (add a client by hand) | `dialer_list`, `next`, `prev`, `skip`, `release`, `addClient` |
| Calls | `POST /api/calls` (dial started), `PATCH /api/calls/:id` (ended, talk time), `POST /api/calls/:id/outcome` (outcome, notes, callback time) | `dialer_dialing`, `end`, `outcome`, `logResult` |
| Clients | `GET /api/clients/:phone` (our file + TLD + dial history in one answer), `GET /api/clients/:phone/history`, `POST /api/clients/:id/notes` | `dialer_details`, `history`, `tld` |
| Phone | `POST /api/ctm/phone-access` (signs the CTM embedded phone in as this agent), `GET /api/ctm/directory` (tracking numbers + teammates) | `phoneAccess`, `ctmDir` |
| Stats | `GET /api/stats/me?day=`, `GET /api/dashboard?day=` (managers see the whole team) | `dialer_stats`, `dashboard` |
| Settings (admin) | `GET/PUT /api/settings`, `GET/PUT /api/outcomes`, `GET/PUT /api/product-names`, `POST /api/sms/test` | Team settings, browser renames |
| Webhooks | `POST /hooks/ctm` (CTM call events, signed with a shared secret) | Polling CTM's call log with sleeps |
| Health | `GET /healthz` (Render health check) | — |

**Live updates.** One WebSocket per open page at `/ws`, authenticated by the same cookie. The server pushes `entry.claimed`, `entry.released`, `entry.updated`, `call.started`, `call.ended`, `callback.due`, `stats.changed` and `campaign.changed`. The page reacts by refreshing the affected TanStack Query data. That's what makes the team dashboard and queue locks live.

**Background jobs (pg-boss).**

- `sync-talk-time`: after a call ends, fetch it from CTM, store talk time and answered/not answered, retry for 2 minutes. Not needed if CTM webhooks give us the call record.
- `callbacks-due`: every minute, move callbacks whose time has come to the top of their campaign and notify the owner.
- `release-stale-claims`: every minute, free clients whose 20-minute claim ran out.
- `send-missed-call-text`: queued after a missed dial when texting is on.
- `nightly`: purge the TLD cache, roll up daily stats, back up settings.

## Front end

The page keeps the design you approved: navy sidebar, blue-grey canvas, white cards, softphone and Recent activity on the right. It is rebuilt as small React components instead of one 170 KB file.

| Route | Screen |
| --- | --- |
| `/login`, `/reset` | Sign in, password reset, accept invite |
| `/` | Home: today's stats, campaign cards by folder, team today, look up a client |
| `/campaigns/:id` | The dialer: queue, client page, softphone, activity |
| `/clients/:phone` | A client's file opened from search, a screen pop or Recent activity |
| `/dashboard` | Team results by agent and by day |
| `/campaigns/manage` | Folders, rename, archive, delete |
| `/import` | Carrier file upload in two steps: match columns, review, create |
| `/settings` | My profile; admin tabs for users, outcomes, product names, texting, calling hours |

**Always on screen:** the app shell, meaning the sidebar, breadcrumb, KPIs, the softphone panel and CTM's phone hidden in its drawer. The CTM element is mounted once for the whole session and never re-created when you change pages, so a call keeps going while you move around.

**State.** Three kinds, kept apart:

1. **Server data** (campaigns, queue, client files, stats) lives in TanStack Query and refreshes when a WebSocket event says it changed.
2. **Call and dialer state** lives in two XState machines. The `phone` machine tracks signed out, ready, ringing, dialing, live, on hold and ended, and is driven only by CTM events. The `dialer` machine tracks idle, dialing, live, wrap-up (waiting for an outcome, 30-second auto-save) and paused, and listens to the phone machine. A state you can't get out of, like the old stuck "On a call", becomes impossible by design.
3. **Small preferences** (chosen caller-ID number, sort order) live in browser storage. Anything the team shares moves to the database.

**The CTM adapter** (`apps/web/src/phone/ctm.ts`) is the only file that touches CTM's `<ctm-phone-embed>`. It wraps `call`, `dialFrom`, `answer`, `hangup`, `hold`, `mute`, `transfer`, `add`, `setStatus` and `statusList`, and turns CTM's window events into typed events for the phone machine. If CTM changes its phone, one file changes.

## Integrations

All three outside services are called **only from the server**, with keys kept in Render's environment variables. No key ever reaches a browser, a file in the repo or a chat.

### CallTrackingMetrics (CTM)

- **Audio:** CTM's `<ctm-phone-embed>` web component. It must stay: CTM's REST API cannot carry call audio. It sits hidden in a drawer, and our softphone drives it.
- **Sign-in for the phone:** the embed calls our `POST /api/ctm/phone-access`. The server posts to CTM's `/api/v1/accounts/{account}/phone_access` with the signed-in agent's own email, name and a session id. **Change from today:** the current script uses whatever email the browser sends, so anyone with the link could sign in as any CTM user. The new server only uses the logged-in agent.
- **Phone controls we use** (read from CTM's embed script on Dec 2, 2026): `call(number, options)`, `dialFrom = id`, `answer(id)`, `hangup()`, `hold()`, `mute()`, `transfer({what, dial})`, `add({what, dial})`, `setStatus(status)`, `statusList`, `callAgent(id)`. Only `call`, `hangup`, `hold`, `mute`, `transfer` and `add` are in CTM's public docs, so the CTM adapter checks each one exists and falls back to opening CTM's own panel.
- **REST API** (Basic auth, access key + secret, account id): `calls.json` for talk time and dial counts, `numbers.json` for caller-ID numbers, `users.json` for the transfer list, `sms` for texts.
- **Webhooks (to confirm):** if CTM can post a call-ended event to `/hooks/ctm`, we drop the talk-time polling job.
- **Texting:** blocked until the A2P 10DLC campaign is approved in CTM's Trust Center.

### Total Lead Domination (TLD)

- Base URL `https://mkck.tldcrm.com`, headers `tld-api-id` and `tld-api-key`. API key restricted to `GET /api/egress/*` (read-only).
- Leads by phone: `/api/egress/leads?phone=`. Policies: `/api/egress/policies?lead_id=`. Policy rows have no lead id, so they are matched on first and last name. Notes table found from TLD's column docs.
- Columns requested with `columns=`. Quoted policies (no sold date) are hidden. The total benefit package is the sum of sold monthly premiums.
- Answers cached 10 minutes in `tld_cache`. TLD stays the system of record for clients; we never write to it.

### Anthropic (Claude Haiku)

- Model `claude-haiku-5-5`, used only when the rule-based column matcher isn't sure about a carrier file's headers. It receives the header row plus up to 5 sample rows, never a whole file. Cost is fractions of a cent per import.
- The AI notes summarizer stays removed, per Luke's call.

## Security, logins and compliance

The app holds insurance clients' names, addresses, birth dates, policies and, in some TLD notes, bank numbers. So it is private by default, every action is tied to a person, and sensitive data is shown only when needed.

| Role | Can do |
| --- | --- |
| Agent | Dial, take outcomes, look up clients, see own stats and the team board |
| Manager | Everything an agent can, plus import files, manage campaigns and folders, see everyone's stats |
| Admin | Everything, plus invite and remove users, change outcomes, calling hours, texting and product names |

- **Logins:** email + password per agent (Better Auth). Passwords hashed with scrypt. Sessions in httpOnly, Secure, SameSite=Lax cookies. Sign-in attempts rate-limited. Admins invite people by email; nobody can sign up on their own. Optional two-factor codes for admins in a later phase.
- **Keys and secrets:** CTM, TLD and Anthropic keys, the database URL and the session secret live only in Render environment variables. A `.env.example` in the repo lists the names, never values.
- **Transport and storage:** HTTPS everywhere (Render provides certificates). The database is reachable only from the web service. Daily backups come with Render's paid Postgres plans.
- **Masking:** long digit strings in notes (8+ digits, such as bank routing and account numbers) are shown as `••••4141` with a click-to-reveal that is written to `audit_log`.
- **Do-not-call:** the `do_not_call` table is checked on every dial, across every campaign, and a "Do not call" outcome adds the number automatically.
- **Calling hours:** checked against the **client's** local time (from their state), not the agent's. Today's 8 am–9 pm window uses the server's time zone, which is wrong for a client in another time zone.
- **Audit trail:** imports, deletes, campaign changes, role changes and revealed notes are logged with who and when.
- **Compliance check:** telemarketing rules (federal and state calling hours, the national and internal DNC lists, consent for texts) vary by state. Have the agency's compliance contact confirm the rules the dialer should enforce before launch.

## Repo, testing and deployment

One GitHub repo, `lapse-dialer`, becomes a pnpm monorepo. Today's live page stays at the root `index.html` (GitHub Pages serves it) until cutover; `legacy/` holds the Apps Script and a snapshot of the page as the reference for every behavior.

```
lapse-dialer/
  apps/
    web/                React + Vite front end
      src/routes/       one file per screen
      src/components/   sidebar, queue, client file, softphone, activity
      src/phone/        ctm.ts adapter + phone and dialer state machines
      src/lib/          api client, websocket, formatting
    server/             Fastify API
      src/routes/       auth, campaigns, queue, calls, clients, ctm, stats, settings, hooks
      src/services/     ctm.ts, tld.ts, anthropic.ts, queue.ts (claiming), import.ts
      src/jobs/         pg-boss workers
      src/db/           Drizzle schema + migrations
  packages/
    shared/             types, Zod schemas, phone + money helpers, outcome rules
  scripts/
    migrate-sheets.ts   one-time import from Google Sheets
  e2e/                  Playwright tests with a mock CTM phone
  legacy/               index.html snapshot + LapseDialer.gs (reference)
  docs/PLAN.md          this plan
  CLAUDE.md             context for Claude Code
  render.yaml           Render blueprint: web service + Postgres
  .env.example          variable names only
```

**Testing.**

- Unit tests (Vitest) for the rules that bit us: attempt streaks, final versus redial outcomes, claiming, calling hours by client time zone, column matching, quoted-policy filtering, total benefit package.
- State machine tests for the phone and dialer machines. Every CTM event sequence we've seen: a self-call answered and hung up, an inbound pickup, an outbound call from outside the dialer, a failed call, the outcome timer.
- API tests against a real Postgres started in CI.
- End-to-end (Playwright): the full dial loop with a mock `<ctm-phone-embed>` that records what our softphone sends.

**Environments.**

| Environment | Where | Database | Deploys |
| --- | --- | --- | --- |
| Local | Your computer | Postgres in Docker (`docker compose up`) | `pnpm dev` |
| Preview | Render preview per pull request (optional) | Throwaway copy | Automatic on each PR |
| Production | Render web service | Render Postgres with daily backups | Automatic when `main` passes CI |

**CI (GitHub Actions)** on every push: install, lint, type-check, unit and API tests, build, Playwright. Render deploys `main` only after CI passes. Database migrations run as Render's pre-deploy command, so the schema is always updated before new code starts.

## Moving off Google Sheets

Everything in the sheets comes across once, then the sheets become a read-only archive. The old dialer keeps working until the day we switch.

1. **Export.** Download each linked spreadsheet as an Excel file (File → Download → .xlsx). That gives every campaign tab, Dial Log, Converted, Do Not Call and Team. No Google API access is needed.
2. **Import script** (`scripts/migrate-sheets.ts`), run against the new database:
    - Each campaign tab becomes a campaign in a folder (folder and archived status from CAMPAIGN_META, which you copy from Script Properties).
    - Each row becomes a client (deduplicated by phone) plus a campaign entry with its status, tries, outcome, notes and callback time. The carrier columns go into `entry_policies.raw`.
    - Dial Log rows become `calls`, tied to users by email.
    - Converted rows become entries with status `converted`; Do Not Call rows go into `do_not_call`.
    - Team settings (SMS template, texting number) go into `settings`.
3. **Check.** The script prints counts per campaign and status next to the sheet's counts. Spot-check 10 clients by hand.
4. **Practice run** on a copy of the database, then the real run the evening before cutover.
5. **Cutover day:** agents sign in with their new logins. The GitHub Pages link shows a "We moved" page with the new address. Run the old and new side by side for 1 day with read-only access to the sheets.
6. **Retire:** after 2 weeks with no issues, remove the Apps Script deployment so the old link stops answering.

Things that only lived in one browser (product renames, remembered import mappings, Recent activity) aren't in the sheets. Agents can re-enter renames in Settings once; they're then shared by the whole team.

## Build phases, costs and open decisions

The build runs in five phases of about a week each, working in Claude Code, so agents could switch over in roughly 6 weeks. Each phase ends with something that runs on Render and can be tried. These are estimates; real-call testing with CTM sets the pace.

| Phase | When | Delivers |
| --- | --- | --- |
| 0 · Foundation | Week 1 | Monorepo, Render account, Postgres, database schema, logins and roles, CI with tests, the old app copied in as the reference |
| 1 · Core dialer | Weeks 2–3 | Campaigns, queue with safe claiming, calls and outcomes, CTM adapter, phone and dialer state machines, softphone, Home page |
| **Gate** | | One real call confirms the caller-ID choice and click-to-transfer |
| 2 · Client file and import | Week 4 | TLD lookup, dial history, screen pops, caller ID, team transfer, carrier file import with Haiku matching, team-wide product names |
| 3 · Team features | Week 5 | Live team dashboard, callbacks coming due, DNC list, calling hours by client time zone, admin settings, audit log |
| **Gate** | | Compliance signs off on calling hours, DNC and texting rules |
| 4 · Move over | Week 6 | Sheets import script, practice run, cutover day, old link points to the new address; Sheets kept read-only for 2 weeks |
| Later | After launch | Missed-call texts once A2P is approved, CTM webhooks for talk time, two-factor for admins, a phone-friendly layout |

**Monthly running costs** (Render prices from https://render.com/pricing; confirm when you sign up):

| Item | Cost |
| --- | --- |
| Render web service, Starter (always on, 512 MB) | $7/month |
| Render Postgres, Basic (with daily backups) | about $6–$20/month plus storage at $0.30 per GB |
| Render workspace | Hobby $0, or Pro $25 per user per month if more than one person manages the deployment |
| Sentry error tracking | Free tier |
| Anthropic (Haiku, import matching only) | Cents per month |
| Custom domain (optional) | About $12/year, or free on a domain you own |
| CTM and TLD | Unchanged: what you pay today |

**Open decisions** (each needs Luke's answer before the phase it affects):

- [ ] Confirm with one real call that choosing the caller-ID number works (`dialFrom`). Before phase 2.
- [ ] Confirm with one real call that click-to-transfer reaches the teammate. Before phase 2.
- [ ] Ask CTM whether call-ended webhooks are available on your plan. Before phase 3.
- [ ] Pick the web address (a Render address or your own domain). Before launch.
- [ ] Have compliance confirm calling hours, DNC and texting consent rules. Before launch.
- [ ] Decide which managers get the Manager role and who is Admin. Before phase 3.
- [ ] Finish CTM A2P registration so missed-call texts can go out. Any time; texting turns on afterward.
