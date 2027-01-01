# Organization clock activities and working hours

## Set the policy

In **Organization → Clock activities**, an authorized workspace administrator chooses which activities appear on the clock and which count as work. Select **Save activities** once for the whole table. This setting belongs to the current organization. The server checks the `admin.settings` permission and rejects conflicting edits.

| Activity | Initial status | Administrator can change |
| --- | --- | --- |
| Regular work | Paid | Always available and paid |
| Break | Paid | Visibility and paid status |
| Lunch | Unpaid | Visibility and paid status |
| Special Project | Paid | Visibility and paid status |
| Coaching | Paid | Visibility and paid status |
| Meeting | Paid | Visibility and paid status |
| Training, administrative work and system issues | Paid | Visibility and paid status |

Under **Activity list**, select **Add activity** to create up to 24 additional activities per organization. Use a distinct name up to 40 characters long. Built-in activities other than Regular work can also be renamed. Hiding an activity preserves its identifier. Rename it for the same purpose or create a new activity if its meaning changes. The name and paid status on each existing clock event are preserved. The clock uses the updated list for the next action. A change to the scheduled unpaid lunch allowance starts on the following local work date.

Use **Overtime and night hours** to change daily regular minutes, minimum qualifying overtime and the local night window. The defaults are 480 regular minutes, a 30-minute minimum and 22:00 to 06:00. Each tab retains its unsaved changes when switching tabs. Save each section separately. A conflicting update requires a refresh. Check the effective date before comparing shifts. These controls affect future review calculations. Accounting and statutory approval remain separate. Total deductible hours always use late plus undertime.

The demo uses fictional data and resets on reload. Live persistence requires the pending migrations. Use an independently approved local policy, including any applicable minimum paid rest obligations, before allowing edits in a real organization.

## Use the clock

1. Clock in and open **Tag activity**. Each option shows its paid status.
2. Select a paid activity to track how time was used while the work timer runs. Choose **Regular work** to finish it or select another paid activity.
3. Selecting an unpaid activity pauses the work timer once. Use **Resume work** or clock out.
4. Check the activity history. A new policy applies to new actions. The status recorded for a started activity survives changes to the policy and to its visibility.

If the connection drops, the current account can queue up to 24 actions within one shift. Only valid next actions are offered. Keep the page open until you can confirm that the actions are saved. Reconnect before starting another shift. NForce records an action at the server time when it reaches the server. A break and a return queued during an outage can therefore appear very close together. Review the timeline and request a time adjustment for any missing interval.

A retry reuses the same receipt and shift. Server time at reconnect determines the timestamp of an action that did not reach the server. If the server recorded the original, the receipt prevents it being counted twice. If the applicable policy changed before an unrecorded tag reached the server, review the updated label and reselect it. When a receipt needs manual review, refresh the recorded timeline first. Supported browsers store encrypted receipts in IndexedDB under the project, organization and user. Sign-in remains in memory. If secure storage is unavailable, keep the page open. Clearing site data can erase unsynced actions. Native recovery uses the device vault.

Automatic resend applies to the same active session. After a reload or sign-in, open Clock as the original employee in the same organization. Inspect the timeline before choosing to sync or discard persisted actions. An old action without a verifiable shift link may require manual correction. Discarding a receipt leaves existing server records intact.

## Review employee hours

Supervisors and managers open **Payroll audits → Working hours** or **My team → employee → Schedule**. Search in the authorized reporting chain. Use the employee, date, team, manager and department filters. A custom period covers up to 31 calendar days in the organization time zone. Employees with timesheet access can open their own **Working hours** tab. The personal view has date and day filters and no employee picker or time-edit controls.

The hours grid has a date for each row. On desktop, scroll sideways using the top bar, arrow keys, Home or End. Dates, headings and totals stay in view. Use **Filters** to narrow days by status, hours to review or clock activity. For example, select **Days with → Late** and **Clock activity → Meeting** to see dates with both. The total and download cover only matching dates. Clear filters to restore the period. Use the column groups to focus on time, exceptions, premiums or activities. The spreadsheet expresses duration as decimal hours in numeric cells. The screen uses hours and minutes.

