# Organization settings on desktop

The [public demo](https://nforce.nasrinai.com/) uses fictional records. In **More → Settings**, switch the demo workspace profile to **Owner**. Open **Organization** in the left sidebar. Use the profile selector without reloading to check the result as another employee. Reloading resets the demo data.

## Set up a client workspace

1. **Business profile** holds the display name, legal name, industry, business email, phone, website and address. Choose a square PNG or JPEG of at most 96 KB and 2048 pixels per side on the web, select a sidebar color, and check the preview. Save to apply the name, logo and color to the workspace. Employees receive only the public brand and their own access information through the identity endpoint. Contact fields stay with administrators.
2. **Departments** shows member counts and the number of restrictions set directly on each department. Add a unit or select a row to rename it. A rename retains the department ID and the assigned people. For reorganizations, use **Access rules → Employees → Edit employee** to set a role, manager, department and team. The existing employee form enforces assignment authority and reporting-loop checks.
3. **Access rules** lets an owner select employees, roles, departments or the entire organization. Search for a name, manager, role or department. Select a row and review the controls beside it. Turning on a switch restricts that action. Save each edit before changing rows or tabs. Check changes in **More → Administration → Audit**.
4. **Extra access to all sales deals** is an individual setting. View opens all accounts and deals in the organization. Edit also permits changing them unless a restriction applies. None removes the additional grant. Existing role access continues. Use the grant only if that person should see the whole pipeline, including amounts. It cannot be applied in bulk or grant HR, admin or payroll access.

5. **Custom roles** lets the Owner combine multiple access profiles for a person. Select employees to add or remove one profile across the selection. Open an employee to replace that person's selection. Review the effective limits before saving. A profile can restrict employee actions, scheduling, work, sales and exports. Its optional sales access is separate from access to time and pay. If profiles disagree, any applicable restriction wins. Removing a profile leaves restrictions from other sources intact.
6. **Clock activities** controls paid status, visibility and labels, including up to 24 custom tags. Use **Overtime and night hours** for future working-hours reviews. The [hours guide](../release/organization-hours.md) explains historical tags, paid lunches and overnight schedules.
7. **Notifications → Delivery settings** is outside Organization. Approved channels and organization policy limit the options employees can enable. Email and push start disabled.

Roles provide the starting permissions. Direct, departmental, role and organization restrictions combine. Restoring one control leaves the other restrictions in place. Moving an employee between departments changes the matching department rules. Individual limits follow the employee. The hosted database clears individual settings when a membership leaves active status. An active session may need a refresh before a changed control appears. The server checks writes independently.

Only a current reporting relationship gives a Supervisor or Manager operational access to a report. This includes indirect reports across department boundaries. A Supervisor proposes changes and a Manager in that chain can approve or issue them directly. Sharing a department, changing a job title or naming a custom role does not add approval rights. Recheck pending assignments, team reports, downloads and audit access after a transfer.

## Department guide

These are suggested starting points for client administrators. Department membership alone never creates a reporting relationship.

| Department or responsibility | Recommended configuration | What to check |
| --- | --- | --- |
| Business owner | Set company identity, assign roles through employee records and review access exceptions. | Test a second employee profile after saving. Keep an owner available to recover access. |
| HR and People | Give HR staff the HR role. Restrict employee maintenance or offboarding separately for staff who should only review records. | Check who can see private records. Restricting an edit does not revoke a role's existing read rights. |
| Operations and scheduling | Give planners Operations. Limit schedule publishing and team assignment for coordinators. | Confirm planners can edit the intended schedules and supervisors see their own reporting chain. |
| Service teams | Assign Staff, Supervisor and Manager roles and maintain the reporting chain. Restrict task creation or assignment if needed. | Supervisors propose time adjustments. Managers in the chain can approve or issue directly. Check a peer team's timesheet stays out of scope. |
| Finance and payroll | Assign the Payroll role to authorized reviewers. Keep operational time, audit findings and compensation separate. | Managers receive time and findings for reports. Employees receive their own results. Test independent release review before live payroll. |
| IT and administration | Use Org admin for the profile, branding, department names and audit review. | Workspace administration alone cannot save access restrictions or grant sales access. |
| Sales | Grant an individual View or Edit for the organization pipeline. Set a department restriction on deal editing for read-only groups. | Check visibility of deal amounts, revocation and the interaction with role defaults. Per-account territory access is outside this release. |
| Executives | Use the Executive role for organization reporting. Keep approvals tied to actual reports. | Review aggregate metrics separately from private employee and payroll information. |

## Research behind these choices

- [SAP SuccessFactors role-based permissions](https://help.sap.com/docs/successfactors-compensation/implementing-and-managing-variable-pay/what-are-role-based-permissions) distinguishes who receives a role from the population they act on. NForce keeps the employee's reporting chain independent from departmental policies.
- [Dynamics 365 Human Resources](https://learn.microsoft.com/en-us/dynamics365/human-resources/hr-personnel-departments-jobs-positions) separates operating units, jobs and positions. NForce keeps department, manager, title and role as distinct employee fields.
- [Microsoft Entra company branding](https://learn.microsoft.com/en-us/entra/fundamentals/how-to-customize-branding) describes tenant-specific visual identity. NForce applies branding inside the signed-in desktop workspace. The hosted login page is separate.
- [Microsoft Entra administrative units](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/administrative-units) and [Microsoft Shifts](https://learn.microsoft.com/en-us/microsoft-365/frontline/schedule-owner-for-shift-management) illustrate separate scopes for IT and schedule managers.
- [Oracle HCM payroll flow security](https://docs.oracle.com/en/cloud/saas/human-resources/faupf/flow-security-and-flow-owners.html) separates payroll data access from task privileges. NForce preserves the existing review and release requirements.
- [Dynamics 365 Sales roles](https://learn.microsoft.com/en-us/dynamics365/sales/security-roles-for-sales) describes different responsibilities for sellers and sales managers. NForce offers two optional pipeline levels for an individual employee.

## Hosted rollout and recovery

Run the ordered migrations in an approved isolated environment, including `20261229000000_organization_settings.sql`, before using this version of the authenticated client. No production database is attached to the demo. Test at least two tenants and a revoked membership. Inspect calls to `organization_identity`, `organization_settings` and `save_organization_settings`, revision conflicts, access denials and redacted audit events. Use the version returned by the server on every save. Reload on conflict and review the newer settings before retrying.

The web release can be rolled back independently. For hosted data, remove an erroneous grant or restriction through the owner interface, then verify access again. Preserve the stored restrictions and audit history on rollback. Replacing the permission function with an older definition can silently remove restrictions. Use a reviewed forward migration for any database correction. Live payroll posting, provider integrations, client-specific sign-in domains and unrestricted custom role design are separate from these controls.
