# Developer Handover Guide

This is the guide for whoever takes over this CRM. Read it top to bottom once (about 30 minutes).
After that, use it as a map. Every source file also starts with a header comment that says what it
does, who uses it and what to watch out for, so open the file next.

The list of known bugs, security gaps and tech debt is in [KNOWN_ISSUES.md](KNOWN_ISSUES.md).

---

## 1. What this app is

An internal CRM for a small team (3–10 people). It does:

- **Contacts and companies.** Import from Excel/CSV, give each contact an owner and a status, and log
  calls, meetings, notes and emails on a timeline.
- **Lists.** Group imported contacts and hand them out to teammates ("assign next N to me").
- **Email.** Send one-to-one or bulk email through the user's own Outlook/Gmail (via Composio) or
  Resend. It supports scheduled sends, automatic follow-up reminders and inbox reply tracking.
- **AI drafting.** Write emails with Claude, OpenAI, Gemini, Groq, DeepSeek or OpenRouter.
- **Pipeline.** Deals with stages, shown as a table or a kanban board.
- **Follow-ups.** Reminders/tasks per contact.
- **LinkedIn outreach.** A Chrome extension uses the user's own LinkedIn session to search, send
  invites and send messages. There is also a campaign queue.
- **Claude connector (MCP).** `/api/mcp` lets Claude record the LinkedIn invites and messages it
  sends on the user's behalf.

## 2. Tech stack and where things run

| Layer | Tech | Where it runs |
|---|---|---|
| UI | React 19, TypeScript, Vite, Tailwind 3, lucide-react, recharts | Browser |
| Data | Supabase (Postgres + Auth + RLS) via `@supabase/supabase-js` | Supabase cloud |
| Serverless API | Vercel functions in [api/](../api) | Vercel |
| AI proxy | Supabase Edge Function [generate-ai-draft](../supabase/functions/generate-ai-draft/index.ts) | Supabase |
| LinkedIn | Chrome extension in [extensions/linkedin-connector](../extensions/linkedin-connector) | User's Chrome |
| Tests | Vitest + jsdom, PGlite (Postgres compiled to WASM) for SQL tests | Local / CI |
| Lint | oxlint ([.oxlintrc.json](../.oxlintrc.json)) | Local / CI |

**Important:** there is no backend server of its own. Most logic runs **in the browser**, including
the background jobs (inbox sync, scheduled emails, LinkedIn queue). They only run while someone has
a CRM tab open. See section 7.

## 3. Getting started

```bash
npm install
cp .env.example .env      # fill in at least VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm run dev               # http://localhost:5173
```

- **No Supabase env vars?** In `npm run dev` only, you get a mock login (any email/password), and
  all data lives in this browser's localStorage. This is handy for UI work. Production builds refuse
  to sign in without Supabase.
- `predev` / `prebuild` run `npm run pack:extension`, which builds `public/linkedin-connector.zip`.
- `/api/*` Vercel functions (MCP, Composio proxy, OAuth metadata) are **not** served by `vite dev`.
  Use `vercel dev` or a preview deployment to test them. `vite.config.ts` proxies `/api/composio` and
  `/api/resend` in dev.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server (plus dev-only `/api/linkedin/*` middleware in `vite.config.ts`) |
| `npm test` | All Vitest tests once |
| `npm run test:watch` | Vitest in watch mode |
| `npx vitest run path/to/file.test.ts` | One test file |
| `npm run lint` | oxlint. `react/rules-of-hooks` is an **error** |
| `npm run typecheck` | `tsc -b` |
| `npm run build` | Typecheck + production build to `dist/` |

CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) runs lint, typecheck, test and build
on every push to `main` and every PR. Keep it green.

## 4. Environment variables

**Anything prefixed `VITE_` is compiled into the public JavaScript.** Treat it as public.

