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

**Filters** combines active criteria. Approval dates match the request's dates of work or absence, including the entire covered week for timesheets. Audit dates match the payroll period. Overlap is inclusive. A date on the timesheet list opens its Monday-based week. The roster shows the shift on the selected date. Manager searches use visible reporting names. The roster uses the immediate manager. Other tables can also match visible ancestors. Filters only narrow data returned by the server. Closing a record preserves the list.

**Adjustments** use a signed minute delta per workday. A proposal has no effect until approved. A direct issue is final. Select a day to inspect the original punches, break and adjusted time. The employee can request a missing clock-out on the shift date or the next date. The server checks the original open shift again before writing an approved clock-out. A changed reporting line can return pending proposals. Concurrent changes, duplicate decisions, failed retries and locked weeks are checked on the server.

**Payroll** uses existing, classified PH snapshots. A completed audit and a released payslip are separate events. A payroll reviewer records a finding and a private note. A second authorized payroll reviewer must authorize the requested release. The team response contains time and a controlled finding, with no compensation, private text or document data. A client cannot use a team view to publish records. Reconciliation of a time delta requires controlled payroll evidence through the private accounting process. The UI cannot open posting or lock gates. No bank transfer, live filing or payroll disbursement occurs here.

## Operations

**Clock recovery** keeps one interrupted action per person and organization. When connectivity returns, the app retries across tabs. On devices without network notifications it retries transient failures every five seconds while running. A missing clock-in, break or clock-out gets the server timestamp when the server processes the sync. A retry of a recorded punch keeps its original timestamp. New offline punches do not create correction requests. Existing reviews submitted before the upgrade stay in their original workflow.

Keep the web page open until sync completes. Native clients keep the receipt in the device vault. Starting a punch offline requires a loaded Clock screen and an authenticated workspace. If the app is suspended, recovery can wait until it resumes. In Clock, use **Sync now** to retry. Locked weeks, incompatible punch sequences and permission denials stop automatic retries. Review attendance before trying again. Discarding the local copy does not reverse a server action. Multiple disconnected punches in one shift are unsupported.

**Approvals** generates at most one daily reminder when an authorized user syncs their inbox with actionable requests at least 24 hours old. The reminder links to the table without embedding personal details. No external message is sent.

**Administration → Calendar & pay rules** lets users with settings authority configure notice, maximum consecutive days, half days and starting credits. New-hire credits apply at onboarding. Existing ledger entries retain their previous values. Incompatible pending leave must be resolved first. Audit events preserve the previous and updated policy. Select a future holiday to edit it. Changing a regular holiday can affect working days, so existing leave on that date needs reconciliation first. Live accounting retains separate statutory evidence requirements.

**CRM** lets owners create a deal or select one to update its name, account, stage, amount and close date. Enter a reason for a loss. Changing an account association affects that deal only. Closed deals and executive views are read-only. Reopen a stale record to see the latest revision. Activity shows creation, edits and stage changes from the audit trail.

## Installation and checks

Use the candidate and all migrations in filename order on an isolated database. The migration series starting at 20261228000000 depends on the integrated P1.5 accounting functions, tables and roles. Rebuild the app after configuring the approved project with its publishable key. Register the web origin, `nforce://reset-password` and `nforce://confirm-account` as appropriate in Auth. Native email links use PKCE and must be opened on the requesting installation. Browser sessions remain memory-only. Never log link fragments, codes or session tokens.

- Run `npm ci`, `npm run verify`, `npm run test:db`, `npm run test:coverage -w @nforce/core` and `npm run build:web`.
- With Playwright and Chromium available in the test environment, serve `apps/mobile/dist` on loopback port 8767. Run `node scripts/workforce-browser-smoke.cjs` and `node scripts/operations-browser-smoke.cjs` with `CHROMIUM_PATH` and `NFORCE_EVIDENCE` set as needed. The original payroll smoke suite uses port 8765 and /tmp/nforce-browser/screenshots. Use only the fictional demo.
- Apply the reconnect migration before installing the updated app. The previous RPC ignores caller timestamps on upgraded servers. Update clients together to retire older review instructions.
- For the reconnect smoke test, build a separate disposable web export with `EXPO_PUBLIC_SUPABASE_URL=https://nforce-synthetic.supabase.co` and `EXPO_PUBLIC_SUPABASE_KEY=synthetic-browser-fixture-only`. Serve that export on loopback port 8767 and run `node scripts/clock-reconnect-smoke.cjs`. Playwright intercepts the simulated service and blocks external traffic. Never deploy this fixture.
- Verify two real test accounts on an approved staging tenant, including revoked memberships, concurrent changes, password reset, verified invitations and release after independent review. Exercise actual iOS and Android devices, network interruptions and accessibility. The local SQL shim and browser checks cannot certify these.
- For rollback, take the client out of service, revoke access to new write functions and restore the previous compatible client under database-owner supervision. Preserve the review and decision records. Keep lock guards in place while any adjustments exist. Restore from a tested backup or use a reviewed forward migration after reconciling affected periods.

## Public demo and handoff to hosted workspaces

The web shell shows a sample-data notice on demo routes. The site starts from the configured backend on reload, even if a previous visit stored a different selection. Language, layout and demo persona preferences persist. Data queries resolve the current API at request time. A failed membership check offers retry and sign-out. Only a successful empty response can open workspace creation. Late membership responses cannot override a newer request.

The sample Staff profile has a draft for the previous week. Employees can submit their own completed week from the time table or the pay-code view. Open punches, pending adjustments, locked weeks, zero hours and future dates block submission. The approval request records adjusted minutes. If totals change during review, the manager must return the sheet before it can be resubmitted. Approved adjustments still require payroll reconciliation. A live history link preserves the chosen Monday in the organization’s time zone. Locked server durations keep fractional seconds and hours above 24.

The public web build accepts both connection variables together or neither. Use only a publishable client key or the project's legacy anonymous key. A hosted release requires a separate deployment and testing after migration, sign-in and recovery checks. Monitor the active commit, route and asset responses, membership errors and unexpected sample-mode notices. To recover the demo, restore the last verified sample-only deployment. Restoring a web deployment does not undo database changes.

## Remaining release work

The [backlog status](../release/workspace-backlog.csv) tracks the 23 findings separately. Priorities before real payroll include independent reconciliation and lock acceptance, statutory source review beyond the validated dates, approval of any dispute replacement, and operational sign-off. External bank, filing and ledger connections, scheduled escalation, multi-punch offline shifts, rotating rosters, recurring leave accruals and broader benefits and retention administration remain open. Some older reads still use bounded snapshots. Large-tenant load and concurrency testing remains necessary.
