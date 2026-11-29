# 1. Staff accounts to create (Admin → User management)

All names, e-mail addresses and patients in these files are **fictional**. The database is empty except for the administrator in `.env` (`ambinet@clinic.org`), so nothing here exists yet.

## How to create each account
1. Sign in as the administrator → **User management → Accounts**.
2. Click **Add doctor** (or **Add receptionist**), fill in the name, e-mail and, for doctors, the specialty exactly as written below.
3. The screen shows a **one-time temporary password**. Copy it, then sign in as that person.
4. The app forces a new password at first sign-in. **Choose the password in the last column.** (It follows the rules: 10+ characters, upper case, lower case and a number.) Change it afterwards whenever you like.
5. Each person gets a staff ID by themselves (DOC-001, DOC-002 …) in the order you create them.

Create the doctors **in this order** so the staff IDs match the table.

## Doctors (7)

| # | Full name (type exactly) | E-mail | Specialty (type exactly) | Password to choose at first sign-in |
|---|---|---|---|---|
| 1 | Dr. Priya Nair | priya.nair@clinic.org | Internal Medicine | `Nair-Clinic-2026` |
| 2 | Dr. James Whitaker | james.whitaker@clinic.org | Family Medicine | `Whitaker-Clinic-2026` |
| 3 | Dr. Grace Adeyemi | grace.adeyemi@clinic.org | Pediatrics | `Adeyemi-Clinic-2026` |
| 4 | Dr. Elena Rossi | elena.rossi@clinic.org | Cardiology | `Rossi-Clinic-2026` |
| 5 | Dr. Marcus Chen | marcus.chen@clinic.org | Endocrinology | `Chen-Clinic-2026` |
| 6 | Dr. Meera Pillai | meera.pillai@clinic.org | Pulmonology | `Pillai-Clinic-2026` |
| 7 | Dr. Daniel Park | daniel.park@clinic.org | Orthopedics | `Park-Clinic-2026` |

The doctor in each recording introduces themselves with these surnames (Dr. Rossi, Dr. Pillai, Dr. Nair, Dr. Chen, Dr. Adeyemi, Dr. Park, Dr. Whitaker), so use these exact names.

## Front desk (2)

| # | Full name | E-mail | Password to choose at first sign-in |
|---|---|---|---|
| 1 | Jordan Ellis | jordan.ellis@clinic.org | `Desk-Jordan-2026` |
| 2 | Maya Torres | maya.torres@clinic.org | `Desk-Maya-2026` |

Use Jordan for most of the work. Maya is for the "two receptionists at once" test (check-ins appear on both screens within ten seconds).

## Administrator
Already there (from `.env`). Nothing to create.

## Which doctor covers which specialty (used when you assign patients)

| Specialty | Doctor |
|---|---|
| Internal Medicine | Dr. Priya Nair |
| Family Medicine | Dr. James Whitaker |
| Pediatrics | Dr. Grace Adeyemi |
| Cardiology | Dr. Elena Rossi |
| Endocrinology | Dr. Marcus Chen |
| Pulmonology | Dr. Meera Pillai |
| Orthopedics | Dr. Daniel Park |
