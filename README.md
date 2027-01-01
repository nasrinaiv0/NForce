# NForce

NForce brings schedules, timekeeping, approvals and payroll review together in role-based workspaces.

> **Desktop workspace demo, January 2027.** Try the [sample site](https://nforce.nasrinai.com/) with fictional records. The [manager guide](docs/architecture/manager-workspace.md) covers reporting access and approvals. The [operations guide](docs/release/workspace-operations.md) covers the local checks and remaining launch requirements. Hosted migration is pending.

## What's inside

| Path | What it is |
| --- | --- |
| [`apps/mobile`](apps/mobile) | iOS and Android app: native tab bars and stacks, platform-adaptive design system (Apple HIG + Material 3), light/dark, English/Filipino/Spanish |
| [`packages/core`](packages/core) | `@nforce/core`: framework-free business rules (authorization, attendance, timesheets, leave, work, time), coverage measured with `npm run test:coverage -w @nforce/core` |
| [`supabase`](supabase) | Migrations (tenancy, RBAC + ABAC, RLS, immutable attendance, idempotent clock RPC) and SQL security tests |
| [`scripts/test-db.sh`](scripts/test-db.sh) | Runs migrations + SQL tests on a throwaway PostgreSQL |

## Quick start

```bash
npm install
npm run start        # Expo dev server (press i for iOS simulator, a for Android emulator)
npm run web          # browser preview; append ?flavor=android to preview the Android look
npm run build:demo   # export and check a sample-only web release
npm run verify       # typecheck + lint + unit tests
npm run test:db      # database migrations + RLS tests (requires PostgreSQL 15+ binaries)
```

Native features (SF Symbols, native tabs, haptics) need a development build: `npx expo run:ios`, `npx expo run:android`, or EAS Build. They are not available in Expo Go.

In the app, open **More → Settings → Workspace profile (demo)** to switch between people in a real reporting hierarchy: Staff (Jordan) → Supervisor (Maya) → Manager (Elena) → Executive (Rafael) → **Owner (Sofia, organization administration)**, plus HR (Hana), Payroll (Paulo), Operations (Ivy) and IT admin (Alex), each with different access. Navigation, home widgets, what you can see and what you can approve all change, because the (mock) server enforces permissions. **More → Settings → Customize** sets theme, accent color, density, platform look (iOS/Android), sidebar style and the Home layout. Widen the browser past 600 px to get the desktop sidebar layout.

## Public demo

[Open the sample workspace](https://nforce.nasrinai.com). Use fictional information only. The demo keeps record changes in the current page, so switch profiles in Settings without reloading to follow a request. Preferences such as language and layout can survive a reload.

1. As Staff, open **Timesheets** and choose the previous week. Select **Submit for approval**.
2. As Supervisor, open **Approvals**, select the timesheet row and endorse it. As Manager, review the row and approve or return it.
3. In **My team**, open an employee to see their schedule, time, work and completed audit findings. To try an adjustment, choose an unlocked day with a completed shift. Supervisors send a proposal and Managers can apply a change directly within their reporting line.

For a demo build, leave both Supabase settings unset and run `npm run build:demo`. The final check inspects the exported files, including the demo notice, script references and known backend or credential patterns. A partial configuration, malformed URL or non-public key type stops the build. The public-key format check does not verify connectivity or permissions. Test those with authorized accounts in a separate environment.

## Organization settings

On desktop, select **Owner** in **More → Settings**, then open **Organization** in the sidebar. The [department setup guide](docs/architecture/organization-settings.md) covers business information, logos, departments, employee assignment, scoped restrictions, individual sales access and the source research. A production database is still required for persistent organization settings.

Owners can combine custom access profiles for an employee. Every restriction still applies. The fixed role and current reporting line determine time adjustment authority.

In **Organization → Clock activities**, name activities, choose which tags are available and decide which count toward worked time. Review overtime and night hours on the adjacent tab. Break, Special Project, Coaching and Meeting are paid by default. Lunch is unpaid. The [clock and working hours guide](docs/release/organization-hours.md) covers policy changes, schedule corrections, the hours-only manager table and locked results.

## Live mode (Supabase)

Without configuration the app runs the built-in demo organization. Live authentication and the data adapter exist, but live accounting writes are gated pending authoritative reconciliation. **Do not apply migrations to production or use real employee records without explicit release approval.** The following instructions are for an approved, isolated test environment only. See [P0 acceptance](docs/release/p0-acceptance.md).

1. **Database:** apply every file in `supabase/migrations/` to your Supabase project, in name order. Use `supabase db push` with the Supabase CLI, or paste each file into the SQL editor. Do not apply `supabase/tests/local_auth_shim.sql`; it is only for local test runs.
2. **Auth:** in Supabase → Authentication → URL Configuration, set the Site URL to where the web app runs (for example your Vercel domain), so confirmation and password-reset links come back to the app. For native builds allow `nforce://reset-password` and `nforce://confirm-account` for the registered app scheme.
3. **App:** copy `apps/mobile/.env.example` to `apps/mobile/.env.local` and set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_KEY` (the project's publishable key). For the web deployment, set the same two variables in Vercel → Project → Settings → Environment Variables.
4. **First run:** create an account, confirm the email, then create your organization (you become its owner). Add people under **People → Add employee** with the email of their NForce account.

Both settings are public by design. Never put a service-role or secret key in the app.

## Manager workspace

Use **Ctrl+K** on desktop to find an authorized page or report. The [department guide](docs/product/department-workflows.md) maps access and responsibilities. The [controlled payroll checks](docs/architecture/manager-workspace.md#controlled-payroll-checks) describe the isolated weekly review, posting and dispute workflows. Their database access remains disabled by default.

Use **My team** to open a report's schedule, time, audit findings and assigned work according to your permissions. Select a row in **Approvals** to review it. Use **Filters** to narrow results by employee, manager, period, team or status.

Open **Payroll audits → Working hours** for an employee's daily hours. Open a date in the grid or schedule to review time and preview a correction. Supervisors submit. Managers in the reporting chain can decide the request or apply a correction directly. Total deductible hours include only late and undertime. Filter up to 31 days by status, time category or clock activity. The pinned table and downloaded spreadsheet show totals for matching dates. Employees can see their own hours from the same tab.

Use **Payroll audits → Team hours** to compare totals or daily rows across employees. Choose up to 366 dates and 50,000 employee-days per report. Sort, filter and export selected time columns. Payroll staff can review correction cases and run fictional provider exercises separately under **Payroll → Payroll review**.

Clock supports up to 24 actions for one interrupted shift and syncs automatically on reconnect in the original session. After reopening, sign in to the same workspace and review any saved actions before retrying. Keep the page open when secure browser storage is unavailable. New punches use server time at sync. A punch already received keeps its original timestamp. **Administration → Calendar & pay rules** has future holidays and leave settings. In **Organization**, administrators can configure routes and reminder times for future ordinary requests. Owners can maintain sales territories, quotas and commission rules. Performance reviews have separate employee feedback and publication steps.

Read the [Philippine rule coverage review](docs/release/ph-readiness.md) before testing a payroll date. Live posting, banking, government filings, external ledger writes and outbound messaging remain disabled for the public demo.

[Review all 23 scan findings](docs/release/workspace-backlog.csv).

## Earlier release screenshots

| Phone (iOS look, light) | Phone (Android look, dark) |
| --- | --- |
| ![iOS screens](docs/screenshots/1-phone-ios-light.jpg) | ![Android screens](docs/screenshots/2-phone-android-dark.jpg) |

| Desktop | |
| --- | --- |
| ![Home](docs/screenshots/3-desktop-home.jpg) | ![Team table](docs/screenshots/4-desktop-team-table.jpg) |
| ![Approvals](docs/screenshots/5-desktop-approvals.jpg) | ![Timesheet with pay categories](docs/screenshots/6-desktop-timesheet-pay.jpg) |
| ![Customize, dark violet](docs/screenshots/7-desktop-customize-dark-violet.jpg) | ![Icon rail, compact, orange](docs/screenshots/8-desktop-rail-compact-orange.jpg) |
| ![Executive report](docs/screenshots/9-desktop-executive-reports.jpg) | ![Attendance](docs/screenshots/10-desktop-attendance.jpg) |
| ![Payroll register](docs/screenshots/11-desktop-payroll.jpg) | ![Permission matrix](docs/screenshots/12-desktop-permission-matrix.jpg) |
| ![Profile seen by HR](docs/screenshots/13-desktop-profile-hr.jpg) | ![CRM pipeline](docs/screenshots/14-desktop-crm.jpg) |
| ![Home, dark](docs/screenshots/15-desktop-home-dark.jpg) | ![Phone: home, executive report, attendance](docs/screenshots/16-phone-reports-attendance.jpg) |
| ![Timesheet table](docs/screenshots/17-desktop-timesheet-table.jpg) | ![Team roster (week)](docs/screenshots/18-desktop-team-roster.jpg) |
| ![Schedule month calendar](docs/screenshots/19-desktop-schedule-month.jpg) | ![Employee profile](docs/screenshots/20-desktop-employee-profile.jpg) |
| ![Custom filters on the team list](docs/screenshots/22-desktop-custom-filters.jpg) | ![Filter builder](docs/screenshots/23-desktop-filter-builder.jpg) |

Rendered from the production web bundle with Playwright, with mock data. Not yet captured on physical devices.

## Documentation

- [Enterprise Workforce Platform Architecture](docs/architecture/enterprise-workforce-platform.md): product modules, authorization, tenancy, workflows, delivery phases and the implementation map.
- [Mobile App Architecture](docs/architecture/mobile-app.md): layers, navigation, design system, reliability, accessibility, i18n and quality gates.
- [Architecture Decision Records](docs/architecture/decisions.md)
- [Award-Readiness Guide](docs/product/award-readiness.md): award programs, standards and a readiness scorecard.
- [Development Progress & Documentation Policy](docs/DEVELOPMENT_PROGRESS_POLICY.md)
- [Development Progress Log](docs/PROGRESS_LOG.md)
- [Pull Request Template](.github/pull_request_template.md)

## Required development practice

Every meaningful implementation change must update `docs/PROGRESS_LOG.md` in the same pull request and keep relevant feature/architecture documentation in sync. Record only tests and checks that were actually run. Clearly distinguish proposed, implemented, and verified behavior. Do not merge work with undocumented blockers or falsely claimed validation results.