| Variable | Where read | Needed for |
|---|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | [src/lib/supabase.ts](../src/lib/supabase.ts) | Everything. The anon key is public by design; RLS protects data |
| `VITE_SUPABASE_FUNCTIONS_URL` | [src/lib/multiAiService.ts](../src/lib/multiAiService.ts) | AI fallback through the Edge Function |
| `VITE_EMAIL_PROVIDER`, `VITE_COMPOSIO_API_KEY`, `VITE_RESEND_API_KEY`, `VITE_RESEND_FROM_EMAIL` | [src/lib/emailService.ts](../src/lib/emailService.ts) | Email defaults (users can also set keys in the UI) |
| `VITE_<PROVIDER>_API_KEY` (ANTHROPIC, OPENAI, GEMINI, GROQ, DEEPSEEK, OPENROUTER) | [src/lib/aiConfig.ts](../src/lib/aiConfig.ts) | AI defaults. **Local dev only**: they leak into the bundle |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | [api/_lib/auth.ts](../api/_lib/auth.ts), [api/oauth-metadata.ts](../api/oauth-metadata.ts) | Vercel functions (they fall back to the `VITE_` versions) |
| `SUPABASE_SERVICE_ROLE_KEY` | [api/_lib/auth.ts](../api/_lib/auth.ts), Edge Function | MCP connector. **Server only, never `VITE_`** |
| `COMPOSIO_API_KEY` | [api/composio.ts](../api/composio.ts), `vite.config.ts` dev proxy | Sending/reading mail through Composio |
| `LINKEDIN_LI_AT`, `LINKEDIN_JSESSIONID` | `vite.config.ts` (dev only) | Old dev-only LinkedIn path. Not needed with the extension |
| Edge Function: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `<PROVIDER>_API_KEY` | Supabase function secrets | Server-side AI keys |

`VITE_WORKSPACE_PASSWORD` is read in [src/lib/authCrypto.ts](../src/lib/authCrypto.ts) only by dead
code (`verifyUserPassword`).

## 5. Project layout

```
src/
  main.tsx              Entry: StrictMode + the only ErrorBoundary + chunk-reload guard
  App.tsx               Shell: providers, hash routing, global data load, background timers, modals
  context/              AuthContext (Supabase Auth), TeamContext (active team member), ToastContext
  hooks/usePermissions  Role flags used to show/hide UI (NOT security; see section 8)
  components/<feature>/ UI by feature: contacts, lists, pipeline, reminders, import, inbox,
                        email, linkedin, dashboard, companies, layout, team, auth, ui (shared)
  lib/                  Services. No React here:
    supabase.ts           `db` data layer for every table, cache, localStorage fallback
    contactLists.ts       Lists + Activity (Supabase RPCs)
    emailService.ts       Sending, follow-up sequence, merge tags
    inboundSyncService.ts Pulls replies/bounces from Outlook via Composio
    scheduledEmailRunner  Sends "Schedule Send" drafts when due
    aiConfig/multiAiService/aiService/aiBulkEmailGenerator/serviceProfile  AI drafting
    linkedin*.ts          LinkedIn service, automation, extension bridge, queue runner
    excelParser.ts        xlsx/csv to contacts with duplicate detection
  types/                crm.ts (DB row types), linkedin.ts
  **/__tests__/         Vitest tests
api/                    Vercel functions: mcp.ts (Claude connector), composio.ts (mail proxy),
                        oauth-metadata.ts, _lib/ (auth helpers, MCP tool implementations)
supabase/               SQL migrations (run by hand; see section 6) + Edge Function
extensions/             LinkedIn Chrome extension (MV3)
scripts/                pack-extension.mjs (zips the extension into public/)
docs/                   This guide, KNOWN_ISSUES.md, old superpowers spec/plan
```

## 6. Database

### 6.1 How migrations work

There is **no migration tool**. The `.sql` files in [supabase/](../supabase) are pasted into the
Supabase SQL editor by hand. Each file has a header saying what it does, what it depends on and
whether it is safe to re-run. **Several files are not re-runnable**: they fail with "policy already
exists". Check the header before running anything twice.

### 6.2 Order on a fresh Supabase project

1. [schema.sql](../supabase/schema.sql): core tables and team-wide RLS. Not re-runnable.
2. [linkedin_schema.sql](../supabase/linkedin_schema.sql): LinkedIn accounts, campaigns, queue,
   and `contacts.linkedin_url`. Enable the **pg_cron** and **pg_net** extensions first (daily
   counter reset job).
3. [claude_mcp.sql](../supabase/claude_mcp.sql): `linkedin_invites` table for the MCP connector.
4. [linkedin_connected.sql](../supabase/linkedin_connected.sql): `connected` contact status and the
   trigger that sets it when an invite is accepted.
5. [emails_inbound_and_indexes.sql](../supabase/emails_inbound_and_indexes.sql): inbound email
   columns and indexes.
6. [security_hardening.sql](../supabase/security_hardening.sql): `pin` column, tighter
   `linkedin_accounts` policies. **Must run before `audit_fixes.sql`.** Not re-runnable.
7. [audit_fixes.sql](../supabase/audit_fixes.sql): `guard_team_member_update` trigger (only Admins
   may change roles/logins) and the final `team_members` update policy.
