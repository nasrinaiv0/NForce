# NForce Development Progress Log

This log records meaningful project progress. Update it in the same pull request as each implementation or architecture change. See [Development Progress & Documentation Policy](./DEVELOPMENT_PROGRESS_POLICY.md).

## 2026-11-02 — Enterprise workforce architecture baseline

- **PR:** [#1 — Enterprise workforce architecture and mandatory progress tracking](https://github.com/nasrinaiv0/NForce/pull/1)
- **Phase/module:** Product architecture and delivery governance.
- **Status:** Architecture proposed; no application features implemented by this documentation change.
- **Summary:** Established a proposed enterprise workforce platform architecture covering multi-tenant organization structure, role-aware workspaces, RBAC + ABAC, tenant isolation, attendance, shifts, timesheets, leave/day-off requests, Work Center, HR, payroll integration, CRM, operations, analytics, automation, security, accessibility, motion and delivery phases.
- **Files/systems affected:** `README.md`, `docs/architecture/enterprise-workforce-platform.md`, `docs/DEVELOPMENT_PROGRESS_POLICY.md`, `docs/PROGRESS_LOG.md`, `.github/pull_request_template.md`.
- **Validation performed:** Documentation content authored and submitted for review. Application tests, type checks, security scans, builds, database migrations and deployment checks have **not** been run as part of this documentation-only change.
- **Security/data implications:** The proposed design requires server-side authorization, tenant-aware queries, PostgreSQL RLS, protected audit records, private document storage and cross-tenant access tests. These are design requirements, not verified implementation claims.
- **Known gaps/blockers:** Repository application structure and current implementation have not yet been audited. Product scope, target payroll jurisdictions, integrations, data-retention policies, and initial release scope need confirmation. No application code or production configuration was changed.
- **Next steps:** Review and approve the architecture; inspect the repository; agree Phase 1 acceptance criteria; implement tenant and authorization foundations; add tests and update this log in every meaningful implementation PR.

## 2026-11-23 — Phase 1 foundation: mobile app, domain core and database security

- **PR:** Not yet opened (branch `claude/vigilant-maxwell-mkbi61`).
- **Phase/module:** Phase 1 Foundation, with a Phase 2 workforce-core preview (attendance, schedule, timesheets, time off, approvals, Work Center).
- **Status:** Implemented. Unit-, SQL- and render-verified as listed below. Not verified on physical devices or simulators.
- **Summary:**
  - npm-workspaces monorepo with CI (`.github/workflows/ci.yml`).
  - `@nforce/core`: permission catalog and least-privilege role templates; `authorize()` with tenant, membership, scope, sensitive-data, locked-record and separation-of-duties checks plus time-boxed delegations; immutable attendance replay with idempotency, overnight shifts and exceptions; timesheet state machine with audited post-lock adjustments; leave vs day-off evaluation; task bucketing; DST-safe time utilities; permission-driven workspace composition.
  - `apps/mobile` (Expo SDK 58, React Native 0.88, Expo Router): native tab bar (iOS UITabBar / Android M3 NavigationBar), native stacks with iOS large titles, a dual iOS/Material 3 design system, light/dark mode, haptics, and en/fil/es localization. Screens: Home (role-aware widgets), Work, Clock, Schedule, More, Approvals, Timesheet, Time off, New task sheet, Request time-off modal with range calendar and live policy preview. Includes a branded icon set.
  - In-memory backend implementing the `NForceApi` contract through `@nforce/core` rules (switchable demo personas).
  - `supabase/migrations/20261123000000_foundation.sql`: organizations, departments, teams, memberships, permissions, roles, grants, delegations, attendance events, audit events. Composite same-tenant FKs, RLS on every table, immutable attendance/audit, idempotent `record_attendance_event()` RPC, and a seed generated from core.
  - Docs: mobile architecture, ADRs 001–005, award-readiness guide, architecture implementation map, README.
- **Files/systems affected:** `package.json`, `package-lock.json`, `.gitignore`, `.github/workflows/ci.yml`, `apps/mobile/**`, `packages/core/**`, `supabase/**`, `scripts/test-db.sh`, `README.md`, `docs/**`.
- **Validation performed (all run in the development container on 2026-11-23):**
  - `npm run typecheck` (core + mobile, strict) — passed, 0 errors.
  - `npm run lint` (Expo ESLint config incl. React Compiler rules, `--max-warnings 0`) — passed.
  - `npx vitest run --coverage` in `packages/core` — 56 tests passed; coverage 100% lines, ~99% statements, ~91% branches (thresholds 90/90/85/90 enforced).
  - `npx vitest run` in `apps/mobile` — 14 tests passed (translation parity/placeholders, Intl formatting, mock API rule enforcement).
  - `./scripts/test-db.sh` on PostgreSQL 16.15 — migration applied, 21 SQL security assertions passed (tenant isolation, scope-aware RLS, idempotent/validated clocking, immutability, delegation windows, anonymous denial).
  - `npx expo export --platform web` — production bundle built. It was rendered with Playwright at 393×852 in iOS and Android flavors, light and dark, for 9 screens, with no page or console errors. A scripted browser smoke test passed: start/end break updates status and activity; approving removes the request (5 → 4); switching to the Staff persona hides the Approvals module; switching to Filipino relabels the tabs.
  - **Not run:** iOS/Android simulators or devices, `expo-doctor` (network access to Expo services was unavailable), E2E tests, Supabase-hosted deployment.
- **Security/data/accessibility/performance implications:** Server-side enforcement is designed in (RLS + SECURITY DEFINER RPC with fixed `search_path`). The client never sets attendance timestamps. Accessibility labels/roles/states, font scaling, reduced motion and 44/48-pt targets are implemented, but there has been no assistive-technology audit on devices yet. React Compiler, native-driver animations and route code-splitting are enabled, but no on-device performance measurement yet.
- **Known gaps/blockers:** No authentication or live Supabase client (mock backend only). Timesheet/leave/approval SQL tables are not yet created. No offline outbox. No push notifications. People/Payroll/CRM/Reports/Admin screens are placeholders. The `supabase/tests` SQL is plain SQL run via `scripts/test-db.sh`, not pgTAP. Open decisions from architecture §16 still apply.
- **Next steps:** Supabase project + auth (Phase 1 completion); implement `NForceApi` over Supabase; Phase 2 SQL for timesheets/leave/approvals with RLS tests; offline clock outbox; Maestro E2E on both platforms; device accessibility audit; EAS build profiles.

## 2026-11-23 — Phase 2: hierarchy, approvals, pay categories, lists, desktop mode, customization, brand

- **PR / issue:** Not yet opened (branch `claude/vigilant-maxwell-mkbi61`).
- **Phase/module:** Phase 2 workforce core (attendance, timesheets, approvals, pay classification), app shell (desktop), design system (customization, brand).
- **Status:** Implemented. Unit-, SQL- and render-verified as listed below. Not verified on physical devices.
- **Summary:**
  - **Hierarchy & access:** reporting lines (`reports_to`, cycle-free, same tenant). Direct and indirect reports are team scope. Looking *up* the line requires organization scope, so managers can't see their own manager's data. The Team module is visible only with person-level attendance scope (supervisor: their line; manager: department; executive: aggregates only). HR views time off but no longer approves it; executives finalize managers' own requests (role templates re-synced via migration 2).
  - **Hierarchical approvals:** leave, day off, overtime, timesheet and correction requests route supervisor review → manager final approval. Managers can approve at any stage (review marked skipped), returns need a reason, and nobody approves their own request. Final decisions update balances, roster, timesheet status, approved OT and correction events, and are validated before commit. Implemented in `@nforce/core` `approvals/chain.ts`, SQL `submit_request` / `decide_request` with RLS, and the app.
  - **Pay categories:** classification into regular, OT, night differential (22:00–06:00), rest day, special non-working day, regular holiday and all combinations, with payroll codes and PH default multipliers (OT 125%, RD/SH 130%, RD OT 169%, SH on RD 150%, RH 200%, RH on RD 260%, ND +10%). Minimum OT block (default 30 min; shorter time is excess, not OT); per-day OT authorization against approved OT requests; holiday calendar table; "File OT" flow.
  - **Sorting, filtering, search:** shared `@nforce/core` `collections/query.ts` (stable locale-aware sort with missing values last; accent-insensitive multi-term search; facet counts), used by Approvals, Team, Work and Time off. The desktop Team view has sortable table headers.
  - **Desktop mode:** M3 window size classes; sidebar (expanded or icon rail) on web and large Android screens, with the native iPad sidebar; centered max-width content; two-column Home, Timesheet and Time off; card-grid Approvals; Team data table.
  - **Customization:** theme, 9 accent colors (default NForce teal with the logo's teal→navy gradient), density, platform look, sidebar style, Home layout (reorder and show/hide widgets, permission-safe). Preferences are schema-validated (storage key v2).
  - **Brand:** the user-supplied NForce logo is used for the app icon, Android adaptive icon (foreground, background, monochrome), splash, favicon and sidebar mark.
  - Localized en/fil/es for all new UI. Docs: mobile architecture §11–12, ADR-006/007, implementation map, README screenshots.
- **Files/systems affected:** `packages/core/src/{access,approvals,pay,collections,timesheet,workspace}`, `packages/core/test/*`, `supabase/migrations/20261124000000_hierarchy_approvals.sql`, `supabase/tests/hierarchy_approvals.test.sql`, `apps/mobile/src/**` (new: Team, Customize, Request overtime, Sidebar, ListToolbar, DataTable, PayBreakdown, accents/color), `apps/mobile/assets/**`, `docs/**`, `README.md`.
- **Validation performed (2026-11-23, development container):**
  - `npm run typecheck`: passed. `npm run lint` (`--max-warnings 0`): passed.
  - `packages/core` `vitest run --coverage`: **100 tests passed**; lines 99.8%, statements 98.8%, branches 91.8%, functions 96.9%. Includes hand-checked premium multipliers, overnight ND, OT into the night window, rest day/holiday, split shifts, DST fall-back, minimum OT block, approval routing/override/self-approval, upward-visibility denial, and SQL↔core role-seed parity.
  - `apps/mobile` `vitest run`: **61 tests passed**, including WCAG AA contrast for all 36 accent × flavor × scheme combinations, home-layout resolution, and the mock API hierarchy, approvals, OT, timesheet and correction flows.
  - `./scripts/test-db.sh` on PostgreSQL 16.15: both migrations applied; **42 SQL security assertions passed** (21 foundation + 21 hierarchy/approvals). During development these tests caught and drove fixes for RLS policy recursion between the approval tables, upward visibility through department scope, and a timesheet approval silently denied for lack of hierarchy context.
  - `npx expo export --platform web`: built. Playwright rendered 16 screens (phone iOS/Android, light/dark; desktop 1440×900) with no page or console errors. A scripted desktop flow passed: manager final approval (10 → 9 pending), Overtime filter (2 results), Team sort by weekly hours, accent and sidebar persistence.
  - **Not run:** iOS/Android simulators or devices, `expo-doctor` (Expo services unreachable), Supabase-hosted deployment, assistive-technology audit on devices.
- **Security/data/accessibility/performance implications:** Approval decisions and request creation are server-side RPCs with RLS. Requests and steps are read via a SECURITY DEFINER visibility check (avoids policy recursion), and all decisions are audited. Accent palettes are contrast-tested. Pay rules are PH defaults and **must be validated by payroll/legal professionals**.
- **Known gaps/blockers:** Pay outputs are hours × multipliers, not money or statutory contributions. Shifts are attributed to their start date (other attribution rules not yet configurable). Timesheet and leave-balance SQL tables are not yet created. Auth and the Supabase client are still mock. The logo source is a 451×484 JPEG, so a vector or high-res original is needed for store assets. Holiday list includes only statutory dates fixed by law (proclaimed dates must be added per year).
- **Next steps:** Supabase client + auth; timesheet and balance tables with RLS; payroll export using pay lines; configurable shift attribution and holiday-on-holiday rules; device QA and accessibility audit; EAS builds.

## 2026-11-23 — High-resolution logo and brand asset pipeline

- **PR / issue:** Not yet opened (branch `claude/vigilant-maxwell-mkbi61`).
- **Phase/module:** Brand / design system.
- **Status:** Implemented and render-verified.
- **Summary:** Replaced the 451 px logo with the 2048 px master supplied by the product owner (`design/brand/nforce-logo-master.jpg`). Added `scripts/generate-brand-assets.py`, which regenerates the iOS icon, Android adaptive icon (foreground, background and monochrome), splash, favicon and in-app logo. **Correction to the previous entry:** the earlier assets removed the background with a flood fill, which leaked through the opening where the N's leg meets the cube's edge and left the N transparent in the splash, Android foreground and sidebar logo. The pipeline now cuts along the cube silhouette (convex hull, 4× supersampled), so the N is solid white. The brand gradient and `nforce` accent now match the logo exactly (#3B929C → #1E385B). The Android adaptive-icon background and splash backgrounds were updated in `app.json`. README screenshots were refreshed.
- **Files/systems affected:** `apps/mobile/assets/**`, `apps/mobile/app.json`, `apps/mobile/src/design/accents.ts`, `scripts/generate-brand-assets.py`, `design/brand/nforce-logo-master.jpg`, `docs/architecture/mobile-app.md`, `docs/screenshots/*`.
- **Validation performed:** Generated assets inspected visually on white and dark backgrounds (N solid, clean edges). `npx tsc --noEmit` and `npx eslint . --max-warnings 0` passed. `npx vitest run test/customization.test.ts` passed (38 tests, including WCAG AA contrast for the updated brand accent across all flavors and schemes). The web bundle was rebuilt and 20 screens rendered with Playwright with no page errors.
- **Known gaps:** The master is a JPEG; a vector (SVG/PDF) original is still preferred for print and store marketing. Not checked on physical devices or launchers.
- **Next steps:** Add the vector master when available and re-run the generator.

## 2026-11-23 — Sorting and custom filtering on every list

- **PR / issue:** #2.
- **Status:** Implemented and tested.
- **Summary:**
  - New shared filter model in `@nforce/core` (`collections/conditions.ts`). Operators depend on the column type (text, number, hours, percent, date, choice, yes/no), conditions can match all or any, incomplete conditions are ignored, and any column can be the sort key (choices sort in their natural order, such as urgent → low).
  - New `ListControls` / `useListView` UI: search, quick filter with counts, sort menu, a filter builder sheet, removable condition chips, and a saved view per list.
  - Tables sort by tapping column headers. Timesheet totals follow the visible rows when filtered.
  - Applied to every list: approvals, my requests, team, people, Work Center, attendance (people, exceptions, by team), executive team comparison, payroll, administration (members, audit, holidays, permission matrix), CRM (KPIs follow the filters), notifications, timesheet days, schedule week and team roster, and profile direct reports and leave history. CRM, notifications, timesheet, schedule, profile and the permission matrix had no sorting or filtering before.
  - Removed the old combined toolbar component.
- **Validation performed (2026-11-23):**
  - `npm run typecheck` and `npm run lint` passed.
  - Core **159 tests** passed (12 new for conditions and sorting; branch coverage 91.2%).
  - App **151 tests** passed. 5 new tests run every list's fields against real demo data: every field sorts both ways, every operator runs, data values match, and every choice value is offered.
  - In Chromium, on the team list, two custom conditions ("This week ≥ 8h", "Role is any of Staff") filtered 11 people to 6, showed as chips, and survived a page reload. Tapping the "Worked" header sorted the timesheet. No page errors.
- **Found by tests:** "is not" was missing for hour (duration) columns; added.

## 2026-11-23 — Live mode: Supabase Auth, workspaces and the live data client

- **PR / issue:** #2.
- **Status:** Implemented and tested against a simulated Supabase client. **Not yet verified against the hosted project**: access is still pending, and the database migrations are not applied there.
- **Summary:**
  - Sign in, create account (with email confirmation), password reset and sign out with Supabase Auth.
  - Workspace setup for new accounts; workspace switcher under More → Account; demo still one tap away.
  - Live data client (`liveDataset.ts`, `liveApi.ts`). Database rows are paged and mapped into the same snapshot the demo backend uses, so every screen works unchanged. Writes go through the database functions with matching arguments, and database errors map to app error codes.
  - The demo backend can now compute from a supplied dataset; demo behavior is unchanged (all earlier tests pass).
  - Leave types now come from the API. Adding an employee in live mode asks for their NForce account email.
  - Configuration through `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_KEY` (`apps/mobile/.env.example`). Without them, the app runs the demo.
- **Bugs found and fixed during this work:**
  - The guarded home route rendered a blank page on first load instead of redirecting to sign-in. Fixed with an explicit redirect.
  - The More screen looped forever in demo mode: a selector returned a new empty array on each read (React error #185). Fixed.
- **Validation performed (2026-11-23):**
  - `npm run typecheck` and `npm run lint` passed.
  - Core 147 tests passed; app **146 tests** passed (14 new live-client tests covering row mapping, error mapping, 2,500-row paging, and the arguments of every write).
  - `./scripts/test-db.sh`: 162 SQL assertions passed.
  - The web build with live configuration redirected to sign-in, switched to the demo, and showed the account entry on More, with no page errors. The build without configuration still runs the demo.
  - Expo's online dependency check could not reach Expo's servers; the offline check reports dependencies up to date.
- **Blockers:** The Supabase token saved for `api.supabase.com` is rejected ("JWT could not be decoded"), and the Supabase connector's account cannot see project `jnhvceaotcphzvmwptdf`. Running a local Supabase stand-in (downloaded PostgREST/GoTrue binaries) was not permitted in this session.
- **Next steps:** With access, apply migrations 1–6 to the project, read the publishable key, set it in Vercel, then verify sign-up → workspace → clock in → request → approval end to end.

## 2026-11-23 — Timesheet table, schedule views, employee profile, live-app database layer

- **PR / issue:** #2.
- **Status:** Implemented. UI, backend and SQL tested. Not yet connected to the Supabase project (see Blockers).
- **Summary:**
  - **Timesheet** is now a table: in/out, breaks, worked, regular, OT and approved OT, night differential, paid-hour equivalent, and a totals row. Days with unfiled overtime are highlighted and offer "File OT".
  - **Schedule** now has three views:
    - Day: the existing detail view.
    - Week: a table of your own week. People who can see others' schedules can switch to a team roster (people × days, with leave and holidays).
    - Month: a calendar.
    - New `teamSchedule` endpoint, limited to people the viewer may see.
  - **Employee profile** redesigned. On desktop, profile and details are on the left, detailed information on the right, direct reports below. New employee information, each part behind its own access rule:
    - leave credits (available, used, pending) and recent leave requests;
    - 30-day attendance and overtime this month;
    - confidential employment details, personal and emergency contact, and masked government IDs (person, HR and owners only).
  - **Migration 6 (`20261128000000_live_app_backend.sql`)** adds what the live app needs:
    - sign-up profiles, and `create_organization` (the creator becomes owner; leave types, balances and Philippine holidays are seeded);
    - `add_member_by_email`, `update_member_details`, and per-member work patterns with `set_member_schedule`;
    - Work Center tasks with row-level security;
    - `my_workspaces` and `org_directory`;
    - approved corrections now write the corrected clock-out.
- **Also fixed:** a test bug where "anonymous" SQL checks still carried the previous user's ID.
- **Validation performed (2026-11-23):**
  - `npm run typecheck` and `npm run lint` passed.
  - Core **147 tests** passed; app **132 tests** passed (7 new profile-access tests).
  - `./scripts/test-db.sh` on PostgreSQL 16.15 applied 6 migrations; **162 SQL assertions** passed (31 new).
  - Timesheet, schedule (week, roster, month) and profile screens rendered in Chromium at desktop and phone sizes with no page errors.
- **Blockers:** Supabase project `jnhvceaotcphzvmwptdf` is not visible to the connected Supabase account. The access token saved for the Management API is rejected ("JWT could not be decoded"), so it is not a valid personal access token. Migrations are not applied there yet, and the app is not yet wired to it.
- **Next steps:** With a valid token or connector access: apply migrations 1–6 to the project, read its publishable key, add Supabase Auth sign-in and the live data client, and verify end to end.

## 2026-11-23 — Hierarchy and organization access hardening

- **PR / issue:** #2.
- **Phase/module:** Access model (all modules).
- **Status:** Implemented. Unit-, SQL- and render-verified. Not verified on devices.
- **Audit findings, now fixed:**
  1. Executives could approve time off and timesheets for anyone in the organization, and could not approve their own managers' attendance corrections (those got stuck). Approvals are now scoped to their reporting line, including corrections.
  2. The database accepted a decision from anyone named on a step, even after they lost approval rights. `decide_request` now re-checks the permission.
  3. Requests stayed with approvers who had been offboarded, moved or demoted. Pending requests are now re-routed after every organization change. A departed person's own pending requests are cancelled.
  4. The owner (top of the organization) could not file requests. These now route to another owner; a sole owner gets a clear explanation.
  5. HR could demote executives and managers (removing access HR doesn't hold) and could act on owners. Role changes now require holding both the current and the new role's access. Only owners manage owners.
  6. There was no database function to change a reporting line or department. Added `update_member`: same organization, active manager, no loops, no self-changes.
  7. An offboarded person kept access in the demo backend. Their membership now ends and every endpoint refuses them.
  8. The home team summary showed organization-wide counts to supervisors with no reports. Now only roles with organization-wide team reports get those counts.
  9. Correction requests were visible with `timesheet.view` in SQL but `attendance.view` in the app. SQL now uses `attendance.view`.
  10. Screens offered Edit/Offboard based on global capabilities. Each profile now carries the viewer's exact rights for that person.
- **Also fixed:** A SQL reporting test failed after 16:00 UTC because it used the server date instead of the organization's local date (Manila).
- **Validation performed (2026-11-23):**
  - `npm run typecheck` and `npm run lint` passed.
  - Core **147 tests** passed (lines 99.8%, branches 91.7%). These include exhaustive checks over a 12-person organization: every approver of every person is authorized for every request kind, nobody outside a person's reporting line (other than owners) can approve for them, and nobody can approve for themselves.
  - App **125 tests** passed, including all 9 personas through the real endpoints.
  - `./scripts/test-db.sh` on PostgreSQL 16.15 applied 5 migrations; **131 SQL assertions** passed (43 new).
  - Web build rendered in Chromium for HR, Owner, Manager and Executive with no page errors.
- **Known gaps:** Same as the previous entry (no real auth/Supabase client, in-memory demo data, not device-tested). The demo has one owner, so the owner persona sees a "nobody can approve your requests" message until a second owner is added.

## 2026-11-23 — Vercel web deployment configuration

- **PR / issue:** #2.
- **Status:** Implemented and verified locally. Not yet verified on Vercel at the time of writing.
- **Summary:** Vercel deployments returned 404 because the project had no framework or build settings. It published the repository root, which has no `index.html` (the build log shows no install and an 84 ms "build"). Added `vercel.json`: `npm ci`, `npm run build:web` (Expo web export of `apps/mobile`), output `apps/mobile/dist`, a fallback to `index.html` so deep links work in the single-page app, and long-lived caching for hashed bundles.
- **Validation performed:** `npm run build:web` exported `apps/mobile/dist`. Served it with an index fallback; `/` and `/more/attendance` rendered in Chromium with no page errors.
- **Known gaps:** The production domain deploys from `main`, so it shows the app only after PR #2 is merged. Preview URLs are behind Vercel authentication (the project's deployment protection setting).

## 2026-11-23 — Attendance & executive reports, all planned modules, owner access model, compact desktop Home

- **PR / issue:** Not yet opened (branch `claude/vigilant-maxwell-mkbi61`).
- **Phase/module:** Phases 3–6 (Work Center/Operations reporting, HR & Payroll, CRM, enterprise analytics/admin) and the access model.
- **Status:** Implemented. Unit-, SQL- and render-verified. Not verified on devices.
- **Summary:**
  - **Attendance for all** (self/team/org) and an **executive report** (KPIs with deltas, trends, labor mix, team comparison, approval SLA, leave utilization, payroll readiness, risks, CSV). Core: `reports/attendance.ts`, `reports/approvals.ts`, `export/csv.ts` (formula-injection safe). The demo backend now has 9 weeks of history.
  - **Modules replacing placeholders:** People (directory, profiles, confidential fields for self/HR only), Payroll (register by pay code with approved-OT-only payment, blockers, CSV, lock), Administration (permission matrix, members, audit log, holidays, pay rules), CRM (pipeline, weighted forecast), Notifications inbox, plus a notification bell.
  - **Access model v2:** Organization **Owner** with every permission and approval override; distinct HR, Payroll, Operations and IT admin templates; role assignment without privilege escalation; add/edit/offboard employees with report reassignment and last-owner protection. New demo person: Sofia Reyes (Owner).
  - **Desktop Home** redone as one compact, professional column (header + quick actions, summary strip, dense panels in the user's order).
  - **SQL:** migration 3 adds timesheets (immutable once locked), the leave ledger and balance view, payroll periods and the lock RPC, trigger-written notifications, CRM tables with the `move_deal` rules, and the aggregate-only `report_attendance_summary` (groups under 3 folded). Migration 4 adds the owner role and new permissions (role templates re-synced), request payload validation, the owner override in `decide_request`, and `assign_role` / `add_member` / `offboard_member`.
- **Corrections found by tests during this work:** leave requests without a leave type or day count could be submitted and could not post to the ledger, so payload validation was added in SQL. A local-variable shadowing bug in the backend report functions was fixed. Demo absences were too rare to be realistic (attendance showed 100%), so their frequency was tuned.
- **Validation performed (2026-11-23):** `npm run typecheck` passed; `npm run lint` passed (0 warnings); core **120 tests** passed (lines 99.8%, statements 99.0%, branches 91.9%, functions 98.0%); app **80 tests** passed; `./scripts/test-db.sh` on PostgreSQL 16.15 applied all 4 migrations and **88 SQL assertions** passed; the web bundle was built, 15 new screens were rendered with Playwright with no page errors, and scripted flows passed (owner final approval 11 → 10; HR offered only Staff/HR roles, added an employee, offboarded an employee; HR has no Payroll/Approvals navigation).
- **Known gaps:** Authentication and the Supabase client are still mock. No CRM editing UI. Employee invitations do not send email. Not tested on devices. Pay rules must be validated by payroll/legal.
- **Next steps:** Supabase client + auth; invitation flow; CRM editing for a sales role; device QA and accessibility audit; EAS builds.

## Future entry template

Copy and complete for each meaningful change:

### YYYY-MM-DD — Short change title

- **PR / issue:**
- **Phase/module:**
- **Status:** Planned / In Progress / Implemented / Verified / Blocked
- **Summary:**
- **Files/systems affected:**
- **Validation performed:** List commands/checks actually run and exact outcomes.
- **Security/data/accessibility/performance implications:**
- **Known gaps/blockers:**
- **Next steps:**

## 2026-11-24 — P0 staging safety containment

- **Status:** Implemented for review; exact-head CI and isolated hosted acceptance pending. No remote migration, production configuration or merge authorized.
- **Scope:** Preserve demo; contain unverified live accounting writes and tighten credential/session handling, client mode selection and hosting headers. This is a safety gate, not payroll certification.
- **Validation plan:** Run existing CI, SQL denial assertions, browser and device acceptance with fictional tenants. Native secure persistence, historical roster/pay policy, server reconciliation, branch protection and independent review remain release gates. See [P0 acceptance plan](release/p0-acceptance.md).

- **CI iteration:** initial head `4c49eda9` applied the disposable migrations but failed the SQL test parser at workforce_access.test.sql:93. Corrected dollar-quoted test delimiters. Replacement-head CI pending; no remote SQL.

## 2026-11-24 — P0.2 private accounting candidate

- **Status:** Implementation staged; exact-head validation pending. Based on PR #3 7ce31805b417284da51815f36b0fdb56a1063c44. No production change or remote SQL.
- **Scope:** Sealed historical roster manifest, server punch replay and OT reconciliation, private timesheet submission via existing approval chain, atomic payroll lock with immutable evidence; retain public release gates. See [P0.2 design and acceptance](release/p0-2-accounting.md).
- **Validation plan:** Disposable SQL fixture and all existing CI, preview build, independent accounting/security review. Known gaps: authoritative roster import/lifecycle, premium pay codes, correction/adjustment policy, native acceptance and contention tests.

## 2026-11-24 — P0.3 historical workforce and payroll policy candidate

- Parent PR #4 exact head 0384bfa8372ae5934536f55c65b3987bc2286d72: CI and Vercel passed. Candidate private only; existing public release gate unchanged.
- Prepared append-only history, sealed weekly roster automation, premium classification, dual-control adjustment ledger and independent-connection lock regression. Documented design, limitations and acceptance before committing in [P0.3 release notes](release/p0-3-workforce-payroll.md).
- Validation: exact-head SQL/CI and Vercel pending; no local PostgreSQL/Supabase CLI available in current sandbox. No remote SQL or resource changes.

- Pre-CI review: qualify the premium classification join to avoid duplicate work_date columns; enforce the existing roster seal guard on day-policy inserts. Replacement head to be validated.

## 2026-11-24 — P0.4 candidate

- Parent PR #9 exact-head CI and Vercel green. Documented immutable lifecycle capture, private ingestion, tenant lock protocol and locked correction guard before commit. See P0.4 acceptance notes. No remote SQL or production changes.

- Documented second candidate commit: two-person departed reconciliation, immutable decisions, same-tenant contention regression, localized live accounting gate. Exact-head CI pending; no remote writes.

## 2026-11-24 — P0.5 private review candidate

- PR #11 exact-head CI/Vercel green. Documented review RPC, short-lived tenant gate, bounded dual-control ingestion and authorization locks before commit. Native package metadata verification and UI work follow. No remote SQL, resources or production changes.

- Before second commit: registry metadata verified for SDK 58 SecureStore 58.0.3 via isolated CI job 138162105020. Added pinned integrity lock entry, native OS-vault adapter and tests, server-only read review UI and auth-generation guard, independent ingestion and role-race regression. Browser remains memory-only; public writes remain disabled. Native real-device and rendered browser acceptance outstanding.

## 2026-11-24 P0.6 consolidation plan
- Verified PR #13 and #12 exact-head CI. Canonical PH history and exact-second classifications replace duplicate P0.3 schema; enterprise lifecycle and review to be reconciled. Preserve private gates, test both lineages; no remote SQL, merges, paid resources or production changes.

- Exact-head initial CI identified PL/pgSQL CASE-expression parsing at lifecycle attestation. Parenthesized conditional before revalidation. Added isolated browser and native JS export acceptance job (no hosted resources), see P0.6 notes.

- PR #14 exact-head 138168255216: iOS, Android and web JS exports succeeded; Playwright 1.56.1 browser installation failed on ubuntu26.04-x64. Pin isolated acceptance job to ubuntu-24.04 before retry. No remote migrations, merge or production changes.

## 2026-11-24 — P0.7 monetary candidate

- Documented narrow private 2025 weekly attendance-only monetary scope, cumulative withholding, reviewed divisor and contribution bases, balanced immutable accrual and opaque envelope custody before committing. Initial P0.7 database job 138169689445 passed. Python independently reconciled fictional amounts. Restack the newly created candidate directly on PR #14's browser runner fix 93e967f3a6109cefa9dbe5e44bcdd44a21fea2ea using a checked lease; no merge. Revalidate exact head. No remote migration, paid resources or production changes.

## 2026-11-24 — P0.8 statutory review candidate

- Parent #14 and #16 core/database/web green; isolated acceptance and Vercel pending. Documented source evidence, private maker-checker, compensation/benefit reconciliation, prior employer custody gate and annual adjustment before commit. No hosted changes.

- Initial SQL run 138171893251 reproduced PL/pgSQL ambiguity between workday record variable and join alias. Renamed record, retained qualified attendance join; updated outdated 2026 PhilHealth reject fixture to December cutoff. Added prior-certificate and annual settlement tests and dependency-free authenticated AES-GCM envelope utility with tampering and cross-tenant tests. No production wiring.

- Exact-head job 138172434982 passed gross/net, prior certificate and annual refund assertions, then hit a malformed dollar-quoted immutability test. Corrected the test delimiter only. Python Decimal independently matched gross PHP1211.25, net PHP611.25, annual refund PHP1000.00 and balanced PHP2071.25. Recheck full suite on replacement head.

## 2026-11-24 — P0.9 private settlement candidate

- Parent #14/#16 core, native JS and Chromium passed with screenshot artifacts; #17 core/database/web passed, remaining acceptance pending. Documented full-month salary limitations, approved leave usage, independent settlement journal, remittance reconciliation, retention/key review before commit. No hosted changes.

- Initial P0.9 database CI 138175134342 passed. Before next commit: add real seven-day monthly-paid fixture with approved leave request/usage and missing/duplicate allocation denial, independently reconcile calendar base and incremental premium using Python Decimal; align agency payable accounts across payroll and receipt journals, prevent omission of approved leave. Revalidate exact head. No production changes.

## 2026-11-24 — P1.0 consolidation

- Before commit: inspected #3–19 lineages and #15/#18 changes. Reuse statutory/cutoff arithmetic without duplicate monetary tables, preserve canonical weekly posting and private gates; add gated original monetary review UI and deterministic tests. Remaining multi-frequency posting, corrections and formal filing explicitly gated. No production changes.

- Before preview commit: Python Decimal verified 93 cent allocations, maternity PHP23000, retirement PHP81000, redundancy PHP90000 and 13th-month PHP19000.84. Explicit fictional demo card uses the same component as live review; headless Chromium exercises the real payroll route and captures phone/desktop screenshots with no external traffic. Live authorization remains separately tested in SQL. No production changes.

- PR #20 job 138177812629 reproduced Payroll card visibility timeout after native JS exports. Actual PR #19 screenshot inspection also showed shell-only captures. Before commit: use explicit fictional demo owner persona and real in-app More → Payroll navigation; wait for a real greeting before Home screenshot and monetary value before Payroll screenshot. No live authorization override or production changes.

## 2026-11-24 — P1.1 canonical cutoffs

- Before commit: audit #21, retain existing snapshot/journal and custody; adapt locked daily/semi-monthly calculations, overlap/frequency barrier, independent inverse journal, limited 13th accrual helper. Block unsafe reporting/replay. Document legal and test gates. No hosted changes.

- Initial P1.1 job 138180049656 failed on undeclared FOREACH variable in imported evidence validator. Declared numeric variable; before next commit add closed cutoff month coverage and monthly contribution reconciliation to existing report path. Test complete February late hire and reject partial month. No external filing.

- Exact-head database job 138180608372 passed daily and both semi-monthly posting assertions before malformed test delimiter. Corrected dollar quoting. Restack new candidate on #20 browser fix b093df840e0d1e3b8cec5ab286807a89083505e2 with checked lease; preserve all P1.1 SQL and tests. No merge, hosted changes or paid resources.

## 2026-11-24 — P1.2 revision candidate

- Before commit: actual parent screenshot audit, separate PR21 test fix, canonical latest-cutoff revision replay, effective reports and internal CSV, mobile KPI layout. General entitlement and annual cutoff settlement remain gated. No hosted changes.

- Initial #23 database job 138191355891 passed. Before commit: add explicit two-connection replay contention using disposable DB and verify one replacement/audit. No hosted changes.

- Before final-settlement commit: extend only ordinary reviewed cutoff resignation with full effective YTD, 13th ledger and contribution allocation completeness; retain weekly route, no other entitlement or payment enabled. Refactor common fixture and add final annual journal/report regression.

## P1.3 — 2026-11-24
Before commit: parent exact-head checks and actual screenshots reviewed; canonical weekly replay and effective final revision, restricted BIR Part II validator, tests and remaining legal gates documented. No hosted changes.

- Initial P1.3 DB job 138196314854 passed weekly replay and form math. Before commit: extend same cutoff calculator to full monthly periods, reviewed monthly salary/divisor and overlap checks; test monthly replacement and canonical 13th accrual duplicate denial. No new monetary engine or remote changes.

- DB 138197003461 passed. Before commit: actual worksheet against effective reviewed month, staff denial, weekly final revision and monthly concurrent replay assertions. Python Decimal independently verified PHP26542.45 and PHP27392.45. No hosted changes.

- Before commit: add restricted ordinary full-day approved leave in all cutoff frequencies via original allocation and usage; guard late allocations, test missing evidence and no duplicate monthly salary. Do not claim full statutory eligibility. No hosted changes.

## P1.4 — 2026-11-24
Before commit: exact-head #21/#24 CI, preview and actual captures verified; document private ancillary statutory journals, reviewed receipts, exit payable, historical reconciliation and agency prep packets; preserve canonical ledger, block incomplete integrated compensation. No hosted changes.

- Before fix commit: job 138202666122 failed at unterminated SQL literal. Rebuild approval validator without replacement interpolation; disambiguate aliases, add independent same-receipt race and exact receivable verification. No remote changes.

- Before commit: static inspection of committed race fixture identified single-dollar helper delimiters; restore literal double-dollar delimiters before running the disposable DB race. No hosted changes.

- Superseded job 138203152291 passed historical and agency packet tests, then found stale category identifier in statutory audit insert. Correct audit reference to v_category before commit; no hosted changes.

- Exact-head database job 138203536718: statutory tests passed through over-reimbursement denial; concurrent receipt seed failed at malformed single-dollar function bodies. Before commit: repair only seed delimiters, retain two-connection test and verify exact head. No remote changes.

- Verified generated fixture before follow-up commit: replacement-string expansion retained single dollars. Use literal callback replacement; inspect all three function definitions for double-dollar delimiters. No calculation change.

- Before commit: reviewed RA11210 IRR, SSS maternity benefit/reimbursement, BIR RMC105-2019 and NIRC section32(B)(6) separation exemption and RA7641 retirement. Add private effective-ledger statutory summary, link exact independently reviewed exit journal to existing cutoff final calculation and immutable result, retain complete coverage/13th/contribution gates. Annual journal only handles tax adjustment; maternity already paid and employer reimbursements distinct, leave-period coverage and contribution reconciliation still block final close. Deterministic exit/refund and maternity summary tests. No hosted changes.

- Before maternity reconciliation commit: exact-head database, 320 unit tests and web passed, direct preview READY but second same-SHA deployment CANCELED; browser artifact pending. Reviewed DOLE DA 01-2019, LA21-2026, RA11210 and SSS guidance. Reuse approved existing contribution and locked workday evidence; restrict stable monthly salary/no integrated allowances, no ordinary contribution allocation in touched months, every covered day locked/no work, no overlapping maternity. 13th calculation uses differential, not SSS advance. No actual contribution journal or chronological gap closure; no annual close enabled. Tests fictional. No hosted changes.

- Before maternity integration commit: parent cbaf872 exact-head database/units/web passed and Vercel READY; native artifact pending. Add one existing statutory-journal category for reviewed monthly agency allocations, existing cutoff calculator handles monthly residual basic and agency shares with explicit maternity nonwork, complete chronological periods, 13th canonical accrual. No inferred agency split or actual remittance. Block linked corrections, annual close, external reports and nonmonthly/mixed cases. Add deterministic shared-month/no duplicate/chronological test. No remote changes.

- Exact-head job 138211689390 reached shared allocation and failed stale expected EE9800 from prior no-split test. Before commit: correct expected 8425, preserve original fixture, factor shared setup for actual two-connection maternity journal retries, extend locked attendance with real synthetic weekday work after June14 and July consumption of one 13th accrual. Restrict journal to monthly opening and exact allocation month set. Decimal reference: EE8425, ER13750, gross-up journal22175, ordinary residual EE1375/ER2170, basic46967.74, differential26575, 13th6128.56; July net32671.01. No hosted changes.

## 2026-11-24 — P1.5 canonical consolidation before implementation
- Exact heads #21 6c94556c (CI 45320710376, READY, 6 actual screenshots), #22 8afb966e (45315582624 READY), #23 903b7438 (45318908146 READY), #24 4000a52a (45320625069 READY), #25 2342e2f1 (45322569589 DB/unit/web passed, browser running, Vercel initially BUILDING). No newer P1.5 PR at discovery. Base #25 because it retains richer approved leave allocation, monthly/weekly replay, reviewed month report, statutory journal, receipt concurrency, and custody policy. #21 descends from #18, incompatible migration numbers 20261201–12; never combine stacks as-is. Keep only ph_monetary_snapshot, ph_payroll_journal, ph_effective_monetary, existing benefit and ancillary statutory journal, original canonical 2316 custody + reviewed key versions. Do not create ph_money_snapshot/journal or second custody. Shared immutable journal constructor + shared validation for weekly and cutoff posting, preserve account names and reversal/report semantics; retain separate frequency-specific source/evidence adapters and legacy historical entry point, no claim all tax/earnings branches unified. Reuse existing auth/tenant lock, reject unbalanced journal rows and invalid contribution totals; split SSS component read reconciliation from source evidence, not double-counting aggregate account. Port wage-order research register and opt-in intrinsic-height wrap from #21, browser full-text check 320/390/1440 while retaining #25 monetary demo checks. No remote SQL, no new paid resources, merge or production changes. Preserve all independent-connection tests and statutory fail-closed guards; tests fictional. Independent CPA/legal/security/Claude required. Full statutory coverage and actual government exports remain gated.

- PR25 advanced to eeec885c4ceb829d54402ad06abf88e35572e364: reviewed final compensation now links statutory exit journal to canonical final accrual. Rebuilt only the unpublished P1.5 branch on this exact base with expected-head lease; no merge commit or other branch changes. Preserve new PR25 functions/tests and reapply P1.5 file changes from fc608a020176bea4615e2e7b5dbb41af97a0991d. Eight independent Decimal assertions passed. Exact-head CI remains required.

## 2026-11-24 — P1.5 arithmetic equivalence before implementation
Freeze baseline Git commit f6d1daa852db55c924ddb3c3d442a6741255e7b6, CI 45323194011 all four jobs green, exact Vercel READY, artifact 14888602893 six actual screenshots. Preserve migration 20261220000000 unchanged. Add one private immutable invoker helper for rate*seconds/3600*multiplier (identical numeric operation order, no rounding) and one for gross-exempt-deductible (weekly passes employee contributions; cutoff passes separately reviewed deductible). No eligibility/validation/rounding/tax method/period or authorization change; leave net, premium decomposition, salary allocation, contribution allocation and YTD rules untouched. New forward migration replaces only existing function bodies with those expressions factored out. No second active calculator/ledger. Before/after disposable DB differential: run the exact existing weekly replay, daily/semi cutoff, monthly replay and paid leave golden fixtures before new migration; capture deterministic monetary fields, contribution details, journal and inverse lines and annual monetary settlement fields; rerun after migration and byte-compare normalized records. Existing fixtures retain rejection assertions, standard security and two-session races. Add direct SQL numeric/scale comparison matrix and private grant checks. If any difference, reject extraction; statutory divergences documented separately, never silently normalize. CPA/legal/security approval required for any behavioral change. No remote database, new PR, merge, paid resources or production change.

### Department, hierarchy and payroll field visibility (requested continuation)
Before implementation: audit shows payroll management RPC requires payroll.prepare plus expiring review grant; self attendance RPC filters auth.uid; payroll screen direct route currently selects organization review by default and demo monetary summary is unconditional. Correct route guard using session module with fail-closed behavior; distinguish personal vs management, no employer fields in personal response. Personal monetary preview remains gated by explicit private per-snapshot release metadata and existing review grant, no production seed or live issuance. Department and hierarchy remain based on server permissions/RLS; do not grant manager access to employer contribution data merely from reporting relationship. Test direct route staff persona, employee exact response keys and cross-tenant denial. Full department/HR role and hierarchy acceptance remains separately required; do not imply complete from client navigation.

## 2026-11-24 — P1.5 role acceptance conflict resolution before implementation
Current 3526dd61 exact Vercel READY, no PR workflow runs, mergeable=false. PR25 advanced from eeec885c to 94e68b1db58e706b2340b862bffd779d5b6cc8dc (3 commits; maternity coverage, contribution residual, 13th-month integration and contention). Compare confirms divergence and overlapping docs/test runner. Rebuild only PR26 branch with lease, no merge, preserve prior commit IDs f6d1daa and 3526dd61 for audit. Retain PR25 maternity cutoff adapter when integrating P1.5 shared projection and equivalent expressions; do not overwrite it with prior cutoff body. Preserve both test runner segments and new upstream fixtures, compare post-integration baseline before arithmetic extraction, add maternity differential fixture if deterministic. Keep role data restrictions, expand isolated browser persona matrix (staff/supervisor/manager/operations/hr/payroll/executive/org_admin/owner), capture home and payroll per role, assert only authorized payroll/owner see management monetary UI. Tests use fictional data; no real authenticated hosted tenant, no new PR, merge, paid resources or remote migration. Independent acceptance still required.

- Before corrective commit: CI 45326249059 DB job 138216429637 confirmed all five baseline/candidate differential exact matches including maternity, then failed access_hierarchy.test.sql:101 due to single-dollar delimiters in two positive role-gate assertions. Fix only those delimiters; keep all denial and positive assertions unchanged. No monetary or access policy change.

## 2026-11-24 — directory confidentiality and browser correction before implementation
Exact head 2c280a4e CI 45326375019: DB (five exact differential fixtures, 678 expressions, hierarchy/payroll/employee allowlist and concurrency), unit 323 and web passed; iOS 1601 modules and Android 1614 modules exported; browser failed on payroll persona at line 92 after five role payroll passes. Artifact 14890456533 contains 23 captures, SHA256 b883ee0cdae2d92c596ca4fb47e2ddd5474114bda3224b3e0712e09147a16757 verified and inspected: payroll role badge and menu both read Payroll; use actual accessible menu button, never first matching text. Preserve all nine assertions and capture failure screenshot on exception. Directory finding: public.org_directory returns shift, rest days, location, reporting line to all directory readers; memberships_read similarly exposes raw rows. Restrict authenticated raw membership reads to own/authorized people/attendance/schedule/admin scopes, use a basic-column grant allowlist (no raw shift, rest days, location or reports_to). Existing directory RPC keeps basic active directory, selectively nulls sensitive fields using current server permissions and membership; HR/payroll/operations authorized workforce processing can receive schedule inputs via scoped attendance/timesheet/schedule permissions; executive approvals can see hierarchy only within their line. No new permission grants, no payroll code changes. Update live mapper to explicitly represent unavailable schedule and suppress synthetic HR details in live profiles, avoid misleading placeholders as actual shift. Test actual authenticated SQL role, direct raw column and peer row denial, scoped RPC visibility, cross-tenant/offboarded isolation; keep historical HR routing assertion via scoped RPC. Full write RPC/aggregate/real device review remains outstanding. No remote migrations, merge, new PR, paid resources or production changes.

## 2026-11-24 — itemized personal payroll before implementation
User requests WHAT/WHEN/WHERE/HOW plus time and amount. Preserve existing payroll_self_snapshot and its strict contract; add separate read-only released personal detail RPC calling the existing release/tenant/identity guard under the same tenant lock. Project only explicitly allowlisted safe evidence, never raw JSON, IDs of reviewers, employer contributions, employer liability, private notes or other employees. Show effective period, payroll date (not proof of payment), revision, gross, employee deductions, net, exempt and taxable base, calculation method; itemized exact work/nonwork evidence with date, code, timestamps, seconds, rate, multiplier and recorded unrounded amount when present. For cutoff exact work lines without stored line amount, report formula and mark per-line amount unavailable rather than invent a rounded amount (monthly premiums are incremental). Historical site reference only if exact sealed employment revision found; it is a reference not GPS or punch location. No actual disbursement date/payment channel unless verified ledger exists. No new monetary posting logic. Strict nested allowlist, scope validation and unauthorized RPC tests; demo clearly fictional. No remote migrations, merge, new PR, paid resources or production changes.

## 2026-11-24 — separate My Profile and Settings before implementation
User requests distinct pages. Move existing customization, language, haptics, reduced motion, account/workspace controls, sign-out, demo persona controls and app/privacy information from More into dedicated /more/settings; preserve actions and existing localization. More retains modules, notifications, two separate navigation rows. Dedicated /more/my-profile derives identity solely from current session and current workspace/auth state, links only to own employee record and /more/my-payslip (always PersonalPayrollReview, including payroll/owner); no caller-selected employee identity in self payslip. Do not duplicate management controls or introduce new permissions. Browser coverage navigates actual buttons across all nine roles, captures separate settings/profile and own payslip, asserts settings controls not in profile and no employer monetary fields in self payslip. Add deterministic detail RPC assertions for strict fields and released revision; preserve canonical arithmetic and existing tests. No new PR, merge, remote migration, paid resources or production change.

- Source contract audit: canonical SQL uses 'semi-monthly' (not 'semi_monthly'); align strict detail parser and add regression assertion, show actual payroll period and human-readable duration while retaining exact seconds. Remove unused profile import and subscribe to workspace preference to avoid stale identity display. No calculation changes.

- Before corrective commit: exact head 83d4966539e160e5e31e88380d4eac8e6bd8e846 CI 45329932021 DB (five exact differential fixtures, directory/membership confidentiality and contention), web/typecheck/native exports passed; lint fails PersonalPayrollReview.tsx:85 eqeqeq, browser fails after staff payroll at smoke.cjs:107 because getByText('More').first() resolves hidden stack heading. Artifact 14891163137 SHA256 57b1986539114a94d95e4121834b522b95ddf4952d39de4c0a4fe5bae0e5dacb verified (9 images, staff only). Fix explicit null/undefined comparison and nested stack return using browser history with pathname assertions, preserving all nine role/profile/settings/payslip checks. No change to policies, monetary calculations, migrations, or production. Fresh CI required.

## 2026-11-24 — modern detailed payslip (before implementation)
Baseline c54b30de4a10d1ca74b064fe71afdc3bc13679c7, CI 45333454735 all four passed, five differential exact matches, Vercel READY, 60-file browser artifact 14894150393 checksum verified. User reference is information structure only; never copy real identity, IDs, employer branding or actual financial data. Improve existing personal view with net-pay hierarchy, period and release status, taxable vs non-taxable earnings, employee-only deduction detail including verified SSS regular/MPF split, gross/net reconciliation, human-readable pay codes and Manila timestamps, worksite and formula evidence. Read-only projection extension of existing released revision; no calculation/posting, membership, release or grant changes. Derived line amount explicitly separate from recorded source and not summed into period totals; no invented pay dates, time punches or classification. Use existing theme and progressive disclosure, translated labels, no new dependency. Add SQL and client regression for optional extended response and privacy, expand role browser assertions. No new PR, merge, remote migration, paid resources or production change. Independent review still required.

- Before final presentation adjustment: static inspection caught single-dollar delimiter in newly added SQL denial test; restore exact dollar quoting. Present payroll coverage in net hero, earnings before deductions, and use a fictional 2-hour OT line with reconciled allowance. No posting changes.

- CI 45342351517 database failure reproduced: unterminated quote in new projection (source transformation expanded the regex end anchor into trailing SQL). Reconstruct extension from the accepted prior read-only function with literal replacements; assert exactly one function body and intact regex. No eligibility, posting, permissions or rates changed.

## 2026-11-24 — employee payslip lifecycle before implementation
Baseline 92266c6 CI 45342515913: DB and web passed, lint failed 16 eqeqeq comparisons, browser/native pending; no matching Vercel deployment returned at initial check. Fix null checks explicitly. Add employee-only effective released history and released-period YTD (2026 supported scope, not annual tax certificate; no claim complete coverage), private immutable dispute intake bound to period/revision/item ordinal with idempotent one per item, permission and current release checks, no monetary changes. Secure web PDF export: fresh authorized snapshot, exact revision comparison, client-only print/download PDF, no remote storage or public links, explicit privacy notice; native print/share not available in current dependencies and remains gated. Use local PDF generator with ASCII-only structured data, no embedded executable actions; omit employee names rather than corrupt Unicode, document export scope. Add SQL denials, strict response parser, deterministic PDF tests, browser light/dark and viewport checks. No remote SQL, production changes, paid resources, merge or new PR.

- Static follow-up: fix remaining loose null comparison in timestamp helper and duplicate net amount locator introduced by history; keep current net-pay hero before history, history remains usable even when no payslip is selected. No policy or money changes.

- Exact-head 6c2424b9 CI 45343346312 database, typecheck/lint/335 unit tests and web passed; browser/native pending; matching Vercel queued. Local execution of copied PDF generator on fictional demo rendered successfully with no employer fields and all text inside page, but one line spilled onto a second page. Correct pagination with 52-line capacity and keep evidence groups together when they fit; do not alter monetary data or authorization. Re-render sample and repeat exact-head CI.

## 2026-11-24 — dispute resolution and native sharing before implementation
Baseline 208b2ca35d330992d94225833f68c21694450b35 CI 45343647741 all four passed; exact Vercel READY; artifact 14897875164 SHA-256 verified, 72 PNGs + one A4 PDF, light/dark 320/390/768/1440 inspected. Actual exported PDF one page, no JS, not encrypted at rest after download. Preserve all existing calculations. Add private immutable proposal and decision tables keyed to original dispute, tenant lock, existing organization payroll.prepare + timesheet.lock and current review grant; no self-review, different authenticated maker/checker, one proposal/decision, no automatic payroll mutation; approved correction is referral to existing canonical correction process. Existing employee receipt contract remains; expose separate own resolution status. Authorized management dashboard with strict response validation and no demo writes. Native share using Expo SDK58 expo-file-system 58.0.14 already locked; expo-sharing 58.0.23 integrity and dependency metadata crosschecked from public lock and matching existing Expo dependencies; npm ci verifies package integrity. Private cache directory, randomized filename, fresh scope check, OS share sheet only, cleanup after return, no data URI or public link; test native JS exports and device acceptance separately. No new PR, merge, remote migrations, paid provisioning or production changes. Independent CPA/legal/security and frontend review pending.

- Exact head a3133c0f CI 45344645231: database all passed, including independent decision and unchanged net, web export passed, TypeScript passed; lint failed three warnings only in native mock test (two useless constructors, import order). Remove unnecessary mock constructors and move import to top; no runtime or payroll changes. Preserve concurrent statutory-plan documentation.

## 2026-11-24 — Unicode payslip rendering before implementation
Baseline a241d8396401f05c02c334b3da772f6c1b3d22c9 CI 45344869559 typecheck/lint/unit, disposable database and web export passed, Vercel success; browser/native job pending at observation. Replace ASCII escapes with local embedded Noto Sans Mono unmodified static font (upstream Git blob 07781ee2c3c7df4ea6a7c7010919274aec1fe2a0, SIL OFL 1.1, embedding permitted), explicit glyph IDs/widths and ToUnicode map. Supported printable Latin, Greek, Cyrillic and selected punctuation/currency, NFC precomposition; unsupported scripts, residual combining marks and controls fail closed, not universal shaping. Keep synchronous ASCII transport and exact PDF offsets; actual displayed currency is peso. Preserve allowlisted source fields, accounting, access and existing private native file sharing; no external font network call, no new package, no extra ledger. Add deterministic glyph and offset tests and browser Poppler extraction/render acceptance. No independent review, new PR, merge, remote SQL, paid resource or production change. P1.6 plan unchanged.

## 2026-11-24 — advisory evidence capture before CI-only change
Accepted head 18121d4530957bec414afa68812689de4a5e6c18, CI 45345405211 all four jobs passed, Vercel READY. Artifact 14897842904 verified SHA-256 a9992c6d34dd3b052d005d1c28d98e23baa6a3a40e0c8fede0187e8f9f18bd83, 78 PNGs and one PDF. Poppler independently confirms single A4 page, NotoSansMono-Regular embedded CID TrueType with Unicode mapping, actual peso, gross 30000.00 less 3457.55 equals 26542.45, no embedded JS, no visible clipping. Five differential SQL matches, 343 unit tests, both native JS exports green. npm ci reproducibly reports three moderate vulnerabilities without advisory IDs; local isolated DNS fails for registry.npmjs.org and existing NForce running Vercel sandbox list is empty. Capture npm audit JSON using already-authorized GitHub CI runner and exact PR head, read-only lockfile audit, no package updates. Print only advisory metadata and dependency paths, distinguish advisory exit from registry errors; no claim that CI passing closes findings. This is diagnostic instrumentation only, no runtime, statutory, native or accounting changes. No new PR, merge, remote SQL, paid resources or production change.

## 2026-11-24 — scoped security remediation and lossless Unicode font transport (before implementation)
Baseline d96a9435cc8369033d0d9aaa0409eb511f391623 audit CI 45346252927 confirms three moderate findings, zero high/critical: minimatch 10.2.6 GHSA-g3hv-75wg-m249 / CVE-2026-118764 (globparts amplification, fixed >=11.0.1) propagates via @expo/fingerprint 0.21.10 and Expo SDK58. Avoid npm's suggested SDK52 downgrade and blanket overrides. Scope npm override to fingerprint 0.21.10, pin already-lockfile-present minimatch 11.0.9 (same exact registry integrity/dependency metadata as existing TypeScript ESLint nested copy), retain old unaffected ESLint 3.x versions and SDK58. Add exact resolution/API smoke and zero-advisory gate; npm ci, TypeScript, lint, units, disposable DB, web/native JS exports and browser must pass. Local registry DNS unavailable; CI validation pending. Baseline 18121d4 CI 45345405211 all four passed, exact Vercel successful; artifact 14897842904, 78 PNGs and one fictional A4 PDF inspected. Independent Python prototype changes only ASCIIHex to ASCII85: 696,748 to 435,551 bytes (37.49% smaller), decoded font SHA-256 5f5d02214616ec855dff916d40d58bf87520be052dcdbc237d091f222c13aaa4 unchanged; extracted text and 2x rendered pixels identical. Static generated font encoding roundtrip compared every byte before commit, no new runtime dependency, preserve all glyph IDs, widths, licensing, access control, accounting and native share. Actual browser acceptance checks font digest and <450000-byte PDF, Poppler output and all existing role/privacy checks. Explicit exact-head checkout for all jobs. P1.6 plan unchanged; no new PR, merge, remote migration, paid resources or production change. New-head CI, Vercel and screenshot acceptance pending; independent CPA/legal/security/Claude and actual-device share review remain gates.


## 2026-11-24 — enterprise master roadmap (documentation-only, before commit)
User-approved upload of the original 566-line, 25,561-byte UTF-8 NForce enterprise master implementation roadmap to `docs/architecture/NForce_Enterprise_Master_Implementation_Roadmap.md`. Source SHA-256 `a11e948c1c6a165fd8ee2f65b5c1b414ddab83275d1396170f01444994e4084a`; exact Git blob `614d48da87b5496de5cb7c3b2791dc7741aa3a34` verified before commit. Covers 23 departmental functions, feature gaps, BPO KPIs, shared architecture, confidentiality, AI, release gates and proposed phases. Historical status snapshot, not a current production approval; no new functionality or authorization changes. Existing P1.6 statutory plan and canonical accounting retained byte-for-byte. Baseline 08840a4dc664a5adebf05b5c8b326210b6e88a15; fresh exact-head checks required after documentation commit. Existing PR #26 only; no merge, remote migration, paid provisioning or production changes.

## 2026-11-24 — Mandatory per-commit documentation policy (pre-commit record)

- Contributor: ChatGPT, authorized by project owner; PR #26; branch `staging/p1-5-canonical-consolidation`; parent `d4c1de0f29759df9c152c74afeff1758c09c69ed`.
- Scope: enterprise roadmap governance and documentation only. Append section 13 to `docs/architecture/NForce_Enterprise_Master_Implementation_Roadmap.md` and the matching amendment to `docs/DEVELOPMENT_PROGRESS_POLICY.md`. This progress entry is included in the same commit.
- Status: Implemented as written policy, not technically enforced by CI or branch protection. Every contributor, including AI agents and automation, must record every commit before committing/pushing; no exemption for small or documentation-only changes.
- Acceptance: original roadmap remains an exact prefix; policy includes scope, required evidence, contributor workflow and reviewer gate. P1.6 statutory plan, application code, dependencies, database, permissions, canonical accounting and infrastructure remain unchanged.
- Pre-commit validation: checked current open/unmerged PR head and branch; reviewed existing policy for conflicting exemptions; verified original roadmap is preserved by append-only construction and all three changes are documentation-only. Runtime tests not applicable to this edit; fresh exact-head CI and Vercel status to be checked after push. No independent reviewer has signed off.
- Security and privacy: no credentials or employee records included; no operational changes or remote migrations. Rollback, if authorized, is a documented revert; preserve prior progress history.
- Remaining work: implement per-commit documentation validation and required protected-branch checks only upon separate authorization. No new PR, merge, paid provisioning or production change.

## 2026-12-28 03:28 UTC — Workforce redesign, intended scope

Codex working at the owner's request on `redesign/manager-workspace`, parent `62767d25322b55a8fc9c74e6b740686d133c8e0c` (consolidated P1.5, follows #26). No new PR. **Planned**. This entry precedes implementation. The request includes the missing items identified in the repository review. See [the design and acceptance criteria](architecture/manager-workspace.md). Implementation evidence, file inventory and limitations will follow in an append-only entry.

The design spans workforce, HR, work management, payroll review, identity, operations and platform safeguards. Keep changes on this candidate, test with synthetic tenants and local exports, use additive migrations and preserve verified accounting boundaries. Do not send external messages, apply remote migrations, certify statutory coverage, merge branches or activate production. Owners for subsequent acceptance are the app, database, payroll, security and operations leads.

## 2026-12-28 21:21 UTC — Manager workspace and critical workflow fixes

**Contributor and scope** OpenAI Codex on local branch `redesign/manager-workspace`, parent `62767d25322b55a8fc9c74e6b740686d133c8e0c`. User-requested redesign, P0 operational safeguards and P1.5 integration. No new PR or issue number. The [design and runbook](architecture/manager-workspace.md) and [23-item gap register](release/workspace-backlog.csv) record requirements, behavior and dependencies. This entry covers a staged candidate with local evidence. No remote migrations, GitHub push, merge, hosted deployment, payment, external notification or sign-off.

**Implementation and acceptance**

- Reorganized navigation and home, combined the approval queues in sortable tables, moved actions into record details and added date, employee, manager, team, department, status and context-specific filters. The My team tab uses an active reporting chain. Employee details include weekly shifts, time and completed findings under distinct permissions. Work assignment, reassignment and schedule publication have separate access checks.
- Added authenticated operational week and adjustment functions. A Supervisor submits, any in-chain Manager can approve or return and an in-chain Manager can apply directly. Preserved original punches and restricted self-service, transfers, locked weeks, replay and conflicts. Unresolved changes block the relevant payroll path. Added employee clock-out requests and defensive validation of overnight clock-outs. Roster-aware leave honors half shifts.
- Added protected employee data, invitation lifecycle, atomic transfers, aggregate executive attendance, directory pagination, scoped reads, bounded cache refresh, persistent notices and recovery form handling. Web uses memory-only sessions. Native links use the configured app scheme and PKCE. No dependency or lockfile changes.
- Completion and publication of eligible prior payroll are separate. Findings are controlled values. Managers get no employee salary, private notes or release authority from reporting access. Payroll access and the independent checker remain required. Existing statutory evidence boundaries and live submission, posting and locking restrictions remain in place.
- Fictional [before](screenshots/workspace/before-approvals.png) and [after](screenshots/workspace/1440-approvals.png) approval screenshots, [roster](screenshots/workspace/1440-my-team.png), [employee](screenshots/workspace/390-profile.png), [filters](screenshots/workspace/390-filters.png) and [audit](screenshots/workspace/390-profile-audit.png) are included. Compact layouts retain labeled row actions and horizontal table scrolling. English, Filipino and Spanish strings are supplied. Native accessibility and translation review remain pending.

**Checks and fixes**

- Initial focused tests exposed missing adjustment and audit support, mutating historical projection errors, a reporting-chain fixture cycle, missing inbox RPC, stale snapshot and read receipts, an unblocked demo payroll register, roster and comparison errors, absent team, recovery, task routing and punch request APIs. The older locked overnight fixture now totals original pay lines once and never invents punches. Added regression coverage. Local PG tests enforce separate tenants, inactive reporting paths, revocations, duplicate actions, immutable audit records and correct payroll holds.
- `npm run verify` passed TypeScript, ESLint with zero warnings, 232 app tests and 161 core tests. Fixed earlier type errors for native link returns, the recovery event and several field types. Addressed strict equality, duplicate imports, array-style warnings and an impure render clock. `npm run test:coverage -w @nforce/core` measured 99.45% line coverage (724/728), 91.22% branches, 98.34% functions and 98.50% statements in the core run.
- `npm run test:db` passed on disposable PostgreSQL with the local auth shim, all migrations, differential payroll fixtures and concurrency checks. The nine-worker example returned 72 hours and nine present person-days. Actual overnight correction writes require an opening punch. The legacy live test fixture now includes the missing clock-in and negative checks for unpaired and duplicate requests.
- `npm run build:web` and `npm run export:web -w @nforce/mobile -- --output-dir /workspace/scratch/redesign/final-dist` passed with offline Expo settings. `node scripts/workforce-browser-smoke.cjs` passed on the final production bundle with Chromium, local loopback, synthetic data at 320, 390 and 1440 px, including profile tasks, filters, audit redaction, endorsement and a desktop Supervisor-to-Manager handoff. Retained Home rows initially interfered with a list assertion. The check now compares visible row counts and verifies the reset. A profile screenshot was taken too early and now waits for the profile tab.
- The existing `scripts/p0-6-browser-smoke.cjs` web regression suite passed with all nine demo roles, small phone, phone, tablet, desktop and dark layouts on the preceding export. Its initial tablet check expected visible More text on an icon rail. The test now also uses the accessible link name. A temporary harness path initially hid Playwright. Restored the environment dependency path. The final render-clock lint fix was followed by another full verify, export and workforce browser suite. Prettier ran from a temporary folder outside the project.
- No independent review or hosted CI, native simulator, real-device, real-email or Supabase staging verification. Release engineering owns deployment, backups, load testing, operational evidence and hosted auth checks. Payroll and compliance reviewers own replacement revisions, full close, statutory scope and external processing. Product engineering still owns the open items in the linked register. Local web checks do not certify those systems.

**Upgrade and rollback** Apply the eight ordered migrations to an approved isolated P1.5 database first. Update Auth return URLs as described in the runbook. Revert the app with new writes disabled and preserve restricted records. Database owners must reconcile open changes before lifting controls or restoring from backup. No material production data was used.

**Exact changed files**

- `README.md`
- `apps/mobile/src/app/(tabs)/_layout.tsx`
- `apps/mobile/src/app/(tabs)/home/index.tsx`
- `apps/mobile/src/app/(tabs)/more/_layout.tsx`
- `apps/mobile/src/app/(tabs)/more/approvals.tsx`
- `apps/mobile/src/app/(tabs)/more/attendance.tsx`
- `apps/mobile/src/app/(tabs)/more/index.tsx`
- `apps/mobile/src/app/(tabs)/more/notifications.tsx`
- `apps/mobile/src/app/(tabs)/more/payroll-audits.tsx`
- `apps/mobile/src/app/(tabs)/more/payroll.tsx`
- `apps/mobile/src/app/(tabs)/more/people.tsx`
- `apps/mobile/src/app/(tabs)/more/person/[id].tsx`
- `apps/mobile/src/app/(tabs)/more/reports.tsx`
- `apps/mobile/src/app/(tabs)/more/settings.tsx`
- `apps/mobile/src/app/(tabs)/more/team.tsx`
- `apps/mobile/src/app/(tabs)/more/timeoff.tsx`
- `apps/mobile/src/app/(tabs)/more/timesheets.tsx`
- `apps/mobile/src/app/(tabs)/more/work.tsx`
- `apps/mobile/src/app/(tabs)/my-team/[id].tsx`
- `apps/mobile/src/app/(tabs)/my-team/_layout.tsx`
- `apps/mobile/src/app/(tabs)/my-team/index.tsx`
- `apps/mobile/src/app/_layout.tsx`
- `apps/mobile/src/app/confirm-account.tsx`
- `apps/mobile/src/app/create-workspace.tsx`
- `apps/mobile/src/app/employee-form.tsx`
- `apps/mobile/src/app/new-task.tsx`
- `apps/mobile/src/app/request-time-off.tsx`
- `apps/mobile/src/app/reset-password.tsx`
- `apps/mobile/src/components/ApprovalTable.tsx`
- `apps/mobile/src/components/DesktopHome.tsx`
- `apps/mobile/src/components/EmployeeFields.tsx`
- `apps/mobile/src/components/EmployeeSchedule.tsx`
- `apps/mobile/src/components/GridTable.tsx`
- `apps/mobile/src/components/Invitations.tsx`
- `apps/mobile/src/components/MyTeam.tsx`
- `apps/mobile/src/components/OrganizationTime.tsx`
- `apps/mobile/src/components/PayrollDisputeDashboard.tsx`
- `apps/mobile/src/components/RangeCalendar.tsx`
- `apps/mobile/src/components/Recovery.tsx`
- `apps/mobile/src/components/ReportTasks.tsx`
- `apps/mobile/src/components/Sidebar.tsx`
- `apps/mobile/src/components/Surface.tsx`
- `apps/mobile/src/components/TableFilters.tsx`
- `apps/mobile/src/components/TimeBreakdown.tsx`
- `apps/mobile/src/components/TimeWorkspace.tsx`
- `apps/mobile/src/components/Workspace.tsx`
- `apps/mobile/src/components/requestText.ts`
- `apps/mobile/src/data/auditWorkspace.ts`
- `apps/mobile/src/data/demoWorkforce.ts`
- `apps/mobile/src/data/employeeInvitations.ts`
- `apps/mobile/src/data/listFields.ts`
- `apps/mobile/src/data/liveApi.ts`
- `apps/mobile/src/data/liveDataset.ts`
- `apps/mobile/src/data/mockApi.ts`
- `apps/mobile/src/data/payrollAudit.ts`
- `apps/mobile/src/data/personnel.ts`
- `apps/mobile/src/data/queries.ts`
- `apps/mobile/src/data/recovery.ts`
- `apps/mobile/src/data/supabase.ts`
- `apps/mobile/src/data/tableFilters.ts`
- `apps/mobile/src/data/types.ts`
- `apps/mobile/src/data/workforce.ts`
- `apps/mobile/src/data/workforceQueries.ts`
- `apps/mobile/src/design/accents.ts`
- `apps/mobile/src/design/tokens.ts`
- `apps/mobile/src/hooks/useStackOptions.ts`
- `apps/mobile/src/i18n/en.ts`
- `apps/mobile/src/i18n/es.ts`
- `apps/mobile/src/i18n/fil.ts`
- `apps/mobile/src/state/backend.ts`
- `apps/mobile/test/audit-workspace.test.ts`
- `apps/mobile/test/hierarchy.test.ts`
- `apps/mobile/test/live.test.ts`
- `apps/mobile/test/payrollAudit.test.ts`
- `apps/mobile/test/people.test.ts`
- `apps/mobile/test/recovery.test.ts`
- `apps/mobile/test/table-filters.test.ts`
- `apps/mobile/test/workforce.test.ts`
- `docs/PROGRESS_LOG.md`
- `docs/architecture/manager-workspace.md`
- `docs/release/workspace-backlog.csv`
- `docs/screenshots/workspace/1440-approvals.png`
- `docs/screenshots/workspace/1440-audits.png`
- `docs/screenshots/workspace/1440-change.png`
- `docs/screenshots/workspace/1440-home.png`
- `docs/screenshots/workspace/1440-my-team.png`
- `docs/screenshots/workspace/390-filters.png`
- `docs/screenshots/workspace/390-profile-audit.png`
- `docs/screenshots/workspace/390-profile.png`
- `docs/screenshots/workspace/before-approvals.png`
- `packages/core/src/index.ts`
- `packages/core/src/leave/leave.ts`
- `packages/core/src/payroll/register.ts`
- `packages/core/src/timesheet/authority.ts`
- `packages/core/test/time-authority.test.ts`
- `scripts/p0-6-browser-smoke.cjs`
- `scripts/workforce-browser-smoke.cjs`
- `supabase/migrations/20261228000000_workforce_time.sql`
- `supabase/migrations/20261228010000_payroll_audit.sql`
- `supabase/migrations/20261228040000_people.sql`
- `supabase/migrations/20261228050000_workforce_inbox.sql`
- `supabase/migrations/20261228060000_team.sql`
- `supabase/migrations/20261228070000_workforce_reports.sql`
- `supabase/migrations/20261228080000_team_work.sql`
- `supabase/migrations/20261228090000_clock_out_correction.sql`
- `supabase/tests/live_app.test.sql`
- `supabase/tests/payroll_audit.test.sql`
- `supabase/tests/people.test.sql`
- `supabase/tests/workforce_access.test.sql`
- `supabase/tests/workforce_time.test.sql`

## 2026-12-28 22:36 UTC — Source publication amendment

OpenAI Codex, redesign/manager-workspace, parent 62767d25322b55a8fc9c74e6b740686d133c8e0c. The owner requested GitHub publication after local verification. The exact source set is the preceding list excluding all nine docs/screenshots/workspace PNGs. Those local evidence references describe the local package only. Automatic review declined publishing an unverified screenshot. This revision keeps all new images local, with usage instructions in README.md and reproducible browser checks in scripts/workforce-browser-smoke.cjs. This amendment and the preceding implementation share one source commit. No runtime changes since the recorded tests. Branch verification and CI follow publication. No approval to release, merge or run real payroll is implied.

## 2026-12-28 22:53 UTC — Operations and attendance recovery

**Contributor and scope** OpenAI Codex on `redesign/manager-workspace` after owner-directed publication of parent `ff709527558740232c88e9e2b1aae65f78d16bd2`. No PR. P0 operational safeguards on integrated P1.5. This continues the recorded workforce design and items 1, 15–21 and 23 in [the gap register](release/workspace-backlog.csv). The parent was fetched from GitHub and matched the local tree. No push workflow ran for it. GitHub Actions is configured for pull requests and main.

**Changes and decisions**

- Fix the live admin calendar omission and prevent audit records without an actor from naming the current viewer. Add future holiday maintenance, leave policy revisions and audited new-hire credit configuration for settings administrators. Preserve existing credits. Enforce positive minimum notice rules at submission. Reject holiday conflicts with leave, conflicting pending leave rule changes and stale writes.
- Allow authorized owners to create and edit opportunities, associate accounts, move stages and see activity. Keep closed deals immutable, require a loss reason and preserve the executive's read-only view. The version check covers the older move function too.
- Generate one in-app reminder per local day at inbox sync for approvals outstanding at least 24 hours. Filter high-volume personal and selected employee queries before pagination. Preserve reporting relationships and server permission checks.
- Protect an interrupted clock intent with an organization and actor scoped receipt. As a conservative default the original committed event wins. Otherwise the user can request review of the device timestamp. Only the final authorized approval of a privately linked request may add a correction. Check transitions, week locks and chronology at submission and approval. This covers a single interruption with an active session. Native recovery uses the device vault. Web recovery requires keeping the page open.
- Extend English, Filipino and Spanish labels, simulated adapter and access tests, and the synthetic browser test. See [operations and rollback](architecture/manager-workspace.md). No dependency, provider, legal rate, bank, public payroll lock or posting change.

**Verification** New tests initially failed on missing write and recovery methods and unscoped reads. Fixed Supabase query type inference by splitting conditional selections. The initial browser assertion checked a disabled clock action during loading. It now waits for actionability. The final local results follow.

- `npm run verify` passed TypeScript, ESLint with zero warnings, 240 app tests and 161 core tests. `npm run test:coverage -w @nforce/core` passed with 99.45% line, 91.22% branch, 98.34% function and 98.50% statement coverage in core.
- `npm run test:db` passed on a disposable local PostgreSQL cluster, including ordered migrations, permissions, idempotency, five P1.5 differential comparisons and concurrency checks. The local Auth shim and fake adapter do not replace hosted testing.
- `npm run export:web -w @nforce/mobile -- --output-dir /workspace/scratch/redesign/next-dist` passed offline. The loopback export passed `node scripts/operations-browser-smoke.cjs` at 1440 and 390 px and `node scripts/workforce-browser-smoke.cjs` at 1440, 390 and 320 px with synthetic data. New screenshot evidence remains local in the scratch workspace. Automatic approval review declined publication of an unverified screenshot because it might include sensitive employee or organization information. No new images or secrets are included.
- `git diff --cached --check` passed. Verify the published commit and CI status separately after push.

**Deployment, rollback and approvals** Implemented on a candidate with local evidence. Apply the three additional ordered migrations only in an approved isolated project before using the new client. For rollback stop new writes, restore the previous client, revoke new RPC access and retain decisions, receipts, policy history and closed records for database-owner reconciliation. No hosted changes, real records, external messages, independent sign-off, PR, merge or production release. App and security owners must validate hosted authentication, PostgREST relationships, account switching, real device storage, interrupted sessions and large tenants. HR must review leave policies, future roster and retention work. Payroll, accounting, legal and operations owners still need to approve historical reconciliation, statutory evidence, controlled close, integrations, disaster recovery and release. No approved bank, ledger, filing or hosted test provider was supplied. The gap register distinguishes partial work and dependencies.

**Files included**

- `README.md`
- `apps/mobile/src/app/(tabs)/clock/index.tsx`
- `apps/mobile/src/app/(tabs)/more/admin.tsx`
- `apps/mobile/src/app/(tabs)/more/crm.tsx`
- `apps/mobile/src/components/OperationsPanel.tsx`
- `apps/mobile/src/components/requestText.ts`
- `apps/mobile/src/data/clockRecovery.ts`
- `apps/mobile/src/data/liveApi.ts`
- `apps/mobile/src/data/liveDataset.ts`
- `apps/mobile/src/data/mockApi.ts`
- `apps/mobile/src/data/queries.ts`
- `apps/mobile/src/data/types.ts`
- `apps/mobile/src/i18n/en.ts`
- `apps/mobile/src/i18n/es.ts`
- `apps/mobile/src/i18n/fil.ts`
- `apps/mobile/test/live.test.ts`
- `apps/mobile/test/operations.test.ts`
- `docs/PROGRESS_LOG.md`
- `docs/architecture/manager-workspace.md`
- `docs/release/workspace-backlog.csv`
- `packages/core/src/crm/pipeline.ts`
- `scripts/operations-browser-smoke.cjs`
- `supabase/migrations/20261228100000_operations.sql`
- `supabase/migrations/20261228110000_clock_recovery.sql`
- `supabase/migrations/20261228120000_leave_rules.sql`
- `supabase/tests/live_app.test.sql`
- `supabase/tests/workforce_access.test.sql`

## 2026-12-28 23:24 UTC — Server time on clock reconnect

**Contributor and scope** OpenAI Codex on `redesign/manager-workspace`, parent `a26f7304f1c5c980a2c5c161e6f3bf393f940fb2`. No new PR. P0 attendance integrity on integrated P1.5, gap register items 18, 21 and 23. The owner chose server time when the employee reconnects. This supersedes the prior default for new interrupted actions. See the [updated acceptance and operations notes](architecture/manager-workspace.md).

**Implementation and safeguards**

- An interrupted punch now syncs from any tab. On a transient failure the running app listens for reconnection and retries after five seconds where network signals are unavailable. A server refusal stops automatic replay across restarts. Keep one receipt per organization and person. Strip old device timestamps when reading the receipt. Keep browser storage in memory and native storage in the device vault.
- The new authenticated RPC validates the actor, source, permission, receipt, sequence and workweek. It serializes with attendance and payroll transactions, preserves the original event on retry and records a new event at the server instant. Legacy clients cannot backdate a punch. Previously submitted corrections remain subject to the original review. No effect on approved historical records, pay rates or live close controls.
- The simulated web startup exposed a redirect loop when a signed-out user opened the home redirect. Protecting the index route with the same guard as the tabs resolved it. Updated Clock messages in all three languages, tests and usage guidance. No new packages.

**Local verification**

- Targeted tests first failed on the earlier receipt and RPC contract and the absent scheduler. `npm run verify` subsequently passed TypeScript, zero-warning lint, 244 app and 161 core tests. `npm run test:db` passed on disposable PostgreSQL with the local Auth shim, including transitions, replay, timestamp preservation, old review handling, five P1.5 differential cases and concurrency checks.
- Offline Expo web exports passed for the default demo and a separate synthetic fixture. `node scripts/clock-reconnect-smoke.cjs` reproduced the startup failure before the guard fix. It then passed with intercepted local fixtures, including sign-in, offline clock-in, navigation to Home, automatic recovery and a single sync call without a device timestamp. No hosted accounts or external providers were used.
- On the loopback demo, `node scripts/operations-browser-smoke.cjs` passed at 1440 and 390 px. `node scripts/workforce-browser-smoke.cjs` passed at 1440, 390 and 320 px. `git diff --cached --check` passed. Synthetic browser evidence remains local. No new screenshots or credentials are in this revision.

**Release status and rollback** Tested candidate only. Apply migration 20261228130000 in an approved isolated environment before updating clients. App, security and database reviewers still need to test real devices, suspension, vault behavior and hosted authentication. Payroll owners must validate handling of missed shifts before release. A suspended client may sync on resume, and multiple offline events in one shift remain unsupported. The owner has no approved test providers yet. No deployment, merge, external financial actions or independent approval. To roll back, pause clock sync and revoke the new entry points under database-owner control. Preserve immutable attendance, existing review links and payroll locks. Restore a compatible client after reconciliation.

**Files included**

- `README.md`
- `apps/mobile/src/app/(tabs)/_layout.tsx`
- `apps/mobile/src/app/(tabs)/clock/index.tsx`
- `apps/mobile/src/app/_layout.tsx`
- `apps/mobile/src/components/ClockSync.tsx`
- `apps/mobile/src/data/clockRecovery.ts`
- `apps/mobile/src/data/clockSync.ts`
- `apps/mobile/src/data/liveApi.ts`
- `apps/mobile/src/data/queries.ts`
- `apps/mobile/src/data/types.ts`
- `apps/mobile/src/i18n/en.ts`
- `apps/mobile/src/i18n/es.ts`
- `apps/mobile/src/i18n/fil.ts`
- `apps/mobile/test/clockSync.test.ts`
- `apps/mobile/test/live.test.ts`
- `docs/PROGRESS_LOG.md`
- `docs/architecture/manager-workspace.md`
- `docs/release/workspace-backlog.csv`
- `scripts/clock-reconnect-smoke.cjs`
- `supabase/migrations/20261228130000_clock_reconnect.sql`
- `supabase/tests/live_app.test.sql`

## 2026-12-29 01:02 UTC — Public sample workspace release

- OpenAI Codex on `redesign/manager-workspace`, parent `ae2446af79d7cb31a39d78c02848252b592894e4`. The owner requested the public sample release while the production database is pending. No linked issue or PR. P0 workforce access, time and payroll review, workspace backlog items 1, 7, 8 and 9. Implementation verified locally. Hosted release pending at commit time.
- The public shell identifies sample data and reload behavior in three languages. The backend follows deployment configuration on launch. Late membership responses are discarded. An outage offers retry or sign-out instead of inviting duplicate company setup. Query callbacks resolve their active session at execution time.
- Staff can submit the previous completed demo week in the weekly table. Submission and review check open punches, pending deltas and closed periods. Totals come from the time records. Changed totals require a return and a fresh submission. The pay-code view no longer offers unsupported per-person payroll locks. Weekly status, notifications, requests, approvals and payroll refresh on submission. History keeps the selected Monday, limits future navigation and retains fractional seconds.
- The web build checks Expo environment files and host settings without printing values. Both settings absent selects the demo. Partial, malformed and private-key configurations fail. Added a direct build dependency on the existing Expo env package. The lockfile updates cross-spawn, node-forge, minimatch and the scoped SVG selector dependencies. The CI fingerprint assertion follows the patched version. No new native library. SVG charts use app-defined primitives. The selector upgrade crosses major versions, so verify native rendering on devices before distribution.
- Verification included `npm ci --ignore-scripts --no-audit --no-fund`, `npm ls minimatch --all`, the workflow fingerprint checks, `npm run verify` (type checking, lint, 248 mobile and 161 core tests), `node scripts/check-web-config.test.cjs` (3 tests), and `npm run test:coverage -w @nforce/core` (99.45% lines, 91.22% branches). All passed. The first npm audit attempt lacked network access. The registry check found seven advisories. After updates `npm audit --json --ignore-scripts --package-lock-only --registry=https://registry.npmjs.org` returned zero. `npm run test:db` passed 35 SQL test files and race checks on disposable PostgreSQL. No hosted data was read or migrated.
- `npm run build:web` passed in sample and isolated fixture configurations. Forwarding the alternate export directory initially failed and was corrected in the root command. Both `expo export --platform ios` and `expo export --platform android` passed. JavaScript exports do not test physical devices. Chromium ran `scripts/workforce-browser-smoke.cjs` at 1440, 390 and 320 px, `scripts/operations-browser-smoke.cjs` at 1440 and 390 px, and `scripts/p0-6-browser-smoke.cjs` including fictional payslip evidence, role visibility, light and dark views. `scripts/clock-reconnect-smoke.cjs` verified workspace retry and one offline sync with no device timestamp using synthetic responses. All passed. Local visual evidence includes the earlier sync-demo-team and new prod-team home and profile images, prod-ops captures, and the isolated 79-file browser evidence set. New screenshots stay outside Git. `git diff --cached --check` passed.
- The demo uses fictional in-memory records only. No hosted Supabase settings, service keys, employee data, new SQL grants, RLS changes, real money movement or legal certification. Live time submission and accounting posting remain gated. No production capacity claim. Additional queries for submission are confined to eligible demo weeks. Accessible status text, phone width and existing table navigation were checked in web exports. Independent review, screen-reader checks and hosted account tests are outstanding.
- Release operations should deploy the verified branch revision to the existing Vercel project with both Supabase values absent, verify the custom domain and route assets, and monitor browser errors and unexpected backend changes. Roll back to the prior sample deployment or revert the entire change and rebuild if routing, rendering or sign-in regresses. No database rollback required. The hosting owner must supply a project and access for real accounts. Payroll and security reviewers still own reconciliation, external provider approval, statutory evidence and release controls. See the manager workspace document for remaining scope.

Changed files in this commit

- `.github/workflows/ci.yml`
- `README.md`
- `apps/mobile/src/app/_layout.tsx`
- `apps/mobile/src/app/create-workspace.tsx`
- `apps/mobile/src/components/AccountingReview.tsx`
- `apps/mobile/src/components/TimeBreakdown.tsx`
- `apps/mobile/src/components/TimeWorkspace.tsx`
- `apps/mobile/src/data/accountingReview.ts`
- `apps/mobile/src/data/mockApi.ts`
- `apps/mobile/src/data/queries.ts`
- `apps/mobile/src/data/supabase.ts`
- `apps/mobile/src/i18n/en.ts`
- `apps/mobile/src/i18n/es.ts`
- `apps/mobile/src/i18n/fil.ts`
- `apps/mobile/src/state/backend.ts`
- `apps/mobile/src/state/preferences.ts`
- `apps/mobile/test/accountingReview.test.ts`
- `apps/mobile/test/mockApi.test.ts`
- `docs/PROGRESS_LOG.md`
- `docs/architecture/manager-workspace.md`
- `package-lock.json`
- `package.json`
- `scripts/check-web-config.cjs`
- `scripts/check-web-config.test.cjs`
- `scripts/clock-reconnect-smoke.cjs`
- `scripts/workforce-browser-smoke.cjs`

## 2026-12-29 01:11 UTC — Preserve manager links during startup

- OpenAI Codex, `redesign/manager-workspace`, parent `0c93f6ffcb33807b61bdb72acf6b99ffbfd6a297`. P0 manager access and My Team. No PR or issue assigned.
- Previous commit verified on GitHub. Vercel Git deployment reported `git_info_fail` before build. Uploaded the tested static output directly with the repository's rewrite and response headers. Preview and production each matched all 67 local assets. The custom domain served the production deployment with the notice and desktop routes. A fresh narrow-screen visit to My Team displayed Home over the team table. The first tab render had hidden that destination before the supervisor role loaded.
- Changed `apps/mobile/src/app/(tabs)/_layout.tsx` to resolve session data before choosing the compact tabs. Existing loading and retry components handle slow or failed requests. Desktop sidebar navigation is unchanged. Added a cold-load regression to `scripts/workforce-browser-smoke.cjs` and appended this record to `docs/PROGRESS_LOG.md`. No other documents need a revision for a correction to existing intended behavior.
- Verified locally using `npm run verify` (typecheck, lint, configuration, 248 app and 161 core tests), `npm run build:web`, `expo export --platform ios`, `expo export --platform android`, a fresh 390 px direct link with an employee audit click, and `node scripts/workforce-browser-smoke.cjs` (1440, 390 and 320 px). All passed. The failing production screenshot prod-my-team and corrected local link-check capture stay outside Git. No real data or credentials. Physical devices, hosted authentication and independent review remain pending.
- No dependency, database, access policy, accounting, payroll, statutory, infrastructure or configuration change. Initial navigation waits for the existing session request on compact screens. Release operator should use the same sample-only deployment path and verify a fresh direct link. Restore the preceding sample deployment if necessary. The hosting owner should review the Git connection before relying on automated builds.

## 2026-12-29 01:28 UTC — Desktop organization management

- OpenAI Codex on `redesign/manager-workspace`. Parent `b6caafdbebafaa8f922a45be92d0ed7af7691d37` verified on GitHub and deployed as a sample workspace through Vercel's direct upload. All 67 files matched and the corrected mobile My Team link and audit checks passed on the public domain. No PR or issue assigned. The current request extends P0 tenant access, IT, People, Operations, Sales and workspace configuration. Desktop settings and the SQL contract are implemented and tested locally. This commit's hosted release is pending.
- Client administrators can maintain company details, preview a workspace logo and sidebar color, and add or rename departments. Existing employee editing controls reporting lines, teams and roles. A searchable desktop table shows direct restrictions, member counts and additional sales access. English, Spanish and Filipino labels are included. Contact details stay in the administrator view. Employee-facing identity exposes workspace branding and the caller's own limits. Uploaded logos use inline PNG or JPEG data and web-only file selection. Native clients can display that branding.
- Owners can restrict six operations for the organization, a role, a department or an employee. Denials apply after base grants. A separate owner-only per-person option permits organization-wide CRM viewing or editing. Revoking a grant leaves existing role access intact. Membership deactivation clears the individual settings. These controls preserve manager adjustment authority, payroll review boundaries and HR privacy rules. They cannot create arbitrary permission types. No financial posting, provider connection or regulatory change. The linked department guide covers use cases and first-party research from SAP, Microsoft and Oracle.
- Added private configuration and limits, server permission checks, identity and settings RPCs, versioned changes, a membership cleanup trigger and redacted change events. No new dependencies or secrets. The migration must precede authenticated use. Use an approved isolated tenant before any live migration. Roll back a web regression to the prior sample deployment. Correct hosted policies using the owner interface or a reviewed forward migration while retaining audit and restriction records. Monitor failed saves, stale revisions, denials, asset delivery and identity errors. The permission check only evaluates restrictions for the configured actions. Large-tenant performance and independently reviewed authorization are still pending.
- `npm run verify` passed (type checking, lint, 3 configuration checks, 254 app tests and 161 core tests). The initial type check caught color values being used in place of palette keys. The schema now validates keys. `npm run test:coverage -w @nforce/core` passed with 99.17% lines and 91.24% branches. `npm run test:db` passed all 36 SQL test files, differential and race checks on a disposable local cluster, including foreign tenants, stale edits, invalid logos, overlapping restrictions, denied writes, sales grants, audit redaction and removal of former employee access.
- `npm run build:web` passed for sample and synthetic builds. `expo export --platform ios` and `expo export --platform android` passed. Chromium ran `scripts/organization-browser-smoke.cjs` at 1440 px including upload, preview, row filters, access and role switching. `scripts/clock-reconnect-smoke.cjs` passed with the synthetic identity response. `scripts/p0-6-browser-smoke.cjs` passed role, profile, payroll and PDF checks. Operations and workforce smoke suites passed on desktop and narrow screens before the final sales indicator was added. `git diff --cached --check` passed. Local visual evidence includes the prior prod-team home and new org-shots profile, departments, employee, access and staff captures. No screenshots, credentials or real employee data included.
- Hosting and security owners still need a real Supabase project, hosted account and device checks, client-specific privacy review and independent release approval. Live payroll and external integrations remain gated. No production database, real client identity or paid service was provisioned.

Changed files in this commit

- `README.md`
- `apps/mobile/src/app/(tabs)/more/_layout.tsx`
- `apps/mobile/src/app/(tabs)/more/admin.tsx`
- `apps/mobile/src/app/(tabs)/more/organization.tsx`
- `apps/mobile/src/app/(tabs)/work/index.tsx`
- `apps/mobile/src/components/LogoPicker.tsx`
- `apps/mobile/src/components/MyTeam.tsx`
- `apps/mobile/src/components/Sidebar.tsx`
- `apps/mobile/src/data/liveApi.ts`
- `apps/mobile/src/data/mockApi.ts`
- `apps/mobile/src/data/organization.ts`
- `apps/mobile/src/data/types.ts`
- `apps/mobile/src/i18n/en.ts`
- `apps/mobile/src/i18n/es.ts`
- `apps/mobile/src/i18n/fil.ts`
- `apps/mobile/src/i18n/organization.ts`
- `apps/mobile/test/live.test.ts`
- `apps/mobile/test/organization.test.ts`
- `docs/PROGRESS_LOG.md`
- `docs/architecture/organization-settings.md`
- `packages/core/src/access/policy.ts`
- `scripts/clock-reconnect-smoke.cjs`
- `scripts/organization-browser-smoke.cjs`
- `supabase/migrations/20261229000000_organization_settings.sql`
- `supabase/tests/organization_settings.test.sql`

## 2026-12-31 06:41:49 UTC — Organization settings, activity tags and daily working hours

OpenAI Codex for the repository owner on `redesign/manager-workspace`. Parent `cb4092f329a30bb34a11098882b2f5ab80173679`. No issue or pull request was supplied.

### Scope and status

Implemented the desktop-first workspace update and tested it locally with fictional data. This covers phase 0 workspace authorization, employee lifecycle, workforce time and attendance, phase 1 review evidence, and the manager workspace scan items 5, 7, 9, 12, 15 and 18–21.

- Organization administrators choose which clock activities to show and which count toward work. Regular work remains paid. Break, Special Project, Coaching and Meeting start paid. Lunch starts unpaid. Each accepted tag retains its original status. Version checks protect both stale edits and offline retries. The server assigns reconnect time.
- Working hours use one schedule day per row. They show time, planned leave, activity durations, split overtime, local night, rest-day and holiday time, absence and excess gaps. Deductible time is limited to late plus undertime. Supervisor proposals require an in-chain Manager decision. In-chain Managers can issue directly. The signed change and original punches remain separate. Daily and weekly views use corrected bounds and immutable evidence for closed audits. Historical amounts stay outside the team response and the hours-only exports.
- The desktop organization workspace adds role restrictions, company locations, employee fields and numbering, bulk employee changes, hierarchy, custom views, table downloads and department dashboards. The planner, HR operations and identity routes include their own restricted demo and server adapters. Saved role names cannot confer fixed Manager privileges. More groups navigation by purpose. Sign-out clears the protected navigator.
- No hosted migration, provisioning, staff data import, payments, filing or accounting release. The public site continues to require fictional information. There are no dependency changes.

### Acceptance and evidence

- `npm run verify` passed TypeScript, zero-warning lint, the web configuration test, 322 mobile tests and 161 core tests. The first lint run found duplicate imports and non-strict comparisons. Fixed both. `npm run test:coverage -w @nforce/core` passed with 98.30% statements and 91.24% branches.
- `npm run test:db` on disposable PostgreSQL ran 59 migration files and 45 SQL test files, isolation and classification checks and independent-connection tests. Targeted daily, activity, workforce and audit fixtures also passed separately. They cover two organizations, denial outside the reporting line, private evidence, stale decisions, precise boundaries, rule changes, idempotent retries and locked payroll replay. No real workspace was connected.
- `npm run build:web` and Expo iOS and Android exports succeeded. These are bundle exports. Native installation and real identity-provider assurance remain open. Chromium checked the fictional web export at 320, 390, 1440 and 1512 pixels across the scripts below. A frozen test clock could prevent tab animations from finishing. Advancing the simulated clock fixed repeated startup checks. Fixed checked-state exposure and adjusted the security test to reopen the account after local sign-out.
- Local browser scripts exercised the manager workspace, security challenge, role-specific payslip visibility, HR, operations, company setup, planning, approval, reversal and completed audit history. A synthetic Supabase build checked workspace recovery, offline clock-in and a Meeting tag with no client timestamps. The HR check timed out under concurrent load and passed separately. A test initially chose the planner navigation instead of the report week. Selecting the report week confirmed the published 10:00–19:00 duty in both My team and the day view. The hours script captures the changed views as `hours-rules.png`, `hours-lunch.png`, `hours-all.png`, `hours-proposal.png`, `hours-recomputed.png`, `hours-frozen.png` and `hours.xlsx` under `NFORCE_EVIDENCE`. The baseline and new evidence remain local. No screenshots or documents containing personal data are published.
- A one-hour approved extension into night time produced 30 minutes of night hours. A direct reduction of 15 minutes reduced that value to 15. Spreadsheet cells contained numeric durations. Hours exports and the manager projection excluded salary and tax fields. The guide records the steps and default settings.

### Release and recovery

The hosted schema remains pending at the owner's request. Keep accounting locks, certified tax periods, external payment, government and ledger connections gated until the payroll and security owners approve staging evidence. There is no production database or approved external test provider. Use the fictional static build without backend settings. Confirm real device recovery, tenant volume, MFA, SSO, retention, leave and labor policies, backup restoration and independent review before live use. No independent reviewer signed off this change. Revert the client build or restore the previous demo alias if a release check fails. Preserve immutable audit records, pause writes and use a reviewed forward fix or verified backup if a future migration needs recovery. GitHub checks and deployment state require separate verification after publication.

### Files in this change

- `README.md`
- `apps/mobile/src/app/(tabs)/clock/index.tsx`
- `apps/mobile/src/app/(tabs)/home/index.tsx`
- `apps/mobile/src/app/(tabs)/more/_layout.tsx`
- `apps/mobile/src/app/(tabs)/more/attendance.tsx`
- `apps/mobile/src/app/(tabs)/more/customize.tsx`
- `apps/mobile/src/app/(tabs)/more/index.tsx`
- `apps/mobile/src/app/(tabs)/more/organization.tsx`
- `apps/mobile/src/app/(tabs)/more/payroll-audits.tsx`
- `apps/mobile/src/app/(tabs)/more/payroll.tsx`
- `apps/mobile/src/app/(tabs)/more/people-ops.tsx`
- `apps/mobile/src/app/(tabs)/more/people.tsx`
- `apps/mobile/src/app/(tabs)/more/person/[id].tsx`
- `apps/mobile/src/app/(tabs)/more/planner.tsx`
- `apps/mobile/src/app/(tabs)/more/security.tsx`
- `apps/mobile/src/app/(tabs)/more/team.tsx`
- `apps/mobile/src/app/(tabs)/schedule/index.tsx`
- `apps/mobile/src/app/_layout.tsx`
- `apps/mobile/src/app/sign-in.tsx`
- `apps/mobile/src/components/ActivityPolicy.tsx`
- `apps/mobile/src/components/ApprovalTable.tsx`
- `apps/mobile/src/components/CompanyStructure.tsx`
- `apps/mobile/src/components/DataTable.tsx`
- `apps/mobile/src/components/DepartmentDashboards.tsx`
- `apps/mobile/src/components/DeskChoices.tsx`
- `apps/mobile/src/components/DesktopHome.tsx`
- `apps/mobile/src/components/DirectoryBatchPanel.tsx`
- `apps/mobile/src/components/GridTable.tsx`
- `apps/mobile/src/components/HourDetail.tsx`
- `apps/mobile/src/components/HoursTable.tsx`
- `apps/mobile/src/components/ListView.tsx`
- `apps/mobile/src/components/MyTeam.tsx`
- `apps/mobile/src/components/OrganizationTime.tsx`
- `apps/mobile/src/components/PayrollDisputeDashboard.tsx`
- `apps/mobile/src/components/ReportTasks.tsx`
- `apps/mobile/src/components/ReportingChart.tsx`
- `apps/mobile/src/components/RoleProfiles.tsx`
- `apps/mobile/src/components/Sidebar.tsx`
- `apps/mobile/src/components/TableTools.tsx`
- `apps/mobile/src/components/TimeWorkspace.tsx`
- `apps/mobile/src/components/TimesheetTable.tsx`
- `apps/mobile/src/components/Touchable.tsx`
- `apps/mobile/src/components/Workspace.tsx`
- `apps/mobile/src/components/identityAccessChallenge.tsx`
- `apps/mobile/src/components/identityAccessGuard.tsx`
- `apps/mobile/src/components/identityAccessLogin.tsx`
- `apps/mobile/src/components/identityAccessPolicy.tsx`
- `apps/mobile/src/components/peopleOpsBenefits.tsx`
- `apps/mobile/src/components/peopleOpsHiring.tsx`
- `apps/mobile/src/components/peopleOpsKit.tsx`
- `apps/mobile/src/components/peopleOpsRecords.tsx`
- `apps/mobile/src/components/rosterPlanner.tsx`
- `apps/mobile/src/components/rosterPlannerCoverage.tsx`
- `apps/mobile/src/components/rosterPlannerDrag.tsx`
- `apps/mobile/src/components/rosterPlannerDrag.web.tsx`
- `apps/mobile/src/components/rosterPlannerEditor.tsx`
- `apps/mobile/src/components/rosterPlannerHistory.tsx`
- `apps/mobile/src/components/rosterPlannerText.ts`
- `apps/mobile/src/data/clockRecovery.ts`
- `apps/mobile/src/data/demoHours.ts`
- `apps/mobile/src/data/demoWorkforce.ts`
- `apps/mobile/src/data/directoryBatch.ts`
- `apps/mobile/src/data/hourEdits.ts`
- `apps/mobile/src/data/hourLedger.ts`
- `apps/mobile/src/data/hourQueries.ts`
- `apps/mobile/src/data/identityAccess.ts`
- `apps/mobile/src/data/identityAccessDemo.ts`
- `apps/mobile/src/data/identityAccessLive.ts`
- `apps/mobile/src/data/liveApi.ts`
- `apps/mobile/src/data/mockApi.ts`
- `apps/mobile/src/data/organization.ts`
- `apps/mobile/src/data/payslipUnicodePdf.ts`
- `apps/mobile/src/data/peopleOps.ts`
- `apps/mobile/src/data/peopleOpsDemo.ts`
- `apps/mobile/src/data/peopleOpsLive.ts`
- `apps/mobile/src/data/peopleOpsQueries.ts`
- `apps/mobile/src/data/publishedRoster.ts`
- `apps/mobile/src/data/queries.ts`
- `apps/mobile/src/data/resource.ts`
- `apps/mobile/src/data/roleProfiles.ts`
- `apps/mobile/src/data/rosterPlanner.ts`
- `apps/mobile/src/data/rosterPlannerDemo.ts`
- `apps/mobile/src/data/rosterPlannerLive.ts`
- `apps/mobile/src/data/rosterPlannerOverlay.ts`
- `apps/mobile/src/data/rosterPlannerQueries.ts`
- `apps/mobile/src/data/savedViews.ts`
- `apps/mobile/src/data/structure.ts`
- `apps/mobile/src/data/tableDownload.ts`
- `apps/mobile/src/data/tablePdf.ts`
- `apps/mobile/src/data/types.ts`
- `apps/mobile/src/data/workbook.ts`
- `apps/mobile/src/data/workforce.ts`
- `apps/mobile/src/data/workforceQueries.ts`
- `apps/mobile/src/i18n/copy.ts`
- `apps/mobile/src/i18n/en.ts`
- `apps/mobile/src/i18n/es.ts`
- `apps/mobile/src/i18n/fil.ts`
- `apps/mobile/src/i18n/hours.ts`
- `apps/mobile/src/i18n/identityAccess.ts`
- `apps/mobile/src/i18n/peopleOps.ts`
- `apps/mobile/src/state/listViews.ts`
- `apps/mobile/test/hourLedger.test.ts`
- `apps/mobile/test/identityAccess.test.ts`
- `apps/mobile/test/peopleOps.test.ts`
- `apps/mobile/test/roleProfiles.test.ts`
- `apps/mobile/test/rosterPlanner.test.ts`
- `apps/mobile/test/structure.test.ts`
- `docs/PROGRESS_LOG.md`
- `docs/release/organization-hours.md`
- `docs/release/workspace-backlog.csv`
- `scripts/clock-reconnect-smoke.cjs`
- `scripts/identityAccess-browser-smoke.cjs`
- `scripts/operations-browser-smoke.cjs`
- `scripts/peopleOps-browser-smoke.cjs`
- `scripts/planner-browser-smoke.cjs`
- `scripts/workforce-browser-smoke.cjs`
- `scripts/working-hours-browser-smoke.cjs`
- `supabase/migrations/20261229010000_access_profiles.sql`
- `supabase/migrations/20261229020000_company_structure.sql`
- `supabase/migrations/20261229021000_directory_batches.sql`
- `supabase/migrations/20261229022000_personal_views.sql`
- `supabase/migrations/20261229030000_rosterPlanner.sql`
- `supabase/migrations/20261229040000_identityAccess.sql`
- `supabase/migrations/20261229050000_peopleOps.sql`
- `supabase/migrations/20261231000000_clock_activities.sql`
- `supabase/migrations/20261231010000_schedule_corrections.sql`
- `supabase/migrations/20261231020000_daily_working_hours.sql`
- `supabase/tests/access_profiles.test.sql`
- `supabase/tests/clock_activities.test.sql`
- `supabase/tests/company_structure.test.sql`
- `supabase/tests/daily_working_hours.test.sql`
- `supabase/tests/directory_batch.test.sql`
- `supabase/tests/identityAccess.test.sql`
- `supabase/tests/payroll_audit.test.sql`
- `supabase/tests/peopleOps.test.sql`
- `supabase/tests/personal_views.test.sql`
- `supabase/tests/rosterPlanner.test.sql`

## 2026-12-31 22:23:53 UTC — Desktop workforce and payroll review candidate

OpenAI Codex for the repository owner on `redesign/manager-workspace`. Parent `cb4092f329a30bb34a11098882b2f5ab80173679`. No PR or issue supplied. This record extends the earlier local candidate above. All 207 files below form one proposed commit with 140 additions and 67 modifications. No file deletions, dependency changes, new secrets, hosted migrations or external payment operations.

### Scope and acceptance

Implemented and verified locally for the manager workspace scan items 5–7, 9–10, 12–13 and 15–23. This covers workforce time, employee access, sales, operations and HR, plus the bounded PH P0 and P1 accounting evidence chain. Hosted readiness is a separate release decision.

- Employees filter personal hours. A scoped picker fetches only reporting labels for reviewers. The desktop hours table pins dates, headings and totals. Search by employee or manager and filter dates, status, clock activity and time categories. Matching dates and totals carry into downloads. Team results contain time and controlled findings. Fixed Supervisors propose changes and eligible Managers can approve or issue them directly. Underlying attendance and locked results stay immutable.
- Organizations can choose paid and available clock activities. Unpaid time pauses work once. Paid status is captured with the tag. Schedule, half-day leave, clock targets and worked-hour previews use the published duty and the applicable lunch setting. When only a meal duration is known, the unobserved allowance is placed at mid-shift for suggested corrections and partial-day deductions. Actual pauses and worked intervals take precedence.
- Clock recovery accepts one sequence of up to 24 actions. The server checks the account, active shift, policy, receipt and valid transitions. New punches use server time on reconnect. Web recovery is limited to the open page. Existing punches retain their original timestamps.
- Future ordinary routing, batched decisions, in-app reminder and escalation rules, keyboard search, performance reviews, account limits and sales credit history have scoped screens and server checks. Sales credit never posts compensation. See the [department guide](product/department-workflows.md).
- Independent weekly reconciliation, submit, lock, approved-source posting, one undispatched weekly supplemental dispute correction and read-only payment checks are available for controlled acceptance. Private grants start empty. No public action opens an accounting period. The PH evidence window, release checks and approval requirements remain in force. See [controlled payroll checks](architecture/manager-workspace.md#controlled-payroll-checks).

### Verification before publication

- `npm run verify` passed type checking, zero-warning lint, one web test, 354 mobile tests and 164 core tests. `npm run test:coverage -w @nforce/core` passed with 98.10% statements, 91.26% branches, 97.95% functions and 98.91% lines. `node --test scripts/ph-2316-envelope.test.mjs` passed.
- `npm run test:db` passed 67 migrations and 52 SQL test files in disposable PostgreSQL, five exact differential fixtures, transaction contention, retry and rollback checks, and a synthetic backup and restore. Restored receipts, activity flags, access controls and historical records were checked. No hosted schema or real profile was accessed.
- `npm run build:web` produced the sample bundle. Expo exports for iOS and Android succeeded. Chromium ran the 12 local sample scripts in this change, including the existing P0.6 check, plus the week-review and reconnect scripts against a separate simulated backend. These covered phone layouts, desktop navigation, role isolation, schedules, approvals, organization settings and a four-action reconnect sequence. The simulated build is excluded from public deployment.
- A visual review exposed a disappearing date column even though its sticky heading passed the original test. Updated the row container and checked an actual date cell at the bottom right of a 31-day report. The first filter smoke also counted unrelated buttons during navigation. The test now waits for the target table. A half-day roster was deducting lunch twice, and an assigned duty with approved leave used weekly defaults. New failing examples now pass for both lunch settings, custom duties and an odd-minute overnight shift. An intermediate check caught an unused binding and another ran against a filter test before its implementation. Both were resolved before the full rerun.
- Reproducible local evidence includes `hours-personal.png`, `hours-month.png`, `hours-filtered.png`, `hours-recomputed.png`, `hours-frozen.png` and `filtered-hours.xlsx` from `scripts/working-hours-browser-smoke.cjs`. The filtered workbook held exactly one matching date plus its header and total. Sample screenshots and generated artifacts are excluded from the repository.

### Release conditions and recovery

The release owner approved publication of these 207 files on the public redesign branch. All 18 added migrations remain pending for hosted environments. The separate public demo uses a static export with sample records and no configured backend. Roll it back by restoring the previous verified static deployment. For a future live release, preserve immutable records and suspend writes before a reviewed recovery or forward fix. Reconcile all interrupted clocks, approvals and posted revisions before resuming. Monitor stale evidence, failed synchronization, unauthorized requests and journal holds.

No independent production review has been recorded. The release owner and organization administrators still need an authorized hosted workspace, real authentication and device tests, representative load, provider recovery and incident drills. Payroll and legal reviewers must approve any use beyond the bounded PH acceptance evidence. Finance must select and test payment, filing and external ledger providers. No production payroll, disbursement, filing or live data migration is claimed.

### Combined file inventory

- `README.md`
- `apps/mobile/src/app/(tabs)/clock/index.tsx`
- `apps/mobile/src/app/(tabs)/home/index.tsx`
- `apps/mobile/src/app/(tabs)/more/_layout.tsx`
- `apps/mobile/src/app/(tabs)/more/attendance.tsx`
- `apps/mobile/src/app/(tabs)/more/crm.tsx`
- `apps/mobile/src/app/(tabs)/more/customize.tsx`
- `apps/mobile/src/app/(tabs)/more/index.tsx`
- `apps/mobile/src/app/(tabs)/more/notifications.tsx`
- `apps/mobile/src/app/(tabs)/more/organization.tsx`
- `apps/mobile/src/app/(tabs)/more/payroll-audits.tsx`
- `apps/mobile/src/app/(tabs)/more/payroll.tsx`
- `apps/mobile/src/app/(tabs)/more/people-ops.tsx`
- `apps/mobile/src/app/(tabs)/more/people.tsx`
- `apps/mobile/src/app/(tabs)/more/performance.tsx`
- `apps/mobile/src/app/(tabs)/more/person/[id].tsx`
- `apps/mobile/src/app/(tabs)/more/planner.tsx`
- `apps/mobile/src/app/(tabs)/more/security.tsx`
- `apps/mobile/src/app/(tabs)/more/team.tsx`
- `apps/mobile/src/app/(tabs)/schedule/index.tsx`
- `apps/mobile/src/app/_layout.tsx`
- `apps/mobile/src/app/request-overtime.tsx`
- `apps/mobile/src/app/request-time-off.tsx`
- `apps/mobile/src/app/sign-in.tsx`
- `apps/mobile/src/components/AccountingReview.tsx`
- `apps/mobile/src/components/ActivityPolicy.tsx`
- `apps/mobile/src/components/ApprovalRouting.tsx`
- `apps/mobile/src/components/ApprovalTable.tsx`
- `apps/mobile/src/components/BatchApprovals.tsx`
- `apps/mobile/src/components/ClockQueue.tsx`
- `apps/mobile/src/components/ClockSync.tsx`
- `apps/mobile/src/components/CompanyStructure.tsx`
- `apps/mobile/src/components/DataTable.tsx`
- `apps/mobile/src/components/DepartmentDashboards.tsx`
- `apps/mobile/src/components/DeskChoices.tsx`
- `apps/mobile/src/components/DesktopHome.tsx`
- `apps/mobile/src/components/DirectoryBatchPanel.tsx`
- `apps/mobile/src/components/GridTable.tsx`
- `apps/mobile/src/components/HourDetail.tsx`
- `apps/mobile/src/components/HourViewport.tsx`
- `apps/mobile/src/components/HourViewport.web.tsx`
- `apps/mobile/src/components/HoursTable.tsx`
- `apps/mobile/src/components/ListView.tsx`
- `apps/mobile/src/components/MyTeam.tsx`
- `apps/mobile/src/components/OperationsPanel.tsx`
- `apps/mobile/src/components/OrganizationTime.tsx`
- `apps/mobile/src/components/PaymentChecks.tsx`
- `apps/mobile/src/components/PayrollDisputeDashboard.tsx`
- `apps/mobile/src/components/PostingReview.tsx`
- `apps/mobile/src/components/ReportTasks.tsx`
- `apps/mobile/src/components/ReportingChart.tsx`
- `apps/mobile/src/components/RoleProfiles.tsx`
- `apps/mobile/src/components/SalesOps.tsx`
- `apps/mobile/src/components/Sidebar.tsx`
- `apps/mobile/src/components/TableFilters.tsx`
- `apps/mobile/src/components/TableTools.tsx`
- `apps/mobile/src/components/TimeWorkspace.tsx`
- `apps/mobile/src/components/TimesheetTable.tsx`
- `apps/mobile/src/components/Touchable.tsx`
- `apps/mobile/src/components/WeekReviewPanel.tsx`
- `apps/mobile/src/components/Workspace.tsx`
- `apps/mobile/src/components/WorkspaceSearch.tsx`
- `apps/mobile/src/components/identityAccessChallenge.tsx`
- `apps/mobile/src/components/identityAccessGuard.tsx`
- `apps/mobile/src/components/identityAccessLogin.tsx`
- `apps/mobile/src/components/identityAccessPolicy.tsx`
- `apps/mobile/src/components/peopleOpsBenefits.tsx`
- `apps/mobile/src/components/peopleOpsHiring.tsx`
- `apps/mobile/src/components/peopleOpsKit.tsx`
- `apps/mobile/src/components/peopleOpsRecords.tsx`
- `apps/mobile/src/components/rosterPlanner.tsx`
- `apps/mobile/src/components/rosterPlannerCoverage.tsx`
- `apps/mobile/src/components/rosterPlannerDrag.tsx`
- `apps/mobile/src/components/rosterPlannerDrag.web.tsx`
- `apps/mobile/src/components/rosterPlannerEditor.tsx`
- `apps/mobile/src/components/rosterPlannerHistory.tsx`
- `apps/mobile/src/components/rosterPlannerText.ts`
- `apps/mobile/src/data/approvalRouting.ts`
- `apps/mobile/src/data/clockRecovery.ts`
- `apps/mobile/src/data/clockSequence.ts`
- `apps/mobile/src/data/demoHours.ts`
- `apps/mobile/src/data/demoWorkforce.ts`
- `apps/mobile/src/data/directoryBatch.ts`
- `apps/mobile/src/data/hourEdits.ts`
- `apps/mobile/src/data/hourLedger.ts`
- `apps/mobile/src/data/hourQueries.ts`
- `apps/mobile/src/data/identityAccess.ts`
- `apps/mobile/src/data/identityAccessDemo.ts`
- `apps/mobile/src/data/identityAccessLive.ts`
- `apps/mobile/src/data/liveApi.ts`
- `apps/mobile/src/data/liveDataset.ts`
- `apps/mobile/src/data/mockApi.ts`
- `apps/mobile/src/data/organization.ts`
- `apps/mobile/src/data/payslipUnicodePdf.ts`
- `apps/mobile/src/data/peopleOps.ts`
- `apps/mobile/src/data/peopleOpsDemo.ts`
- `apps/mobile/src/data/peopleOpsLive.ts`
- `apps/mobile/src/data/peopleOpsQueries.ts`
- `apps/mobile/src/data/performance.ts`
- `apps/mobile/src/data/performanceDemo.ts`
- `apps/mobile/src/data/postingReview.ts`
- `apps/mobile/src/data/publishedRoster.ts`
- `apps/mobile/src/data/queries.ts`
- `apps/mobile/src/data/reconciliation.ts`
- `apps/mobile/src/data/reportLookup.ts`
- `apps/mobile/src/data/resource.ts`
- `apps/mobile/src/data/roleProfiles.ts`
- `apps/mobile/src/data/rosterPlanner.ts`
- `apps/mobile/src/data/rosterPlannerDemo.ts`
- `apps/mobile/src/data/rosterPlannerLive.ts`
- `apps/mobile/src/data/rosterPlannerOverlay.ts`
- `apps/mobile/src/data/rosterPlannerQueries.ts`
- `apps/mobile/src/data/salesOps.ts`
- `apps/mobile/src/data/salesOpsDemo.ts`
- `apps/mobile/src/data/savedViews.ts`
- `apps/mobile/src/data/structure.ts`
- `apps/mobile/src/data/tableDownload.ts`
- `apps/mobile/src/data/tablePdf.ts`
- `apps/mobile/src/data/types.ts`
- `apps/mobile/src/data/weekReview.ts`
- `apps/mobile/src/data/workbook.ts`
- `apps/mobile/src/data/workforce.ts`
- `apps/mobile/src/data/workforceQueries.ts`
- `apps/mobile/src/i18n/copy.ts`
- `apps/mobile/src/i18n/en.ts`
- `apps/mobile/src/i18n/es.ts`
- `apps/mobile/src/i18n/fil.ts`
- `apps/mobile/src/i18n/hours.ts`
- `apps/mobile/src/i18n/identityAccess.ts`
- `apps/mobile/src/i18n/peopleOps.ts`
- `apps/mobile/src/state/listViews.ts`
- `apps/mobile/test/approvalRouting.test.ts`
- `apps/mobile/test/clockSequence.test.ts`
- `apps/mobile/test/hourLedger.test.ts`
- `apps/mobile/test/identityAccess.test.ts`
- `apps/mobile/test/live.test.ts`
- `apps/mobile/test/peopleOps.test.ts`
- `apps/mobile/test/performance.test.ts`
- `apps/mobile/test/postingReview.test.ts`
- `apps/mobile/test/reconciliation.test.ts`
- `apps/mobile/test/reportLookup.test.ts`
- `apps/mobile/test/roleProfiles.test.ts`
- `apps/mobile/test/rosterPlanner.test.ts`
- `apps/mobile/test/salesOps.test.ts`
- `apps/mobile/test/structure.test.ts`
- `apps/mobile/test/weekReview.test.ts`
- `docs/PROGRESS_LOG.md`
- `docs/architecture/manager-workspace.md`
- `docs/product/department-workflows.md`
- `docs/release/organization-hours.md`
- `docs/release/workspace-backlog.csv`
- `packages/core/src/approvals/chain.ts`
- `packages/core/src/attendance/attendance.ts`
- `packages/core/src/time/time.ts`
- `packages/core/test/approvals.test.ts`
- `packages/core/test/attendance.test.ts`
- `scripts/approval-routing-browser-smoke.cjs`
- `scripts/clock-reconnect-smoke.cjs`
- `scripts/desktop-search-browser-smoke.cjs`
- `scripts/identityAccess-browser-smoke.cjs`
- `scripts/operations-browser-smoke.cjs`
- `scripts/peopleOps-browser-smoke.cjs`
- `scripts/performance-browser-smoke.cjs`
- `scripts/planner-browser-smoke.cjs`
- `scripts/sales-ops-browser-smoke.cjs`
- `scripts/test-db.sh`
- `scripts/week-review-browser-smoke.cjs`
- `scripts/workforce-browser-smoke.cjs`
- `scripts/working-hours-browser-smoke.cjs`
- `supabase/migrations/20261229010000_access_profiles.sql`
- `supabase/migrations/20261229020000_company_structure.sql`
- `supabase/migrations/20261229021000_directory_batches.sql`
- `supabase/migrations/20261229022000_personal_views.sql`
- `supabase/migrations/20261229030000_rosterPlanner.sql`
- `supabase/migrations/20261229040000_identityAccess.sql`
- `supabase/migrations/20261229050000_peopleOps.sql`
- `supabase/migrations/20261231000000_clock_activities.sql`
- `supabase/migrations/20261231010000_schedule_corrections.sql`
- `supabase/migrations/20261231020000_daily_working_hours.sql`
- `supabase/migrations/20261231030000_clock_sequence.sql`
- `supabase/migrations/20261231040000_week_review.sql`
- `supabase/migrations/20261231050000_payroll_posting.sql`
- `supabase/migrations/20261231060000_approval_routing.sql`
- `supabase/migrations/20261231070000_report_lookup.sql`
- `supabase/migrations/20261231080000_performance.sql`
- `supabase/migrations/20261231090000_sales_ops.sql`
- `supabase/migrations/20261231100000_reconciliation.sql`
- `supabase/tests/access_profiles.test.sql`
- `supabase/tests/approval_routing.test.sql`
- `supabase/tests/clock_activities.test.sql`
- `supabase/tests/clock_sequence.test.sql`
- `supabase/tests/company_structure.test.sql`
- `supabase/tests/daily_working_hours.test.sql`
- `supabase/tests/directory_batch.test.sql`
- `supabase/tests/identityAccess.test.sql`
- `supabase/tests/payroll_audit.test.sql`
- `supabase/tests/payroll_posting.test.sql`
- `supabase/tests/peopleOps.test.sql`
- `supabase/tests/performance.test.sql`
- `supabase/tests/personal_views.test.sql`
- `supabase/tests/recovery_inventory.sql`
- `supabase/tests/recovery_seed.sql`
- `supabase/tests/recovery_verify.sql`
- `supabase/tests/report_lookup.test.sql`
- `supabase/tests/rosterPlanner.test.sql`
- `supabase/tests/sales_ops.test.sql`
- `supabase/tests/week_review.test.sql`

## 2027-01-01 20:57 UTC — Organization controls, hours and payroll review

OpenAI Codex for the repository owner on `redesign/manager-workspace`. Parent `9c8b9a4a99dad116220e5b33bf4a230801b2aae8`. No open PR was found for this branch. No issue was supplied. This entry covers one commit with 61 additions and 72 modifications. There are no deletions. The [workspace scan](release/workspace-backlog.csv) tracks requirements 1 and 5–23 across organization administration, workforce management, HR, security, payroll and operations. The release retains the P0 and P1.5 accounting controls.

### Implementation and acceptance

Implemented and verified locally. Hosted migration and production activation remain pending.

- Use the [hours guide](release/organization-hours.md) to configure paid status, stable activity identifiers, names, visibility, regular minutes, overtime and night hours. Check that active tags keep their original status, that drafts survive switching tabs and that earlier weekly patterns and meals retain their effective dates.
- Compare team totals or daily rows across authorized employees. Validate inclusive filters, selected export columns and an adjustment from a schedule. Supervisors submit. A current in-chain Manager can approve or issue directly. Employees receive their own results. Team responses exclude amounts, private notes and banking data. Shared departments or a prior reviewer assignment alone never grant access.
- Keep original attendance and corrections separate. Attendance, timesheets and team reports use approved intervals. The daily overtime threshold spans midnight. Night, holiday and rest-day minutes follow the actual local interval or the frozen classification. Deductible time includes only late and undertime.
- Combine custom profiles, retaining all restrictions. Recheck access after a transfer, login, profile or membership change. Sensitive output and delayed edits are scoped to the current workspace. Diagnostic warnings use fixed categories. Recovery links lose their URL fragments and a reset session cannot open workspaces.
- Persist pending clock receipts in supported secure browser storage or the native vault. A new session requires manual review. The server timestamps new events on reconnect. An idempotent replay keeps the original timestamp.
- Review proposed multi-line payroll corrections without changing a released record. The [Philippine evidence review](release/ph-readiness.md) describes the site and calendar checks, held annual exercises and outstanding independent review. A synthetic bank, filing and ledger rehearsal exercises competing claims and lost acknowledgments. Optional notification delivery requires verified private bindings. Neither system has a configured destination.

### Evidence before commit

- `npm run verify` passed type checking, zero-warning lint, 431 mobile tests, 168 core tests and five Node test files. `node --test --test-isolation=none scripts/check-sample.test.cjs scripts/check-web-config.test.cjs scripts/notification-delivery.test.mjs scripts/provider-rehearsal.test.mjs scripts/ph-2316-envelope.test.mjs` counted 21 passing cases in those five files. The combined count is 620. `npm run test:coverage -w @nforce/core` passed with 98.93% line and 91.53% branch coverage.
- `npm run test:db` applied 77 migrations in disposable PostgreSQL. All 59 SQL test files passed along with five exact P1.5 differential matches, concurrency checks and backup restoration. One fictional overnight shift retained 525 original minutes, a 15-minute approved correction, 540 worked minutes, 420 night minutes and 60 OT minutes. Replay preserved one journal and private release. Transferring the employee removed prior reporting access. Six simulated provider items matched with one recovered bank receipt.
- `npm run build:demo` produced 74 static files and passed the sample check. `node scripts/check-sample.cjs` rejected a separate simulated-backend export. `npx expo export --platform ios` and `npx expo export --platform android` with separate temporary output directories succeeded. These are JavaScript and asset exports. No signed store build or physical device was tested.
- From `apps/mobile`, `NFORCE_MEASURE_HOURS=1 ../../node_modules/.bin/vitest run test/teamHours.test.ts --maxWorkers=1 --reporter=verbose` passed. The synthetic calculation, 50,000 daily rows and 1,000-person workbook case took 7.92 seconds on one local run. It excludes network, server execution and browser rendering. Measure real tenant scale in staging.
- Browser evidence uses isolated loopback Chromium with reduced motion and fictional records. Run each named script with `node scripts/<name>.cjs` as described in the [manager guide](architecture/manager-workspace.md#installation-and-checks). The sample checks passed for `p0-6-browser-smoke`, `working-hours-browser-smoke`, `planner-browser-smoke`, `workforce-browser-smoke`, `desktop-search-browser-smoke`, `approval-routing-browser-smoke`, `performance-browser-smoke`, `sales-ops-browser-smoke`, `organization-browser-smoke`, `identityAccess-browser-smoke`, `peopleOps-browser-smoke`, `operations-browser-smoke`, `organization-hours-browser-smoke`. The separate simulated export passed `clock-reconnect-smoke`, `week-review-browser-smoke` and `recovery-browser-smoke`. Coverage includes 320, 390, 1,440 and 1,512 pixel layouts, keyboard search, label and filter checks, approvals, profile access and downloads. Reproducible local evidence includes `hours-catalog.png`, `hours-thresholds.png`, `hours-comparison.png`, `team-days.xlsx` and `hours-private-review.png`. Screenshots and downloads are excluded from the repository.
- Regression tests first reproduced incorrect holiday and rest-day totals, lost seconds at night boundaries, delayed demo edits crossing personas and workspace reads during password recovery. The implementation was corrected and the checks passed on rerun. The dependency audit originally reported advisories. Updated locked versions of js-yaml, ua-parser-js and ws. `npm audit --json --ignore-scripts --package-lock-only --registry=https://registry.npmjs.org` then reported zero known vulnerabilities. No direct runtime dependency was added.

### Remaining work and recovery

The ten new SQL files are source only for hosted environments. The database owner must approve and rehearse the upgrade and restore, then verify hosted identity, revocation and access across separate tenants. Device accessibility, sign-in, native recovery and production load remain unverified. Payroll, accounting and counsel must independently validate applicable rules. The January 1 through November 24, 2026 posting evidence range remains in place. No provider, filing, settlement, external ledger writer, message delivery job or production payroll is active. No independent production sign-off has been recorded.

See the [operations guide](release/workspace-operations.md) for the static demo check, worker settings, monitoring and recovery. Restore the prior static release if needed. For a hosted incident stop writes, preserve immutable receipts, verify a separate restore and reconcile outstanding decisions before resuming. No change to repository protections, CI configuration or the main branch is included.

### Added files

- `apps/mobile/src/components/NotificationDelivery.tsx`
- `apps/mobile/src/components/PayrollCorrections.tsx`
- `apps/mobile/src/components/PayrollReadiness.tsx`
- `apps/mobile/src/components/ProviderRehearsal.tsx`
- `apps/mobile/src/components/TeamHours.tsx`
- `apps/mobile/src/data/demoCorrections.ts`
- `apps/mobile/src/data/notificationDelivery.ts`
- `apps/mobile/src/data/payrollCorrections.ts`
- `apps/mobile/src/data/payrollReadiness.ts`
- `apps/mobile/src/data/providerRehearsal.ts`
- `apps/mobile/src/data/reportTime.ts`
- `apps/mobile/src/data/sessionOperation.ts`
- `apps/mobile/src/data/teamHours.ts`
- `apps/mobile/src/data/webClockStorage.ts`
- `apps/mobile/test/activityCatalog.test.ts`
- `apps/mobile/test/clockRecovery.test.ts`
- `apps/mobile/test/clockRecoveryNative.test.ts`
- `apps/mobile/test/clockRecoveryWeb.test.ts`
- `apps/mobile/test/effectiveSchedules.test.ts`
- `apps/mobile/test/notificationDelivery.test.ts`
- `apps/mobile/test/payrollCorrections.test.ts`
- `apps/mobile/test/payrollReadiness.test.ts`
- `apps/mobile/test/providerRehearsal.test.ts`
- `apps/mobile/test/reportTime.test.ts`
- `apps/mobile/test/roleProfilesMulti.test.ts`
- `apps/mobile/test/sessionOperation.test.ts`
- `apps/mobile/test/teamHours.test.ts`
- `docs/release/ph-readiness.md`
- `docs/release/workspace-operations.md`
- `scripts/check-sample.cjs`
- `scripts/check-sample.test.cjs`
- `scripts/notification-delivery.mjs`
- `scripts/notification-delivery.test.mjs`
- `scripts/organization-hours-browser-smoke.cjs`
- `scripts/provider-rehearsal.mjs`
- `scripts/provider-rehearsal.test.mjs`
- `scripts/provider-roundtrip.mjs`
- `scripts/recovery-browser-smoke.cjs`
- `supabase/migrations/20270101000000_effective_schedules.sql`
- `supabase/migrations/20270101010000_activity_catalog.sql`
- `supabase/migrations/20270101020000_team_hours.sql`
- `supabase/migrations/20270101050000_access_profiles.sql`
- `supabase/migrations/20270101060000_notification_delivery.sql`
- `supabase/migrations/20270101070000_payroll_corrections.sql`
- `supabase/migrations/20270101080000_ph_rule_coverage.sql`
- `supabase/migrations/20270101090000_provider_rehearsal.sql`
- `supabase/migrations/20270101100000_reporting_privacy.sql`
- `supabase/migrations/20270101110000_time_report_inputs.sql`
- `supabase/tests/access_profiles_multi.test.sql`
- `supabase/tests/close_helpers.sql`
- `supabase/tests/close_seed.sql`
- `supabase/tests/close_verify.sql`
- `supabase/tests/effective_schedules.test.sql`
- `supabase/tests/notification_delivery.test.sql`
- `supabase/tests/payroll_corrections.test.sql`
- `supabase/tests/payroll_week_evidence.sql`
- `supabase/tests/ph_rule_coverage.test.sql`
- `supabase/tests/provider_race_seed.sql`
- `supabase/tests/provider_rehearsal_fixture.sql`
- `supabase/tests/provider_rehearsal.test.sql`
- `supabase/tests/reporting_privacy.test.sql`

### Modified files

- `apps/mobile/src/app/_layout.tsx`
- `apps/mobile/src/app/(tabs)/clock/index.tsx`
- `apps/mobile/src/app/(tabs)/more/notifications.tsx`
- `apps/mobile/src/app/(tabs)/more/organization.tsx`
- `apps/mobile/src/app/(tabs)/more/payroll-audits.tsx`
- `apps/mobile/src/app/(tabs)/more/payroll.tsx`
- `apps/mobile/src/app/(tabs)/more/reports.tsx`
- `apps/mobile/src/app/employee-form.tsx`
- `apps/mobile/src/components/AccountingReview.tsx`
- `apps/mobile/src/components/ActivityPolicy.tsx`
- `apps/mobile/src/components/ClockQueue.tsx`
- `apps/mobile/src/components/ClockSync.tsx`
- `apps/mobile/src/components/DirectoryBatchPanel.tsx`
- `apps/mobile/src/components/EmployeeSchedule.tsx`
- `apps/mobile/src/components/HourDetail.tsx`
- `apps/mobile/src/components/HoursTable.tsx`
- `apps/mobile/src/components/Invitations.tsx`
- `apps/mobile/src/components/MyTeam.tsx`
- `apps/mobile/src/components/ReportTasks.tsx`
- `apps/mobile/src/components/RoleProfiles.tsx`
- `apps/mobile/src/components/TableTools.tsx`
- `apps/mobile/src/components/TimeWorkspace.tsx`
- `apps/mobile/src/data/clockRecovery.ts`
- `apps/mobile/src/data/demoHours.ts`
- `apps/mobile/src/data/employeeInvitations.ts`
- `apps/mobile/src/data/hourLedger.ts`
- `apps/mobile/src/data/hourQueries.ts`
- `apps/mobile/src/data/liveApi.ts`
- `apps/mobile/src/data/liveDataset.ts`
- `apps/mobile/src/data/mockApi.ts`
- `apps/mobile/src/data/personnel.ts`
- `apps/mobile/src/data/queries.ts`
- `apps/mobile/src/data/recovery.ts`
- `apps/mobile/src/data/resource.ts`
- `apps/mobile/src/data/roleProfiles.ts`
- `apps/mobile/src/data/rosterPlannerDemo.ts`
- `apps/mobile/src/data/rosterPlannerQueries.ts`
- `apps/mobile/src/data/supabase.ts`
- `apps/mobile/src/data/types.ts`
- `apps/mobile/src/data/workforceQueries.ts`
- `apps/mobile/src/i18n/en.ts`
- `apps/mobile/src/i18n/es.ts`
- `apps/mobile/src/i18n/fil.ts`
- `apps/mobile/src/i18n/hours.ts`
- `apps/mobile/src/state/backend.ts`
- `apps/mobile/test/hierarchy.test.ts`
- `apps/mobile/test/hourLedger.test.ts`
- `apps/mobile/test/live.test.ts`
- `apps/mobile/test/people.test.ts`
- `apps/mobile/test/recovery.test.ts`
- `apps/mobile/test/reports.test.ts`
- `docs/architecture/manager-workspace.md`
- `docs/architecture/organization-settings.md`
- `docs/PROGRESS_LOG.md`
- `docs/release/organization-hours.md`
- `docs/release/workspace-backlog.csv`
- `package-lock.json`
- `package.json`
- `packages/core/src/access/policy.ts`
- `packages/core/src/pay/classify.ts`
- `packages/core/src/reports/attendance.ts`
- `packages/core/test/pay.test.ts`
- `packages/core/test/policy.test.ts`
- `packages/core/test/timesheet.test.ts`
- `README.md`
- `scripts/clock-reconnect-smoke.cjs`
- `scripts/test-db.sh`
- `scripts/week-review-browser-smoke.cjs`
- `supabase/tests/clock_activities.test.sql`
- `supabase/tests/daily_working_hours.test.sql`
- `supabase/tests/foundation.test.sql`
- `supabase/tests/payroll_posting.test.sql`
