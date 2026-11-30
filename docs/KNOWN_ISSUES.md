# Known Issues and Tech Debt

These came from a full read-through of the code in November 2026. **None of them are fixed yet.**
Most were found by reading the code, not by reproducing them, so confirm each one with a failing
test before you fix it (see [HANDOVER.md §9](HANDOVER.md#9-testing)). Line numbers drift, so search
for the function name if a line has moved.

Priority: **P1** fix soon, **P2** real bug, **P3** cleanup.

---

## Security

| # | P | Issue | Where |
|---|---|---|---|
| S1 | P1 | **Anyone who can sign up gets full access.** Any Supabase Auth user can insert a `team_members` row and then read and write all CRM data. Turn off public sign-ups in Supabase (Authentication → Providers) or add an allow-list. | `supabase/schema.sql` team_members insert policy, `TeamContext.tsx` auto-create |
| S2 | P1 | **PIN hashes go to every browser.** `getTeamMembers` uses `select('*')`, including `pin`. The hash is SHA-256 with a fixed salt, so a 4-digit PIN breaks instantly. The persona PIN is UI-only, but don't let anyone treat it as security. Select explicit columns and move PIN checks into an RPC. | `src/lib/supabase.ts` getTeamMembers, `src/lib/authCrypto.ts` |
| S3 | P1 | **API keys in the browser.** `VITE_*_API_KEY` values ship in the bundle. UI-entered keys sit in localStorage, only XOR-obfuscated (`encryptSecret` is not encryption). Move AI and email calls behind the Edge Function / Vercel functions and rotate any key that was ever deployed. | `src/lib/aiConfig.ts`, `src/lib/authCrypto.ts`, `.env.example` |
| S4 | P2 | **Self-chosen role shows admin UI.** If `activeMember` fails to load, `usePermissions` falls back to `user_metadata.role`, which the user picked at sign-up ("Administrator" is an option). This affects the UI only; the DB still blocks. | `src/hooks/usePermissions.ts` |
| S5 | P2 | **Invite links have no token.** The UI claims "secure token", but the link is a plain prefilled sign-up URL, and the invite's role is never applied. | `src/components/team/InviteModal.tsx` |
| S6 | P2 | **Raw LinkedIn cookies are stored but never used.** LinkedInAgentModal writes `li_at` / `JSESSIONID` to localStorage. The dev `launch-browser-login` returns cookies to the page. | `LinkedInAgentModal.tsx`, `vite.config.ts` |
| S7 | P2 | **Edge Function is too open.** It allows CORS `*` and puts the Gemini key in the URL query, where it can be logged. | `supabase/functions/generate-ai-draft/index.ts` |
| S8 | P3 | **Dev proxies have no auth.** The dev `/api/composio` proxy and `/api/linkedin/*` middleware have no login check (dev only). | `vite.config.ts` |
| S9 | P3 | **Fake social login buttons.** Facebook/Google/Apple only show a toast. | `LoginPage.tsx` |
| S10 | P3 | **Dead policy branches.** The `auth.role()='service_role'` branches never match. | `supabase/security_hardening.sql` |

## Database / migrations

| # | P | Issue | Where |
|---|---|---|---|
| D1 | P2 | **Deleting a list deletes shared contacts.** `delete_contact_list(p_delete_contacts => true)` also deletes contacts that belong to another list. | `supabase/contact_lists.sql` |
| D2 | P2 | **Dangerous superseded file.** `persona_pin_and_rls.sql` re-opens tightened policies if it is run after hardening, and README used to suggest reviewing/running it. | `supabase/persona_pin_and_rls.sql` |
| D3 | P2 | **Files can't be re-run.** `schema.sql`, `security_hardening.sql` and `linkedin_agent_schema.sql` fail with "policy already exists". Add `drop policy if exists`. | those files |
| D4 | P2 | **Dedupe can fail.** `team_member_dedupe.sql` fails if both duplicate rows own a `linkedin_accounts` row (unique `team_member_id`). | `supabase/team_member_dedupe.sql` |
| D5 | P3 | **Hard-coded status list.** `linkedin_connected.sql` hard-codes the full contact status list in a check constraint, so a new status must be added there too. | `supabase/linkedin_connected.sql` |
| D6 | P3 | **Overlapping files.** `emails_inbound_and_indexes.sql` and `audit_fixes.sql` §2b make the same changes. | both |
| D7 | P3 | **Lists RLS too loose.** Any member can update any column of a list. | `supabase/contact_lists.sql` |
| D8 | P3 | **No actor on MCP activity.** Activity written via MCP / service role has `actor_id = null`. | `current_member_id()` in `contact_lists.sql` |

## Bugs

| # | P | Issue | Where |
|---|---|---|---|
| B1 | P2 | **Contact sort reversed.** Sorting by name, company or status is reversed: "asc" gives Z-A. | `ContactList.tsx` sort |
| B2 | P2 | **Wrong deals in "Shared with Me".** The deals tab shows deals you own. | `PipelineView.tsx` |
| B3 | P2 | **Close date overwritten.** `actual_close_date` is reset to today on every save of a won/lost deal. | `DealModal.tsx` |
| B4 | P2 | **Team replies show in the Inbox.** Any email whose subject starts with "Re:" is treated as inbound, including the team's own replies. | `InboxView.tsx` |
| B5 | P2 | **Unknown repliers become qualified contacts.** Inbox sync turns any unknown sender into a `qualified` contact. Two users syncing at once can save the same reply twice. | `inboundSyncService.ts` |
| B6 | P2 | **Campaign "View" duplicates.** CampaignBuilderModal "View" never loads the campaign, so Save creates a duplicate. | `CampaignBuilderModal.tsx` |
| B7 | P2 | **Campaign schedule ignored.** `launchCampaign` ignores `working_days`, `working_hours_end` and `end_date`, and campaigns are never marked `completed`. | `linkedinService.ts` |
| B8 | P2 | **Stuck queue rows.** Queue rows stuck in `processing`, for example when a tab closes mid-run, are never retried. | `linkedinQueueRunner.ts` |
| B9 | P2 | **Reconnecting resets the limit.** `connectLinkedInCookie` resets the `*_today` counters to 0. | `linkedinService.ts` |
| B10 | P2 | **Untracked invites.** Agent/Composer invites are not written to `linkedin_invites`, so MCP dedupe and the Sent Invites tab miss them. | `linkedinAutomationService.ts` |
| B11 | P2 | **Invite can reach the wrong person.** With no profile URL, the target is guessed from the contact's name, and any 400 retries as a blank invite. | `linkedinAutomationService.ts` |
| B12 | P2 | **Attachments fail on the default sender.** With Composio (the default), bulk email with attachments fails, and the fallbacks drop attachments. | `emailService.ts`, `BulkEmailModal.tsx` |
| B13 | P3 | **Sender always null.** `sender` on emails is always null with Supabase (it reads a localStorage key filled only in local mode). | `supabase.ts` |
| B14 | P3 | **Dashboard undercounts.** "Emails last week" only fetches 7 days. | `supabase.ts` dashboard stats |
| B15 | P3 | **1000-row cap.** `countInboundEmails`, `getAllInboundInteractions` and `getInteractions` are not paginated. | `supabase.ts` |
| B16 | P3 | **Composer auto-save is one step behind.** The debounced auto-save uses stale state, so a subject or attachment set by AI/template is saved one step late. | `EmailComposerModal.tsx` |
| B17 | P3 | **Wrong assign message.** "N already had an owner" is shown, but the RPC overwrites owners anyway. | `ListDetailView.tsx` |
| B18 | P3 | **Follow-up clock resets on any edit.** "Follow-up due" uses `updated_at`, so any edit restarts the 3-day clock. | `ContactList.tsx` |
| B19 | P3 | **Duplicates import as new contacts.** Ticked duplicate rows in an import are inserted as new contacts. There is no merge. | `ExcelImportModal.tsx` |
| B20 | P3 | **Stale counts.** Toggling a reminder or saving a deal inside the contact panel doesn't refresh App counts. | `ContactDetailModal.tsx` |
| B21 | P3 | **Silent failure.** `addCompany` saves to localStorage when the Supabase insert fails, so it looks saved but isn't. | `supabase.ts` |
| B22 | P3 | **Modal stacking.** With stacked modals, one Escape closes all of them, and closing any one re-enables page scroll. | `ui/Modal.tsx` |
| B23 | P3 | **Edge Function and OpenRouter.** The Edge Function accepts `openrouter` but has no code for it, so it returns an empty draft. | `generate-ai-draft/index.ts` |
| B24 | P3 | **Analytics count stuck at 0.** `totalMessagesSent` is hard-coded to 0. | `linkedinService.ts` |
| B25 | P3 | **Plain PIN in memory.** After a PIN change, the in-memory `activeMember.pin` holds the plain PIN, not the hash. | `TeamMemberModal.tsx` |
| B26 | P3 | **Login status is wrong.** Logging an email without sending it (`logOnly`) records status `failed`. | `emailService.ts` |

## Tech debt

- **Hard-coded personal identity. Replace before anyone else uses the app.** "Uday Raj" and
  "Ingversions Digital" appear in email templates and signatures, AI prompts, the fallback AI text
  and the default service profile. A personal Gmail is the default test recipient. Places:
  `BulkEmailModal.tsx`, `EmailComposerModal.tsx`, `EmailSettingsModal.tsx`,
  `serviceProfile.ts`, `aiBulkEmailGenerator.ts`, `multiAiService.ts`. Move these into settings.
- **Mixed branding.** The app is called "InsideBox", "Team CRM" and "Nexus CRM" in different places.
- **Background jobs only run while a tab is open.** Move inbox sync, scheduled sends and the
  LinkedIn queue to Supabase cron + Edge Functions.
- **Everything loads into memory.** All contacts load on every refresh (`App.tsx`), which will slow
  down as data grows. Add server-side paging and filtering.
- **Settings are per-browser.** Drafts, AI keys, email settings and the service profile live in
  localStorage, so they don't follow the user to another browser or machine.
- **Admin is defined twice.** The client (`usePermissions`, substring match) and the DB (exactly
  `'Admin'`) disagree. Pick one definition.
- **Oversized components.** These should be split: `ContactList.tsx` (~1.7k lines, three
  near-identical row renderers), `LinkedInAgentModal.tsx` (~1.9k), `BulkEmailModal.tsx`,
  `RemindersDashboard.tsx`, `EmailComposerModal.tsx`, `PipelineView.tsx`, `AISettingsModal.tsx`.
- **Duplicated code:** status labels and colours (3 places), deal stage labels (3 places),
  `getCompanyUrl` (2 places), and the email editor toolbar (2 modals).
- **Deprecated editor API.** The email editors use `document.execCommand`.
- **Lazy loading defeated.** `BulkEmailModal` imports `EmailComposerModal` only for
  `SCHEDULE_PRESETS`, which pulls the composer chunk in with it.
- **Circular import.** `supabase.ts` ↔ `emailService.ts`. It works only because neither uses the
  other at load time.
- **Stale model ids.** AI model ids in `aiConfig.ts` are hard-coded and some are likely retired.
- **LinkedIn search id rotates.** The search `SEARCH_QUERY_ID` in the extension changes and needs
  manual updates.
- **Four LinkedIn daily limits** that disagree: 15, 20, 25 and per-account.
- **Dead code:** `verifyEmailCredentials`, `verifyUserPassword` (+ `VITE_WORKSPACE_PASSWORD`),
  `getAllConfiguredProviders`, `hasAnyAIKeyConfigured`, dev `/api/linkedin/{quota,invite,search,verify}`,
  the `expired` LinkedIn status, `get_current_team_member_id()` SQL, and
  `linkedin_agent_schema.sql`.
- **One ErrorBoundary.** Any view crash blanks the whole app. Add per-view boundaries.
- **Thin test coverage.** React components and most SQL files have no tests.
- **Stale design docs.** `docs/superpowers/` describes the old admin-only lists design.