8. [contact_lists.sql](../supabase/contact_lists.sql): Lists and Activity (tables, RPCs, trigger).
9. [team_member_dedupe.sql](../supabase/team_member_dedupe.sql): merges duplicate team member rows
   and adds the unique indexes that sign-in relies on. Run last.

**Do not run:**
- [persona_pin_and_rls.sql](../supabase/persona_pin_and_rls.sql) is superseded. It re-opens policies
  that steps 6–7 tightened.
- [linkedin_agent_schema.sql](../supabase/linkedin_agent_schema.sql) is optional and unfinished.
  Nothing in the app uses it.
- [seed.sql](../supabase/seed.sql) is all commented out.

### 6.3 Tables

| Table | Purpose |
|---|---|
| `team_members` | People on the team. `auth_user_id` links to `auth.users`. `role` (only exactly `'Admin'` is special), `pin` |
| `companies` | Companies, optional parent company |
| `contacts` | Contacts. `owner_id` → team_members, `company_id`, `status`, `tags`, `custom_fields`, `linkedin_url` |
| `interactions` | Timeline entries: call, email, meeting, note, linkedin. Cascade-deleted with the contact |
| `emails` | Outbound and inbound (`is_inbound`, status `received`), `replied_at` |
| `reminders` | Follow-ups/tasks. Auto follow-ups are recognised by their note text (`followUpStep`) |
| `deals` | Pipeline deals: stage, value, probability |
| `import_logs` | One row per Excel import |
| `contact_lists`, `contact_list_members` | Lists of contacts |
| `activity_logs` | Assignment/owner/status changes. Written only by SQL functions and a trigger |
| `linkedin_accounts` | One per team member: daily limits and `*_today` counters |
| `linkedin_campaigns`, `linkedin_campaign_steps`, `linkedin_action_queue` | Campaigns and the queue the browser runner works through |
| `linkedin_invites` | One row per LinkedIn profile, team-wide. Written by the MCP connector |

**RPCs** (all called from [src/lib/contactLists.ts](../src/lib/contactLists.ts)):
`get_contact_lists`, `create_contact_list`, `add_contacts_to_list`, `remove_contacts_from_list`,
`assign_list_contacts` (uses `for update skip locked`, so two people can assign at once safely),
`delete_contact_list` (Admin only), `get_list_progress`.

**Triggers:** `trg_log_contact_change` (writes activity on owner/status change),
`guard_team_member_update` (role/login protection), `mark_contact_connected`.

### 6.4 Security model, in one paragraph

Access control is **Supabase Auth + RLS**. Apart from a few exceptions, any signed-in user can read
and write every CRM table. "Ownership" of contacts is only a UI filter. The exceptions:
`team_members` updates (own row or Admin), `linkedin_accounts` writes (own login),
`activity_logs` (read-only to clients) and list deletion (Admin). **Only the exact role `'Admin'` is
trusted by the database.** Anything the UI hides based on `usePermissions` is not enforced
server-side unless it appears in this list. If you need real per-user restrictions, write RLS
policies.

## 7. How the main flows work

### 7.1 Startup, auth and the "active member"

1. [main.tsx](../src/main.tsx) renders `<App/>` inside the ErrorBoundary.
2. [App.tsx](../src/App.tsx) nests providers: `Toast > Auth > Team > CRMMain`.
3. [AuthContext](../src/context/AuthContext.tsx) handles Supabase email/password sign-in and
   sign-up, and `onAuthStateChange`.
4. [TeamContext](../src/context/TeamContext.tsx) maps the login to a `team_members` row: first by
   `auth_user_id`, then by email (and links it). Otherwise it creates one. The very first member
   ever becomes Admin; everyone else becomes Sales Representative.
5. **Switch Active User** ([TeamMemberModal](../src/components/layout/TeamMemberModal.tsx)) lets
   one login act as another team member (the "persona"), protected by a PIN. This is a convenience
   feature and **not a security boundary**: RLS always follows the real login. See KNOWN_ISSUES.

### 7.2 Routing and data loading

- Routing is **hash based** with no router library: `#contacts`, `#pipeline`, `#lists/<id>`. Add a
  new page in three places: `ViewType` and `validViews` in `App.tsx`, and
  [navItems.tsx](../src/components/layout/navItems.tsx).
- Heavy views and modals are `React.lazy` loaded.
- `CRMMain` loads contacts, reminders, deals, LinkedIn invite ids and list memberships **once into
  memory** and passes them down as props.