- **Scheduled hours** include approved paid leave and exclude planned unpaid meals. The weekly schedule or published planner assignment supplies the shift.
- **Meals and leave** follow the published duty, including its own meal length. An eight-hour shift with a 30-minute unpaid meal has 7 hours 30 minutes of paid schedule time. If the organization pays lunch the same shift has eight hours. For a half-day, split the paid schedule once and keep any odd minute in the second half. The schedule and clock target show the remaining working portion. The hours table also shows PTO.
- **Worked hours** use clock intervals less actual unpaid time plus approved corrections. Paid activities fall inside worked time. Never add the activity columns to the total again.
- **Overtime** uses the workday threshold and minimum qualifying duration. Pre-shift and post-shift hours are portions of the qualifying extra time. Remaining qualifying time is shown separately. Approved and outstanding overtime are distinct.
- **Night differential**, rest day and holiday hours can overlap. An overnight shift retains its original work date. Local calendar boundaries govern the holiday and rest-day portions. A locked payroll classification takes precedence over a preview.
- **Total deductible hours** equal late plus undertime only. Absence and excess unpaid gaps remain separate. A full missed day records absence, with zero late and undertime. Open and future shifts do not generate final deductions.
- A dash represents a figure that cannot be verified yet. For instance, older numeric adjustments lack the boundaries needed to place the extra time into night, holiday or overtime intervals. Payroll must reconcile those records.

### Compare employees

Open **Payroll audits → Team hours** as a Supervisor, Manager or authorized Payroll reviewer. Filter by dates, employee, manager, team and department. The report includes at most 366 calendar dates and 50,000 employee-days. For a group of 1,000 people, choose up to 50 days. Use smaller groups for an annual report. Large selections need an explicit **Load team hours** and **Refresh report**.

Switch between **Employee totals** and **Daily rows**. Filters for status, clock activity and exceptions narrow the daily rows before totals are calculated. Select an employee or day to investigate the schedule. Choose columns before exporting to Excel, CSV or PDF. The server rechecks access to the selected employees. A changed roster, expired session or incomplete page requires reloading. Treat downloaded files as confidential employee data.

### Correct time from a schedule

Open a day in the employee schedule or hours table. Review the punches and scheduled hours. Enter a change to the last out time, add or remove a specific interval, or review a proposed fill for schedule gaps. Include a reason and verify the recalculated preview.

An authorized scheduler can publish a future weekly pattern with rest days, shift times and a planned meal start and length. The effective date defaults to tomorrow and must fall within the next 366 days, on or after the latest published pattern. For an overnight shift, the meal may fall after midnight. Earlier dates retain the pattern in force at the time. If published assignments are unavailable, retry the schedule before deciding on an adjustment.

When the schedule specifies an unpaid meal duration without a start time, NForce places the unobserved part at mid-shift for the suggested gaps and late or undertime calculations. Recorded pauses and approved worked intervals take precedence. Review a suggested gap against the actual meal before sending it.

A Supervisor submits a request. Any eligible Manager in that employee's reporting chain can approve or return it in the approvals table. An eligible Manager can also issue a direct change. No one approves their own time. A custom role name cannot grant this authority. Pending and returned requests do not change worked hours. The server checks for overlap, future time, open shifts, stale requests and locked periods. Original attendance evidence and the signed correction remain separate.

A completed payroll audit is read-only. Employees see their own released results, line managers see report hours and findings, and payroll reviewers retain the authorized detail. The working-hours response and export use a dedicated list of time fields. Monetary totals, rates, tax information, private notes and bank data do not belong in the team hours view.

### Check the workflow with sample records

1. In **More → Settings**, choose Owner. Change the paid status of Training in **Organization → Clock activities** and save.
2. Switch to Staff without reloading. In **Clock**, start a shift if needed. Check that Training shows the new status and try a paid activity. An unpaid tag pauses the work timer.
3. Switch to Supervisor. In **My team**, select Jordan Lee and a past, unlocked schedule date. Propose a short additional time range with a reason. Confirm that the row is pending and its worked hours have stayed the same.
4. Switch to Manager and inspect the range in **Approvals**. Approve it. Search for Jordan Lee in **Payroll audits → Working hours**. Confirm the changed time and daily totals. Open a completed audit and verify that the historical row is read-only.

## Rollout and verification

Apply pending migrations only after the organization has an approved database, a tested restore plan and authorization to proceed. In a disposable database, apply migrations in filename order and run the SQL suite with `npm run test:db`. Run `npm run verify`, export the fictional web app with `npm run build:demo`, and use the local Playwright tests under `scripts`. The clock reconnect test requires the synthetic backend export described in the script. Test representative roles, device recovery, concurrent edits and month-end evidence separately in staging.

For a demo rollback, restore the previous static deployment. For an activated workspace, restrict writes first and preserve the immutable time evidence. Reconcile outstanding receipts and decisions with payroll before restoring a verified backup or deploying a forward fix. Historical audits must retain their original schedules, classifications and recorded activity flags.
