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

A setting change affects future clock actions in this organization. Regular work stays paid so there is always a way to return to the work timer. Night hours, overtime thresholds and the definition of deductible hours stay outside this editor. Hidden tags stay in historical records.

The demo uses fictional data and resets on reload. Live persistence requires the pending migrations. Use an independently approved local policy, including any applicable minimum paid rest obligations, before allowing edits in a real organization.

## Use the clock

1. Clock in and open **Tag activity**. Each option shows its paid status.
2. Select a paid activity to track how time was used while the work timer runs. Choose **Regular work** to finish it or select another paid activity.
3. Selecting an unpaid activity pauses the work timer once. Use **Resume work** or clock out.
4. Check the activity history. A new policy applies to new actions. The status recorded for a started activity survives changes to the policy and to its visibility.

If the connection drops, the current account can queue up to 24 actions within one shift. Only valid next actions are offered. Keep the page open on the web. Reconnect before starting another shift. NForce records an action at the server time when it reaches the server. A break and a return queued during an outage can therefore appear very close together. Review the timeline and request a time adjustment for any missing interval.

A retry reuses the same receipt and shift. Server time at reconnect determines the timestamp of an action that did not reach the server. If the server recorded the original, the receipt prevents it being counted twice. If the applicable policy changed before an unrecorded tag reached the server, review the updated label and reselect it. When a receipt needs manual review, refresh the recorded timeline first. Web recovery lasts for the open page. Native recovery uses the device's secure session storage.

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

### Correct time from a schedule

Open a day in the employee schedule or hours table. Review the punches and scheduled hours. Enter a change to the last out time, add or remove a specific interval, or review a proposed fill for schedule gaps. Include a reason and verify the recalculated preview.

When the schedule specifies an unpaid meal duration without a start time, NForce places the unobserved part at mid-shift for the suggested gaps and late or undertime calculations. Recorded pauses and approved worked intervals take precedence. Review a suggested gap against the actual meal before sending it.

A Supervisor submits a request. Any eligible Manager in that employee's reporting chain can approve or return it in the approvals table. An eligible Manager can also issue a direct change. No one approves their own time. A custom role name cannot grant this authority. Pending and returned requests do not change worked hours. The server checks for overlap, future time, open shifts, stale requests and locked periods. Original attendance evidence and the signed correction remain separate.

A completed payroll audit is read-only. Employees see their own released results, line managers see report hours and findings, and payroll reviewers retain the authorized detail. The working-hours response and export use a dedicated list of time fields. Monetary totals, rates, tax information, private notes and bank data do not belong in the team hours view.

### Check the workflow with sample records

1. In **More → Settings**, choose Owner. Change the paid status of Training in **Organization → Clock activities** and save.
2. Switch to Staff without reloading. In **Clock**, start a shift if needed. Check that Training shows the new status and try a paid activity. An unpaid tag pauses the work timer.
3. Switch to Supervisor. In **My team**, select Jordan Lee and a past, unlocked schedule date. Propose a short additional time range with a reason. Confirm that the row is pending and its worked hours have stayed the same.
4. Switch to Manager and inspect the range in **Approvals**. Approve it. Search for Jordan Lee in **Payroll audits → Working hours**. Confirm the changed time and daily totals. Open a completed audit and verify that the historical row is read-only.

## Rollout and verification

Apply pending migrations only after the organization has an approved database, a tested restore plan and authorization to proceed. In a disposable database, apply migrations in filename order and run the SQL suite with `npm run test:db`. Run `npm run verify`, export the fictional web app with `npm run build:web`, and use the local Playwright tests under `scripts`. The clock reconnect test requires the synthetic backend export described in the script. Test representative roles, device recovery, concurrent edits and month-end evidence separately in staging.

For a demo rollback, restore the previous static deployment. For an activated workspace, restrict writes first and preserve the immutable time evidence. Reconcile outstanding receipts and decisions with payroll before restoring a verified backup or deploying a forward fix. Historical audits must retain their original schedules, classifications and recorded activity flags.