- **Refresh pattern:** every write in `db` calls `notifyCRMEvent(...)`. That clears the whole 45 s
  read cache and dispatches a window event (`crm_contacts_updated`, `crm_deals_updated`,
  `crm_reminders_updated`, ...). `App.tsx` listens and reloads, debounced 300 ms. If you add a write
  method, call `notifyCRMEvent`, or the UI shows stale data. (Commit 7b66cab fixed exactly that bug.)
- **Contacts visibility:** a contact that is in any list is hidden from the Contacts page unless the
  active member owns it (`isListOnlyContact` in `contactLists.ts`).

### 7.3 Background jobs (browser timers in `App.tsx`)

| Job | Interval | File | Notes |
|---|---|---|---|
| Inbox sync | 5 min + on tab focus | [inboundSyncService.ts](../src/lib/inboundSyncService.ts) | Reads the newest 50 Outlook messages via Composio. Logs replies, marks bounces, stops auto follow-ups |
| Scheduled emails | 30 s | [scheduledEmailRunner.ts](../src/lib/scheduledEmailRunner.ts) | `navigator.locks` stops two tabs sending the same email |
| LinkedIn queue | 60 s | [linkedinQueueRunner.ts](../src/lib/linkedinQueueRunner.ts) | One due action per run. Claims the row `pending→processing` |

The jobs stop when nobody has the CRM open. Moving them to a server (Supabase cron + Edge Function)
is the main architectural upgrade to consider.

### 7.4 Sending email

`sendEmailDirectly` in [emailService.ts](../src/lib/emailService.ts):

1. Picks a provider. **Composio** is the default: through `/api/composio` →
   [api/composio.ts](../api/composio.ts). It uses Gmail for gmail.com senders and Outlook for the
   rest. **Resend** is used only when Composio is switched off, via the `/api/resend` rewrite in
   `vercel.json`.
2. Saves an `emails` row, logs an `email` interaction and moves the contact to `contacted`.
3. Plans the next automatic follow-up reminder, 3 days out, at most 2 steps (`planFollowUp`).

Drafts, scheduled sends, provider settings and AI keys live in **this browser's localStorage**, not
in Supabase. Each teammate configures their own browser.

### 7.5 AI drafting

`executeAICompletion` in [multiAiService.ts](../src/lib/multiAiService.ts) tries, in order:

1. The preferred provider.
2. If auto-fallback is on, every other provider that has a key.
3. The Supabase Edge Function, which uses server-side keys and checks that the caller is a team
   member.
4. Fixed sample text.

Keys come from localStorage (`crm_ai_key_<provider>`, only XOR-obfuscated) or `VITE_*` env vars.
Model ids are hard-coded in [aiConfig.ts](../src/lib/aiConfig.ts). Update them when providers
retire models.

### 7.6 LinkedIn

```
CRM page ──postMessage──> content-bridge.js ──chrome.runtime──> background.js ──fetch──> linkedin.com (Voyager)
          (linkedinExtensionBridge.ts)                     (reads li_at/JSESSIONID cookies; never sends them out)
```

- LinkedIn calls run **inside the extension**, using the user's own browser session. LinkedIn
  revokes sessions used from servers.
- The extension only answers CRM origins that the user linked from its popup, and re-checks the
  sender on every message.
- **People search** uses a pinned GraphQL `SEARCH_QUERY_ID` in `background.js`. LinkedIn rotates
  it. When search starts returning 400/404, capture the new id from linkedin.com network traffic
  and update it.
- **Shipping an extension change:**
  1. Bump `version` in `manifest.json`.
  2. Run `npm run pack:extension`.
  3. Deploy.
  4. Users download the zip again and reload it in `chrome://extensions`. There is no auto-update.
- **Daily limits:** there are four separate counters that don't share state: the extension (15/day),
  `linkedin_accounts` (campaign runner), MCP (25, counts `linkedin_invites`) and dev middleware (20).

### 7.7 Claude connector (MCP)

[api/mcp.ts](../api/mcp.ts) is a stateless JSON-RPC MCP server.

- **Auth:** it checks the Bearer token against Supabase Auth ([api/_lib/auth.ts](../api/_lib/auth.ts)).
  The login must have a `team_members` row, or it returns 403.
- **Tools:** they are in [api/_lib/mcpTools.ts](../api/_lib/mcpTools.ts) and run with the **service
  role**, so RLS does not apply. Validate inputs carefully when you add tools.
