# Department workflows

This guide maps common department responsibilities to NForce. Product documentation informs the user experience. Local employment law, the client’s approved policies and independent reconciliation govern payroll.

## Who does what

| Department or role | Desktop workflow | Boundary |
| --- | --- | --- |
| Employee | Check the published shift, clock in, tag activities and inspect working hours. Review personal results and dispute a released payslip item. | A screen for one employee must never return a colleague’s earnings. |
| Supervisor | Open My team, choose a report and inspect the schedule and daily hours. Submit a time correction from the affected date. | The correction needs an in-chain Manager. Access ends at a break in the active reporting line. |
| Manager | Search reports, review ordinary requests, decide supervisor corrections or issue an exact correction directly. | The team payroll audit includes time and findings. Exclude rates, deductions in currency and net pay. |
| Workforce planning | Publish shifts and rotations, then compare assignments with actual hours and approved leave. | Preserve immutable clock records. Correct the intervals separately. |
| HR | Maintain the business structure and employee lifecycle. Update managers, complete joining or exit tasks and review access after a transfer. | Changing a position title cannot confer a fixed Manager or payroll role. |
| Payroll | Reconcile corrections, confirm approvals and close the week with another payroll reviewer. Check journals, audit and release each revision separately. | Weekly close and posting require operator-enabled test evidence. Posting never sends funds. |
| Finance | Check balanced journal lines and trace corrections back to the source and independent decision. | Bank settlement, electronic filing and external ledger delivery require separate reconciliation evidence. |
| IT and workspace administrators | Configure organization identity, access profiles, clock activities, approval rules, authentication and session policies. | Evaluate effective permissions at the server. Review inherited access when someone changes roles. |
| Sales | Assign responsibility for customer accounts, opportunities and sales territories. Reconcile eligible wins with the applicable commission rule. | A sales record alone cannot authorize a payroll item or bank instruction. |
| Department leadership | Document objectives and supporting activity, request employee input, give feedback and confirm review completion. | Keep individual review text private and separate from organization-wide aggregates. |

## Design sources

- [Microsoft Teams Shifts time sheet report](https://support.microsoft.com/en-us/teams/shifts/export-your-team-s-time-sheet-report-in-shifts) distinguishes planned and actual time and records break hours. NForce also separates paid activities, unpaid gaps and approved corrections.
- [Dynamics 365 manager self service](https://learn.microsoft.com/en-us/dynamics365/human-resources/mss-overview) describes manager access to employee information. NForce uses a restricted reporting-line profile for this workflow.
- [Microsoft Entra lifecycle workflows](https://learn.microsoft.com/en-gb/entra/id-governance/what-are-lifecycle-workflows) covers joining, moving and leaving. Use each event to review assignments and revoke obsolete access.
- [Dynamics 365 performance management](https://learn.microsoft.com/en-us/dynamics365/human-resources/hr-develop-performance-management-overview) and [creating a review](https://learn.microsoft.com/en-us/dynamics365/human-resources/hr-develop-create-performance-review) cover goals, employee contributions and manager feedback.
- [Dynamics 365 sales territories](https://learn.microsoft.com/en-gb/dynamics365/sales/set-up-sales-territories) and [registering commissions](https://learn.microsoft.com/en-us/dynamics365/supply-chain/sales-marketing/tasks/register-sales-commissions) distinguish assignment from compensation rules.
- Oracle’s [Review Journal Entries](https://docs.oracle.com/en/cloud/saas/human-resources/faipc/review-journal-entries.html) and [Distribute Payroll Accounting](https://docs.oracle.com/en/cloud/saas/human-resources/faipc/distribute-payroll-accounting.html) describe review and distribution as separate operations.

These are workflow references. They do not indicate that NForce connects to any of those services. See [release status](../release/workspace-backlog.csv) for verification and activation requirements.
