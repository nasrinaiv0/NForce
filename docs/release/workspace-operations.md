# NForce workspace operations

## Release boundary

The public [NForce workspace](https://nforce.nasrinai.com/) uses fictional records. It has no production database, delivery credentials, posting authority or payment providers. The hosted migration is pending. The public build and the database release have separate lifecycles. Publishing the static bundle cannot apply the SQL.

| Owner | Evidence needed before a live launch |
| --- | --- |
| Organization administrator and security | Approved project, region, identity configuration, retention rules, separate test accounts, verified role and reporting matrix |
| Database owner | Isolated full upgrade and restore, backup coverage including Auth and Storage, access checks, agreed recovery time and maximum data loss |
| Payroll, accounting and counsel | Approved work rules and calendars for each site, signed statutory evidence for each period, reconciled weekly and year-end results |
| Integration owners | Approved test providers, independently verified recipient or account bindings, duplicate protection, receipt lookup, provider reconciliation and written production authority |
| Operations | Measured query latency and queue depth under representative load, secure alert destinations, incident owner, access revocation test and device checks |

## Static sample release

1. Check out the reviewed revision and install the lockfile with `npm ci`. Run `npm run verify`, `npm run test:coverage -w @nforce/core` and `npm run test:db`. The last command uses a throwaway PostgreSQL cluster. Keep its test identity shim and seed data away from hosted projects.
2. Leave both public Supabase settings unset. Run `npm run build:demo` from the repository root. Recheck the exact upload directory with `node scripts/check-sample.cjs apps/mobile/dist`. The file check verifies the static file types, local references, entry, visible notice text and known backend, key and source map patterns. Review the source and hosting configuration separately.
3. Exercise the [browser workflows](../architecture/manager-workspace.md#installation-and-checks). Always build simulated sign-in and reconnect tests into a different directory. Verify the sample check rejects that directory. Exclude screenshots, fixtures, SQL, local keys, source and logs from the upload.
4. Publish only the static output with the SPA fallback and response headers from the root hosting configuration. Record the source tree, asset identifiers and last known good deployment privately. Verify the alias, a direct payroll audit route, matching entry and common assets, the sample notice, and the absence of configured backend requests.
5. Roll back a faulty demo by restoring the prior tested static deployment. If private material is suspected, remove public access, notify the security owner through an approved channel, rotate affected credentials and check caches and download logs before reopening.

## Hosted rehearsal when authorized

- Use a separate approved, non-production project with fictional records. Inventory migration history and capture a restorable backup of the schema, data, grants, identities and storage. Check each unapplied change in filename order. The January 2027 series adds ten files through `20270101110000_time_report_inputs.sql`. Existing 2026 prerequisites must already match the reviewed tree. Keep restricted grant tables empty by default.
- Verify unauthenticated, employee, Supervisor, Manager, Payroll and administrative sessions in two organizations. Include a peer in the same department, an indirect report across departments, a transfer, a removed role and a revoked membership. Recheck direct API results, data refresh, downloads and cached pages. Test access after logout and logging in again as the same person. Never put a service key in a client build.
- Verify password reset and confirmation with registered links on the approved web origin and both installed apps. Confirm expired and reused links fail, URLs lose authentication material, and reset sessions make no workspace reads. Test native PKCE on the requesting installation. Exercise interruption, reload, vault unavailability, reboot, sign-out and reconnect. Check the original receipt and server timestamps before requesting a correction.
- Rehearse future weekly schedules, paid and unpaid tags, overlapping overnight shifts, returned and approved corrections, locked and missing evidence, late plus undertime deductions, role restrictions and report filters. Test cancellation and transfer during a large export. Use the [hours guide](organization-hours.md) for expected results. Measure request counts, memory and end-to-end latency on representative hardware.
- If a release fails, stop new writes and background processing, revoke access to affected entry points and retain immutable evidence. Compare deployed schema and client versions. Restore to a separate isolated target first. Verify row counts, role grants, cross-tenant denials, ledger balances and releases. Reconcile all outstanding receipts before resuming. Prefer a reviewed forward correction where restoring older data would lose decisions. Record actual elapsed time and data loss against the approved objectives.

## Payroll and corrections

The local database suite follows a synthetic overnight shift through original attendance, Supervisor proposal, Manager approval, independent weekly review, lock, posting, audit, private release and restored replay. The restored example must have exactly one snapshot, journal and release. An employee transfer removes the former manager's access. This is local evidence only.

Posting still requires sealed sources, expiring authorization, independent review and the existing January 1 through November 24, 2026 evidence range. [Rule coverage](ph-readiness.md) checks potential extensions, including annual reconciliation. Held calculations never expand posting authority.

For an undispatched, eligible weekly supplemental correction, use the independently reviewed replacement path and then repeat audit and release. For other reviewed cases, use **Payroll → Payroll review**.

1. The private operator verifies each posted revision and its reported payment and filing state. Access lasts at most seven days. The authorization record identifies the verifier and evidence. Client roles cannot issue that access.
2. An authorized payroll preparer selects the employee and up to 20 source items. Record each proposed gross difference and the reason. Identify the affected filings and support the change with reviewed workpapers.
3. A different reviewer validates the version and supporting evidence, returns it for revision, declines it or approves the proposal. A stale revision or conflicting open case requires investigation.
4. Reconcile the referenced lines against independent evidence. Preserve the original release. Approval and matching document review only. Any actual disbursement, repayment, revised slip, amended filing or ledger change needs its own approved process.

## Provider tests

Under **Payroll review → Provider tests**, use the fictional examples to test a lost reply, receipt lookup and partial failure. The isolated SQL exercise requires a reviewed fictional month, an unexpired channel binding and separate preparation and review. Test inputs come from canonical released accruals with no holds. The worker contract in [provider-rehearsal.mjs](../../scripts/provider-rehearsal.mjs) accepts an injected test adapter and contains no live destination.

- Reuse the same item identifier for lookup. Treat a timeout or abandoned lease as an unknown outcome. Resubmit only after a definite negative acknowledgment. Recheck the complete returned packet and reconcile every item, including the four agency components.
- Stop on conflicting evidence, expired authority, source changes, a disputed amount, a duplicate receipt or a partial result that cannot be explained. Withdraw the binding, retain attempts and compare provider records before any further action.
- The database suite runs [provider-roundtrip.mjs](../../scripts/provider-roundtrip.mjs) against an isolated clone with competing workers. No bank payment, government filing or external journal is transmitted.

## Notifications

The in-app inbox works independently. **Notifications → Delivery settings** exposes personal choices and the organization switches to eligible users. Approval delivery requires an enabled policy, employee consent and a verified destination. Invitation email requires a verified provider, organization permission and a current invitation. The private provider and endpoint tables start empty. A queued notice grants no access.

The [single-cycle worker](../../scripts/notification-delivery.mjs) is disabled by default. No recurring job is installed. Run the automated tests with `npm run test:tools` using their injected transports. Only after separate authorization for a verified provider, configure the following in a restricted worker environment.

| Variables | Purpose |
| --- | --- |
| `NFORCE_DELIVERY_ORG`, `NFORCE_DELIVERY_ROUTE` | One approved organization and matching provider route |
| `NFORCE_DELIVERY_PROJECT`, `NFORCE_DELIVERY_SERVICE_KEY` | HTTPS Supabase project origin and its server-side key |
| `NFORCE_DELIVERY_ORIGIN`, `NFORCE_DELIVERY_TOKEN` | Verified HTTPS gateway origin and a separate scoped token |
| `NFORCE_DELIVERY_MODE` | Only the value `approved` permits processing |

The operator entry point is `node scripts/notification-delivery.mjs --once`. It pages due reminders, leases small batches for two minutes and rechecks current policy, recipient, consent and invitation or reviewer eligibility immediately before dispatch. The gateway must deduplicate by message ID. Waiting deliveries back off and stop after five attempts. An acceptance receipt shows provider acceptance only. Investigate nonzero exits, outstanding pages, expired leases, persistent waiting records and failed receipts. Disable processing before rotating any credentials. Keep recipient details, claim links, session data and secrets out of logs.

## Monitoring and incident response

Record redacted counts by release and organization for access failures, stale roles, recovery errors, unresolved punches, delayed approvals, missing schedule evidence, held periods and unmatched documents. Alert on unexpected access, ledger imbalance, a duplicate release or any uncertain external submission. Keep the rollout paused while reconciling. Agree thresholds for latency, queue age, recovery time and backup freshness with the organization during rehearsal.

For a suspected access incident, isolate the affected workspace, revoke the relevant membership and provider grants, preserve restricted audit and delivery evidence, and review prior exports. Confirm that previous sessions fail after revocation and that unaffected tenants retain service. The incident owner records impact, notifications required by local policy, verification evidence and the decision to reopen.