- **OAuth discovery:** `vercel.json` rewrites `/.well-known/oauth-*` to
  [api/oauth-metadata.ts](../api/oauth-metadata.ts).
- **Consent screen:** [OAuthConsentPage.tsx](../src/components/auth/OAuthConsentPage.tsx) at
  `/oauth/consent`.

Setup steps are in the [README](../README.md#claude-connector-mcp).

## 8. Roles and permissions

- `team_members.role` is free text. The UI offers Admin, Owner, Manager, Sales Lead,
  Sales Representative, Employee and Member.
- [usePermissions.ts](../src/hooks/usePermissions.ts) flags:
  - `isAdmin`: role contains admin/owner/founder, or equals ceo.
  - `isManager`: admin, or a role containing manager/lead/director/head.
  - `canManageLists`: role is exactly `'Admin'`.
- **The database trusts only `role = 'Admin'`.** So an "Owner" sees admin buttons whose actions the
  database may reject. Hooks only show and hide UI; they enforce nothing.

## 9. Testing

The repo has a TDD habit: features land with tests first (see the plan in
[docs/superpowers/plans](superpowers/plans)). Please keep it.

- **Where tests live:** `src/**/__tests__/*.test.ts`, plus
  [ErrorBoundary.test.ts](../src/components/ui/ErrorBoundary.test.ts).
- **Environment:** jsdom by default ([vitest.config.ts](../vitest.config.ts)).
- **Pure logic** (parsers, follow-up planning, bounce detection, MCP tools): plain unit tests. Copy
  [followUpSequence.test.ts](../src/lib/__tests__/followUpSequence.test.ts) or
  [mcpApi.test.ts](../src/lib/__tests__/mcpApi.test.ts).
- **Code that calls Supabase:** a small fake client. See
  [auditFixes.test.ts](../src/lib/__tests__/auditFixes.test.ts).
- **SQL migrations:** run in real Postgres in-process with PGlite. Copy
  [contactListsSql.test.ts](../src/lib/__tests__/contactListsSql.test.ts):
  1. `// @vitest-environment node` must be the first line.
  2. A prelude stubs `auth.uid()` from `current_setting('test.uid')` and creates the minimal tables.
  3. Load the real `.sql` file with `readFileSync`.
  4. Switch users with `set_config('test.uid', ...)`.
  5. Keep the 60 s `beforeAll` timeout.
- **The workflow for a bug fix:**
  1. Write a test that reproduces the bug.
  2. Watch it fail.
  3. Fix it.
  4. Watch it pass.
  5. Run `npm test` for the whole suite before you push.
- **Coverage gaps:** CI never runs migrations against a real Supabase. Only `contact_lists.sql` and
  `team_member_dedupe.sql` are tested in PGlite. React components have almost no tests.

## 10. Deploying

1. **Vercel:** build `npm run build`, output `dist`. `vercel.json` handles the SPA fallback,
   `/api/resend` and the OAuth rewrites.
2. **Env vars:** set them in Vercel (section 4). Server secrets never get a `VITE_` prefix.
3. **SQL:** run any new SQL in the Supabase SQL editor **before** deploying code that needs it.
4. **Edge Function:** run `supabase functions deploy generate-ai-draft`, then set its secrets.
5. **Extension:** if it changed, bump its version and tell users to reinstall.

## 11. Conventions

- **Data access:** UI never calls `supabase` directly for CRM tables. Go through `db`
  (`lib/supabase.ts`) or `listsDb` (`lib/contactLists.ts`), and call `notifyCRMEvent` after writes.
- **Hooks:** never call hooks conditionally (lint error, CI fails).
- **Commits:** Conventional Commits (`feat(lists): ...`, `fix(contacts): ...`) on a feature branch,
  then a PR to `main`.
- **Comments:** each file starts with a header comment. Comment the *why*, not the *what*.
- **New SQL:** new file in `supabase/` with a header (purpose, depends on, re-runnable?). Make it
  idempotent where you can (`if not exists`, `drop policy if exists`), add it to section 6.2, and
  add a PGlite test if it has functions or policies.

## 12. Where to start

1. Read [KNOWN_ISSUES.md](KNOWN_ISSUES.md). The top security items are worth fixing first.
2. Run the app locally in mock mode and click through every page.
3. Read `App.tsx` and `lib/supabase.ts` headers. Together they explain most of the app.
4. Old design notes are in `docs/superpowers/`. **They are partly out of date:** lists are now open
   to the whole team (commit 6ed1db6), and "admin" means exactly `'Admin'`.
