# NForce workforce redesign

## Intent recorded before implementation

Use the integrated P1.5 tree as the candidate and preserve its canonical accounting history. Make the workspace easy to scan on phones and large screens. A short navigation hierarchy leads to personal work, team oversight, a shared decision table and payroll review. Keep one primary action in context. Move record actions into the selected row's detail view. Search, clear headers, readable totals, keyboard access, translation and narrow-screen behavior are acceptance criteria.

## Acceptance

1. Approvals for time off, days off, overtime, timesheets, missed punches, time adjustments and payroll decisions use tables. Users can open a row, see context and decision history, then decide when authorized. Totals refresh and repeat taps cannot post twice.
2. Supervisors and Managers can read weekly timesheets for active direct and indirect reports, including cross-department reports. Shared teams and departments alone grant no manager access. Personal records remain available to the employee. Separate payroll access follows the existing controls.
3. The role and reporting relationship govern adjustments. An in-chain Supervisor submits an explained change for a report. Any in-chain Manager may decide it. An in-chain Manager's own issue applies immediately. No self approval, title-based authority, implicit executive bypass or edits to locked payroll. Changes are auditable, reflected once in effective hours and preserve the original punches. Unresolved or unreconciled changes cannot silently flow into payroll.
4. Completed audits show each employee their own results. In-chain Supervisors and Managers see only time and controlled findings. Authorized payroll reviewers see full details. A result must correspond to an actual review of a locked record. Existing per-revision personal publication and accounting access rules remain in force. Test absence of salary information at the database boundary, transfers, revocation and cross-tenant denials.
5. Address the gap review in the same candidate. Prioritize reporting accuracy, roster-aware leave, account recovery, data freshness, payroll controls and durable notifications. Improve employee lifecycle, scheduling and corrections, work and CRM, offline recovery, HR configuration and release evidence. Test all locally achievable behaviors. Record dependencies on external decisions, providers, credentials, device access, verified statutory sources or independent sign-off separately. Do not invent payroll facts or simulate successful production operations.
6. Verify with domain and app tests, migration and access tests, type checking, lint, production exports and synthetic rendered workflows. Document residual risks, upgrade and rollback. Revert the app candidate if necessary, revoke new entry points and retain audit records under restricted access pending database-owner review.

## Using this candidate

**My team** opens a roster of active direct and indirect reports. On a phone this tab takes the Work position for leadership roles. Personal work remains under More. Select a name for its seven-day schedule, manager and reporting level. The schedule uses the current weekly pattern, approved leave and regular holidays. A +1 beside the end time indicates an overnight shift. Publishing changes the weekly pattern immediately. Historical schedules are not versioned here.

| Viewer | Operational access |
| --- | --- |
| Employee | Own time, missing clock-out request, completed audit findings and released personal amounts |
| Supervisor | Reports' schedules, weekly time, signed adjustment proposals, approval history, completed time and findings |
| Manager | Supervisor's operational views, immediate adjustments and decisions on pending proposals anywhere in their reporting line |
| Operations, Executive, Owner | Limited team roster and schedules in their own reporting line. The team tab grants no new authority over time or pay. |
| Payroll | Operational time and separate authorized review of eligible posted records, private evidence and release decisions |

The existing schedule-management and task grants still apply. The Work section of a report shows tasks the viewer assigned. A manager can assign a task, see the assignee's progress and move an open assignment where both targets are authorized. People administration remains separate. Invitations can be created, accepted by a matching verified account, or cancelled. They appear inside the app. No email provider was added.

**Filters** combine active criteria. Approval dates match the request's dates of work or absence, including the entire covered week for timesheets. Audit dates match the payroll period. Overlap is inclusive. A date on the timesheet list opens its Monday-based week. The roster shows the shift on the selected date. Manager searches use visible reporting names. The roster uses the immediate manager. Other tables can also match visible ancestors. Filters only narrow data returned by the server. Closing a record preserves the list.

**Adjustments** use one or more exact intervals with a signed minute delta per workday. Timekeeping retains the original punches. The [hours guide](../release/organization-hours.md) explains activity settings, filtered exports, meal placement and partial leave. A proposal has no effect until approved. A direct issue is final. Select a day to inspect the original punches, break and adjusted time. The employee can request a missing clock-out on the shift date or the next date. The server checks the original open shift again before writing an approved clock-out. A changed reporting line can return pending proposals. Concurrent changes, duplicate decisions, failed retries and locked weeks are checked on the server.

