# North Point Dialer — context for Claude Code

Read `docs/PLAN.md` first: it is the agreed build plan (architecture, stack, database, API, phases).
This file holds the context and lessons that the plan doesn't.

## What this is

A team auto-dialer and light CRM for **lapse-save calls** at North Point Insurance Services (owner: Luke Bowman).
Agents work lists of clients whose insurance policies are about to lapse (files exported from carrier portals),
call them through **CallTrackingMetrics (CTM)**, see each client's file from **TLD** (Total Lead Domination CRM),
and record an outcome.

## Where things stand (Dec 3, 2026)

- **Live app today:** `index.html` at the repo root, served by GitHub Pages at
  https://lukeandrewbowman-hub.github.io/lapse-dialer/. It is in daily use: **do not break, move or delete it
  until cutover** (Phase 4). Small fixes to it are pushed straight to `main`.
- **Back end today:** Google Sheets + Apps Script (`legacy/LapseDialer.gs`), deployed by Luke by hand as a web app.
  The page calls it over JSONP (`fn`, `k` shared key, `args`, `cb`); large imports use `doPost`.
  Any change to the `.gs` means Luke must paste it in and deploy a new version, which he dislikes, so avoid
  back-end changes to the legacy app unless necessary.
- **New app:** Phases 0–3 and the hold/Resume fix are merged to `main` and live at https://north-point-dialer.onrender.com.
  Every push to `main` goes live by itself about 4 minutes later, once the tests pass (`deploy` in `ci.yml`). So merge in batches, and only when Luke says so.
  Next: real-call tests (caller ID, hold and Resume, transfer to a teammate), then Phase 4 (moving agents off the old dialer).
  See `README.md` for commands. `legacy/index.html` is a snapshot of the live page; the live copy is the root `index.html`.
- Aetna's policySummary: monthly price = yearly premium / 12 (its modal premium is quarterly). `entry_policies.paid_to` is set when the lapse date is
  only our estimate; then show "past due", never "Lapsed". Client page: show only buttons that do something now; keep it uncluttered (Luke, Dec 3).
  The client page follows Luke's picture (Dec 3): contact information, insurance policies, activity & call history. No "Needs saving" card: he removed it as confusing.
- Set outcome is on the campaign, client and Callbacks pages; any of them settles a waiting callback. After a call of 2+ minutes outside the dialer the box opens by itself.
- Callbacks can be scheduled without a call (`services/callbacks.ts`); people in no list go in a campaign named "Callbacks", made when first needed.
- An agent's callbacks are at least 30 minutes apart (`keepFree`). `Reminders.tsx` pops up 10 minutes ahead and when due. Anything that depends on the time
  needs `useNow`: pages don't redraw when the data stays the same. The "Callbacks" card on Home counts callbacks from every campaign.
- A final outcome or callback also goes on the person's places in other open campaigns (`services/sharing.ts`): same phone, or same name with nothing
  contradicting it. Unanswered calls don't carry over, nor do outcomes into lists imported later (a new missed payment).
- Everyone has `Settings > My settings` (`MySettings.tsx`, saved on `users`); team settings are for admins. Own tries per client: `users.max_tries`. The campaign's number still decides when a client is finished for everyone.
- The old dialer probably has the same transfer and Resume bugs. Don't change it unless Luke asks.
- **Nothing is copied from Google Sheets**, the Do Not Call list included (Luke's decision). Don't build an import script.
- Phase 3 choices: the dialer skips clients outside calling hours where they live, and admins can only shorten the legal
  8 AM–9 PM. Any agent can add to Do Not Call; only an admin can remove, which puts the client back in the queue.
  The outcome that saves itself is marked `outcomes.auto_save`, not found by name. Every admin change goes in `audit_log`;
  a new action needs its wording in `describe` (`apps/web/src/pages/Settings.tsx`).
- Phase 2 choices: TLD answers are cached 10 minutes (`tld_cache`); long numbers in notes are masked and revealing one
  is logged; carrier files are read in the browser and only clean rows are sent; Haiku sees headings and a few sample
  rows, and only when the rules can't place a column.
- Import asks nothing (Luke's choice, Dec 3): drop a file, get a campaign. No column picking. A commission statement keeps only rows with a
  negative commissionable premium (missed payments). Missing phone numbers come from TLD by name (TLD has no policy numbers); Haiku settles unclear
  names and leaves out anyone it isn't sure of. The TLD name search (`people` in `tld.ts`) follows TLD's docs but is untested with real keys.
- Phase 1 choices: claiming uses one Postgres advisory lock (`withClaimLock`) so a client in two campaigns is
  never dialed twice at once; queue and stats refresh by polling every 15–60 s (no WebSockets yet); the phone and
  dialer machines live in `PhoneProvider`, mounted once by `AppLayout`, so calls survive page changes. Calling
  hours use the client's `timezone` when known, else the agent's browser time zone. Talk time: page timer first,
  replaced by CTM's call log via the pg-boss `sync-talk-time` job when CTM keys are set.
- Better Auth's admin plugin isn't used: user management is our own `/api/users`, with `users.active`.
  There is no email service: invite and reset links are copied by an admin.

## Working with Luke

- He wants results, not narration. Short replies, plain words.
- He prefers dense, multi-column layouts that fit the screen evenly. No wasted space.
- Design: the dark navy sidebar / pale canvas / white-card look, softphone and Recent activity on the right. Keep it. There is a dark mode (`lib/theme.ts`), so use the colors
  in `apps/web/src/styles.css` (`bg-card`, never `bg-white`); icons are in `components/Icon.tsx`. No big colored banners or medals: he found them unprofessional (Dec 4).
  Lists are one even line per client, with few columns and no empty cells.
- He removed the AI notes summarizer: don't bring it back. Don't show TLD lead numbers. Quoted policies stay behind a click.
- Keep redeploys to a minimum and tell him plainly when one is needed and why.

## Hard rules

- **Never write API keys, secrets or passwords into files, commits or chat.** Keys live in Render environment
  variables (new app) or Apps Script properties set through the sheet's menu (legacy). `.env.example` holds names only.
- Don't ask Luke to rotate keys he has chosen not to rotate.
- TLD is **read-only**: only `GET /api/egress/*`. Never write to TLD.
- Ask before anything destructive (deleting data, dropping tables, force-pushing).

## CTM: what we learned the hard way

- Call audio only works through CTM's `<ctm-phone-embed>` web component (script
  `https://app.calltrackingmetrics.com/ctm-phone-embed-1.0.js`). CTM's REST API cannot carry audio.
  We keep it mounted, hidden in a drawer, and drive it from our own softphone UI.
- Methods on the element (read from CTM's script, Dec 2, 2026; only the first six are publicly documented):
  `call(number, options)`, `hangup()`, `hold()`, `mute()`, `transfer({what, dial})`, `add({what, dial})`,
  plus `set dialFrom(id | {id})` (caller ID), `answer(id)`, `setStatus(status)`, `get statusList`,
  `callAgent(id)`, `setDialTo(number, {autoDial})`. Check each exists before calling; fall back to opening the panel.
- **Station check:** CTM adds a second element, `<ctm-device-embed>`, next to the phone. Every 8 hours per browser it waits
  for someone to press "Check Station to Get Started" inside it; until then the phone says "Loading" forever. Keep that
  button visible (`ctm:stationCheck` announces it).
- `hold()` only puts people on hold. To resume, POST `/calls/{id}/holdwait/{sid}` with `{hold: "off"}` for each held participant, as the agent (`CtmPhone.resume`). Not yet confirmed on a real
  call. When it fails, the message on screen has CTM's reason. Our API keys get a 403 for live calls, so don't try from the server. Never open CTM's panel for it: Luke dislikes that.
- Park: `transfer({type: 'park'})`, which CTM's phone passes to its own Park action. POSTing to `/hold/{sid}` ourselves gets a 422. Not yet confirmed on a real call.- Keypad presses during a call: CTM's phone only takes them from the keyboard while its frame has the focus (`typeKeys`). Untested on a real call.
- Incoming calls: `answer(id)` only takes CTM's numeric `call_id` (inside `parameters.Params`), not the CallSid. When a
  teammate answers or the caller gives up, CTM only sends `ctm:resize`, so that clears the ringing popup (60 s limit as backup). CTM drops non-direct calls unless the agent's status is `online`.
- Offline flipping back to Online: either the team's "Limit Agent Statuses" setting, or another CTM session on the same login (old dialer, CTM website).
  `PhoneProvider` sets the chosen status again up to 3 times, then tries another away status. Not yet confirmed on the real phone.
- CTM also reports Offline by itself while dialing (its profile refresh, a missed call, a second session, the station check). Only a status the agent picked
  (`kept` in `PhoneProvider`) pauses the dialer; three dials in a row that never connect while offline pause it too.
- Parked calls (untested on a real call): `/calls?call_status=hold` lists parked calls,
  `answer(id)` picks one up. Hold is different: it keeps the caller on the agent's own call.
- `transfer` and `add` need `object` (`agent` or `receiving_number`), not just the documented `what`.
- **Unconfirmed on a real call:** caller ID via `dialFrom = trackingNumberId` and transfer to an agent
  (`dial: ctmUserId`). CTM's script accepts both; confirm with a real call before relying on them.
- Events arrive on the element: `ctm:ready`, `ctm:status`, `ctm:requiresToken`, `ctm:incomingCall`,
  `ctm:connecting`, `ctm:start`, `ctm:live-activity`, `ctm:end-activity`, `ctm:failed`, `ctm:access_denied`.
  The caller's number has to be dug out of the event detail (fields vary); log details while testing.
- When the agent is Away/Offline, **don't** re-sign the phone on `ctm:requiresToken`: it flipped them back online.
- A call the dialer didn't place (self-call, outbound from the dial pad, inbound) must still reset the dialer's
  state when it ends. Forgetting this caused the "stuck On a call" bug. In the rebuild this is the XState phone machine's job.
- Phone sign-in: server posts to `{APP}/accounts/{account}/phone_access` with the agent's email, first and last name, and session_id.
  In the new app the email must come from the logged-in session, never from the browser.
- Texting needs CTM A2P 10DLC registration (Trust Center); until then sends fail.

## TLD notes

- Base `https://mkck.tldcrm.com`, headers `tld-api-id` / `tld-api-key`. Leads: `/api/egress/leads?phone=`.
  Policies: `/api/egress/policies?lead_id=`. Policy rows lack `lead_id`, so match on `lead_first_name` / `lead_last_name`.
- Responses come in several shapes; normalize to an array of rows (see `rowsOf_` in the legacy script).
- Filters: any column name, plus suffixes such as `_like`, `_like_right` and `_has` (docs: esotech.atlassian.net, "TQL - Total Query Language"). Default limit is 10.
- Ask for columns with `columns=`; discover them from `/api/egress/{endpoint}/docs`.
- Quoted policies (no sold date) are behind a click, unless the carrier's file has the policy: agents forget to mark them sold, so those count as active (`splitQuotes`). "Total benefit package" = sum of sold monthly premiums.
- Hide zero-value extras and a "converted" date equal to the sold date. Product codes (e.g. AOBGFSL1) can be renamed.

## Dialer rules (from the legacy app)

- Up to 3 tries per client (configurable 1–5). Dials more than 15 minutes apart start a new attempt count.
- 20+ seconds of talk = answered. Calling hours 8 am–9 pm (rebuild: in the client's time zone).
- A client is claimed for 20 minutes by the agent dialing them.
- New app (Luke, Dec 3): ask for an outcome only when someone answered or on the last try; otherwise count the try and redial after 3 seconds.
  Pause hangs up a call nobody has answered and never lets another dial through. Auto-save the outcome after 30 seconds. Final outcomes never redial.
- Overlaps (Luke, Dec 5): the dialer never picks a client someone else is on a call with (any call in this app, `heldByOthers`; CTM calls outside it, `liveCalls`, untested),
  nor anyone dialed by anyone within `redialMinutes` (Settings > Rules, default 60). Start and due callbacks skip the wait. Tries still count across it (`tryWindow`).
  Out of tries with no final outcome (no answer, voicemail): greyed out with "Back 2:15 PM" until `redialMinutes` after the last dial, then back with fresh tries (`backAt` in `queue.ts`, Luke, Dec 8).
  Paused, Skip (Next) only moves to the next client; Resume calls them. Activity & call history is a dropdown on the client page; there is no Recent activity panel.
  Team page Listen only opens CTM's website: CTM's phone `barge` takes the call over and drops the agent, so never use it. Live listen is on CTM's real-time dashboard.
  Speech that starts with a phone number is a voicemail greeting (Luke). Agents choose in My settings to leave voicemails on the last try or never (`users.voicemail`).
  A "nobody" verdict from Haiku must be heard twice before hanging up, so call screeners aren't lost; sure wording (`heardIn`, the route's `sure`) counts at once.
  Faster detection (Dec 9, untested on a real call): `Meter` in `ear.ts` measures the tab's sound every 40 ms. Nothing is sent until a voice is heard (energy above 1,000 Hz),
  then every 0.75 s, two answers at a time. A steady pure tone after 1.5 s of voice is the beep: nobody at once.
  Dialing sound (`phone/hum.ts`): a soft chord (all under 700 Hz, so the meter ignores it) while an outgoing call rings. CTM reports a call started while it
  still rings, so with the tab shared it lasts until the first voice (45 s at most); without, until CTM's start. My settings: for the dialer, single calls, both
  or off (`npd.dialSoundFor`) and volume (`npd.dialSound`), kept in localStorage. CTM's own ringing can't be silenced: it plays in CTM's frame with the call audio.
- Reinstated (Luke, Dec 5): an outcome of kind `deal` (`outcomes.logs_deal`). The outcome box lists the client's policies to check; saving logs them on Deals
  as a new deal with new commission, marked `deals.reinstated`. Editing the outcome later doesn't log it again.
- Only Pause, going Away, an error or the end of the list stops the dialer (Luke, Dec 3). Next, Back, Hang up and Skip (the outcome box) keep it going, and it
  continues by itself 5 seconds after an incoming call ends (`interrupted`).
- Automatic outcomes (Luke, Dec 3), on once `DEEPGRAM_API_KEY` is set: after calls under 2 minutes the dialer moves on without asking; `hearOutcome` sends CTM's
  recording to Deepgram, and Haiku picks the outcome. Unclear ones show "Needs outcome" in the queue. Pressing Answered during the call still asks. Untested on real recordings
  (CTM's `audio` field). Transcripts aren't stored.
- Voicemail detection (Luke, Dec 3; untested on a real call): CTM's audio is in its own frame, so `phone/ear.ts` records the tab's sound (the agent shares the tab)
  and sends everything since the first words every 1.5 s; Deepgram turns it into text and `createJudge` (sure wording, else Haiku) tells who picked up: nobody (any greeting or recording), call screening, or a person.
  Nobody: hangs up, except on the last try, when the agent can leave a message. Screening (Apple, Google) is never hung up on: the agent has to talk through it. Nothing heard is stored.
- Each tracked outcome (`outcomes.tracked`, Settings > Outcomes) has its own page in the sidebar (`Results.tsx`: Payment fixes, Renewals, Marketplace transfers), with By agent and Add. Results come from `outcome_log`, written by `decide`.
  A fix says which policies and how many months (`outcome_log.policies`); the commission saved uses the client's state and is frozen when saved (`priced`). "Next week" puts a question off (`later_on`).
  Outcomes with `needs_payment_date` ask for pay today or postdate, one or more payments and a new draft date. Someone answers on the page whether it went through, then the same
  for the new draft on its day (`PATCH /api/payments/:id`). There is no separate "Payment scheduled" (Luke, Dec 4).
- A callback can be for a teammate (`callbackFor`): it goes on their calendar and reminders, the note says who took the call, and only their dialer calls it.
- Outcomes and callbacks can be edited later (`editOutcome`, `editCallback`): the result keeps its agent and day. Agents edit their own outcomes, managers anyone's.
- Deals (Luke, Dec 4): one row per policy in `deals`. Agents see their own; admins see everyone's, plus Agent commission (for Cameron, the owner; no base pay). Statements, Commissions and Rates pages were removed (Dec 4): don't bring them back. One line per client (`salesOf`); "Option 1: X" is an option of X.
  Business = premium x months x %, by state; agent = % of one month. Marketplace: $25 a month to the business while the policy lasts, $20 once to the agent. Amounts are frozen once a deal goes through. Pay weeks start on Monday. Chargebacks aren't taken off agents' pay.
  Aetna's rates by state came from a statement (migration 0011); Wyoming heart attack & stroke, Delaware options 1 and 2, and dental in MI and WV are unconfirmed. Private plans pay too little to track: no rate, on purpose (Luke, Dec 4).
- Aetna pays twice a week: Thursday's statement has Sunday-Wednesday payments, Monday's has Thursday-Saturday. 45 days after a policy's paid-to date it takes back
  premium x rate x (9 - months paid): `atRisk`, checked to the cent against statements (Dec 4). Saves have a back
  payment and, separately, a new regular draft date (`outcome_log.next_draft`). Unconfirmed: that Aetna pays the commission again when a payment is fixed after the take-back.
- Lead vendors' numbers and Aetna's are in `lib/contacts.ts`. Calls to the 877 number are customer service, to any other number lead vendors. Teammates can be transferred to, not added to a call.
- `BackToWork` (header) leads back to the dialer's campaign or the client on the phone, from any other page.
- CTM can announce a call after it failed, and says nothing when told to hang up a call it doesn't have. So `phoneMachine` ignores new-call events for 2 seconds after
  a call ends, and frees itself 4 seconds after a hang-up. Always hang up through `hangUp` (`PhoneProvider`), never `ctm.hangup()`.
- A dialed number is never replaced by one found in CTM's events: those include 10-digit ids.
- New app's outcomes and their colors: `DEFAULT_OUTCOMES` (admins can edit both). Old dialer: Payment fixed (→ Converted), Will pay, Callback scheduled (date/time, returns when due), Not interested,
  Wrong number, Do not call (→ DNC), Left voicemail, No answer, Other.

## Testing approach

- On Luke's computer, run checks with `& "$env:LOCALAPPDATA\npd-test\t.ps1" typecheck lint test`: it copies the project out of OneDrive and starts its own database.
- Mock the CTM phone: a fake `<ctm-phone-embed>` element that records calls to `call`/`transfer`/`answer` etc.
  and lets tests dispatch `ctm:*` events. Playwright screenshots catch layout problems.
- Test the event sequences above, especially calls that didn't come from the dialer.