**Payroll** uses existing, classified PH snapshots. A completed audit and a released payslip are separate events. A payroll reviewer records a finding and a private note. A second authorized payroll reviewer must authorize the requested release. The team response contains time and a controlled finding, with no compensation, private text or document data. A client cannot use a team view to publish records. Reconciliation of a time delta requires controlled payroll evidence through the private accounting process. The UI cannot open posting or lock gates. No bank transfer, live filing or payroll disbursement occurs here.

## Operations

**Clock recovery** keeps up to 24 unconfirmed actions for one shift and account. Each punch or activity has a stable receipt. Recovery stores no device timestamps. On reconnection, the server rechecks the caller, shift, clock state, period and applicable activity version. A new event receives the server timestamp at sync. A previously recorded event retains its original timestamp. Adjacent offline actions can have almost identical server times. Check the timeline and use a reviewed time adjustment to correct a missing interval.

Keep the web page open until sync completes. Native clients keep the receipt in the device vault. Starting a punch offline requires a loaded Clock screen and an authenticated workspace. If the app is suspended, recovery can wait until it resumes. In Clock, use **Sync now** to retry. Locked weeks, incompatible punch sequences and permission denials stop automatic retries. Review attendance before trying again. Discarding the local copy does not reverse a server action. A changed policy can require a new tag selection. End or resolve the interrupted shift before starting another.

**Approvals** supports standard, sequential and Manager-only routes for future leave, days off, overtime, corrections and timesheets. A selected batch of up to 25 ordinary requests must still belong to the current named reviewer. If any selected request has moved, refresh the table before retrying. Time adjustments and payroll decisions have separate rules. On inbox refresh, NForce checks the configured reminder and escalation times. The notice grants no decision rights. There is no email or background delivery.

**Administration → Calendar & pay rules** lets users with settings authority configure notice, maximum consecutive days, half days and starting credits. New-hire credits apply at onboarding. Existing ledger entries retain their previous values. Incompatible pending leave must be resolved first. Audit events preserve the previous and updated policy. Select a future holiday to edit it. Changing a regular holiday can affect working days, so existing leave on that date needs reconciliation first. Live accounting retains separate statutory evidence requirements.

**Sales** uses account assignments within the existing CRM grant. Owners can limit representatives to named accounts. Removing the last assignment leaves the restriction in place until an owner lifts it. Quotas and rates are versioned. Eligible wins capture their original rate, and a correction can reverse that calculation once. This activity never disburses commissions.

**Performance** links goals to a department and employee. Reviewers can compare completion of assigned tasks with approved weekly hours. A separate eligible reviewer publishes feedback or returns it for revision. Employees acknowledge the published version. Do not put pay or private HR information in goals or feedback.

**Desktop search** opens from the sidebar or Ctrl+K. Matching reports come from the active reporting tree. Search returns up to twelve limited profiles and opens the employee's schedule. The hours picker loads employee, reporting and organization labels separately from the time ledger.

## Controlled payroll checks

The sample site has no database and cannot close payroll. In an authorized acceptance environment, the server requires existing accounting review access and separate, expiring evidence for the requested week or payroll attestation. These private access tables start empty. The client cannot add a grant or submit its own payroll classification. The maximum acceptance window is seven days.

| Stage | What to verify | What holds the operation |
| --- | --- | --- |
| Weekly reconciliation | Compare original and approved corrected intervals for each date. Use exact ranges even if the net change is zero. An independent payroll reviewer checks the evidence. | Missing ranges, a revised date, an open shift or an unsealed source |
| Submit and lock | The employee submits their own week. Named reviewers act in the approvals table. Payroll prepares it and a different authorized payroll reviewer locks the unchanged week. | Changed evidence, incomplete approvals or a second action by the same reviewer |
| Post | Use an independently approved PH calculation for the exact posting window. The server derives the journal from the reviewed source. | An expired grant, missing attestation, unsupported period or duplicate posting |
| Audit and release | Review the finding and request release. A second eligible reviewer authorizes it. Employees see their released results. | Incomplete review, unauthorized access or a superseded revision |
| Correct a dispute | A single approved weekly supplemental correction can be proposed and independently reviewed if the original is verified as undispatched. A replacement reverses the old accrual and needs a new audit and release. | A dispatched item, ambiguity, unsupported correction, expired authorization or stale evidence |
| Reconcile | Inspect posted totals, held items, journal balance and reviewed monthly liabilities and receipts for BIR, SSS, PhilHealth and Pag-IBIG. Net totals include held amounts. | A hold must be investigated. An aggregate is never a payment instruction. |

The current evidence covers a bounded Philippine test period from January 1 through November 24, 2026. Later dates, annual close and additional countries require independently validated rules. The local database suite restores a fictional backup to a second database and checks data, permissions, attendance and payroll evidence. That checks the application schema within a local cluster. Hosted recovery also needs provider-specific backup, identity, key, storage and recovery-time checks.

## Installation and checks

Use the candidate and all migrations in filename order on an isolated database. The migration series starting at 20261228000000 depends on the integrated P1.5 accounting functions, tables and roles. Rebuild the app after configuring the approved project with its publishable key. Register the web origin, `nforce://reset-password` and `nforce://confirm-account` as appropriate in Auth. Native email links use PKCE and must be opened on the requesting installation. Browser sessions remain memory-only. Never log link fragments, codes or session tokens.

- Run `npm ci`, `npm run verify`, `npm run test:db`, `npm run test:coverage -w @nforce/core` and `npm run build:web`.
- For the sample workflows, serve `apps/mobile/dist` at `http://127.0.0.1:8767`. Run `node scripts/working-hours-browser-smoke.cjs`, then the workforce, planner, desktop-search, approval-routing, performance, sales-ops, organization, identityAccess, peopleOps and operations browser checks. They require Playwright and Chromium and use fictional profiles.
- Apply the reconnect migration before installing the updated app. The previous RPC ignores caller timestamps on upgraded servers. Update clients together to retire older review instructions.
- For the reconnect smoke test, build a separate disposable web export with `EXPO_PUBLIC_SUPABASE_URL=https://nforce-synthetic.supabase.co` and `EXPO_PUBLIC_SUPABASE_KEY=sb_publishable_synthetic_browser_fixture_only`. Serve that export on loopback port 8767 and run `node scripts/clock-reconnect-smoke.cjs` and `node scripts/week-review-browser-smoke.cjs` sequentially. Playwright intercepts the simulated service and blocks external traffic. Never deploy this fixture.
- Verify two real test accounts on an approved staging tenant, including revoked memberships, concurrent changes, password reset, verified invitations and release after independent review. Exercise actual iOS and Android devices, network interruptions and accessibility. The local SQL shim and browser checks cannot certify these.
- For rollback, take the client out of service, revoke access to new write functions and restore the previous compatible client under database-owner supervision. Preserve the review and decision records. Keep lock guards in place while any adjustments exist. Restore from a tested backup or use a reviewed forward migration after reconciling affected periods.

## Public demo and handoff to hosted workspaces

The web shell shows a sample-data notice on demo routes. The site starts from the configured backend on reload, even if a previous visit stored a different selection. Language, layout and demo persona preferences persist. Data queries resolve the current API at request time. A failed membership check offers retry and sign-out. Only a successful empty response can open workspace creation. Late membership responses cannot override a newer request.

The sample Staff profile has a draft for the previous week. Employees can submit their own completed week from the time table or the pay-code view. Open punches, pending adjustments, locked weeks, zero hours and future dates block submission. The approval request records adjusted minutes. If totals change during review, the manager must return the sheet before it can be resubmitted. Approved adjustments still require payroll reconciliation. A live history link preserves the chosen Monday in the organization’s time zone. Locked server durations keep fractional seconds and hours above 24.

The public web build accepts both connection variables together or neither. Use only a publishable client key or the project's legacy anonymous key. A hosted release requires a separate deployment and testing after migration, sign-in and recovery checks. Monitor the active commit, route and asset responses, membership errors and unexpected sample-mode notices. To recover the demo, restore the last verified sample-only deployment. Restoring a web deployment does not undo database changes.

## Remaining release work

The [backlog status](../release/workspace-backlog.csv) tracks the 23 original findings. The controlled weekly close, posting, limited undispatched dispute replacement and aggregate payment checks are implemented for isolated acceptance. Their server access lists start empty. The production gates include hosted identity checks, device recovery, migration rehearsal, independent statutory and accounting review, incident response and a recovery drill on the target environment. No bank, filing, external ledger, outgoing mail or push service has been approved. The local restore test and bounded reports still need representative large-tenant load and recovery tests.
