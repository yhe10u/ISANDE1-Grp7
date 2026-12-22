# ICI Local 2.0: owner demo walkthrough (about 25 minutes)

Scope: the screens that work end to end. Everything here was exercised by the live browser tests in
[2026-12-21 demo-readiness QA](qa/2026-12-21-demo-readiness/review-report.md). The **Applicants** screen is newer than that run:
it replaced Enrollment Queue, Evaluate Applications and Requirements. Use fictional names and labelled demo dates only.

## Before the day (about 15 minutes)

1. Backend (disposable database; **do not stop it once the demo starts, records vanish when it stops**):
   `cd ICILocal2.0/backend && python3 run-review.py`, choose an admin password (12+ characters), wait for startup.
2. Frontend: `cd ICILocal2.0/frontend && npm ci && npm run dev -- --port 5173 --strictPort`, open http://127.0.0.1:5173/sign-in.
3. Enrollment data: `python3 scripts/prepare-demo.py` (from the repo root). It prints a demo Registrar login, a demo term,
   two Grade 11 STEM sections (capacity 1 and 2) and one existing student for the duplicate demo.
4. Academic data: `python3 scripts/seed-academic-demo.py` (from the repo root; `--students 6` by default). It prompts privately for the
   administrator password and one password for the demo Registrar, Teacher and Adviser, then creates a term, a Q1 grading period,
   a subject, the three logins, one Grade 11 STEM section with fictional enrolled students, the class offering and the adviser.
   It also creates five fictional applicants still in progress (surname **Sample**) so the Applicants tabs are not all enrolled.
   It prints the three usernames, the roster and those applicants. Nothing is deleted or overwritten, and each run creates a fresh set.
5. Rehearse once end to end (sign in as the printed Teacher, enter grades). Sign out before you start.
   If Grade Entry says "No assigned classes", choose the demo's term in the **Term** dropdown (entries read "<year> · <term>"); the screen opens on the newest year.

Roles you will use: Registrar (main), Teacher, Adviser, Administrator.
Avoid improvising in: Principal, Guidance and Cashier logins, Reporting & Monitoring, teacher Grade Corrections. Every sidebar screen now opens
without errors for every role (automated check), but only the flows scripted below have been exercised end to end.

## Act 1: Enrollment (Registrar, about 8 min)

Open **Applicants** first and show the tabs. One run of the seed script leaves these **Sample** applicants:

| Tab | Who | Documents | Next step |
| --- | --- | --- | --- |
| Needs review (2) | two submitted | 0 of 4 and 2 of 4 | Review & pre-enlist |
| Pre-enlisted (2) | two reviewed | 2 of 4 and 4 of 4 | Open checklist, Record attendance |
| Duplicates (1) | the first pre-enlisted one, submitted again without an LRN | 0 of 4 | Resolve duplicate |

To resolve the Sample duplicate, choose **Reject incoming duplicate; retain canonical record** (**Same person** is refused because that student
already has a reviewed application this term). Until it is decided, the matching pre-enlisted applicant cannot be confirmed.

| Step | Screen | Do | Say |
| --- | --- | --- | --- |
| 1 | Applicant Intake Form | Capture a new Grade 11 STEM applicant with a guardian. Submit. | One record replaces the paper form and spreadsheet. |
| 2 | Applicants | Search for the applicant. Under **Next step** choose **Review & pre-enlist** to open the record, then **Review and pre-enlist**. Reload. | Everything persists; the registrar decides explicitly. |
| 3 | Duplicate Records | Capture a second applicant using the prepared existing student's exact name, DOB and LRN. Open Duplicate Records, open the **DemoAlex** case (the Sample case is listed too), compare highlighted fields, choose **Same person**, enter a reason. | The system catches repeat students and keeps one identity, with a reason on record. |
| 4 | Applicants (drawer, **Requirements** tab) | Back on Applicants, choose **Open checklist** for the applicant from step 1. For each of the four mandatory credentials choose **Edit**, set **Submitted**, **Save**. Reload (the drawer reopens). | Completeness is computed; every change is attributed and timestamped. |
| 5 | First-Week Attendance | In the drawer choose **Continue to attendance**. Set the fictional campus dates (label them demo-only), record **Present** inside the range, then **Confirm enrollment**. Show that a date in the gap is rejected. | Enrollment cannot be confirmed on missing documents or attendance. |
| 6 | Section Configuration / Enrolled & Assigned | Assign the student to the capacity-1 section, then try a second student: it shows Full and is blocked. | Capacity is enforced, even for simultaneous clicks. |

Act 1 uses the sections from `prepare-demo.py` and is independent of the seeded class, so the two demos do not interfere.
The Sample applicants belong to the seeded class's term, so they cannot be placed in the Act 1 sections.
Clicking an applicant's name opens a drawer with **Summary** and **Requirements** tabs; **Open full record** goes to the applicant's page.
Rehearse this click-path once before the day.

## Act 2: Assignments (optional, about 1 min)

Already done by the seed script. Show **Teacher & Adviser Assignments** as the Registrar: the class offering and adviser are listed.
Say: classes and advisers are assigned by the registrar, and teachers only see their own classes.

## Act 3: Grading (Teacher, about 5 min)

Sign out, sign in as the Teacher. **Grade Entry**:
- Type `abc` (inline error) and `101` (range error) to show validation. Enter a numeric grade for one student and `INC` for the other.
- **Save draft**, reload (values persist), then **Submit grades**, confirm. The sheet turns read-only.

## Act 4: Registrar review (about 6 min)

Sign in as the Registrar.
1. **Incomplete Grades** (do this *before* finalizing): the INC appears as a case under "LIVE RECORDS". **Review**, log a follow-up (Phone + note).
   Sign in as the Teacher, open Incomplete Grades, propose a grade with a note. Back as Registrar, **Review**: the proposed grade is shown read-only (the Registrar cannot type a grade), add a remark and **Approve proposed grade**. **Reject and return to teacher** is the alternative.
   Say: INC cases are tracked until resolved, with every contact logged.
2. **Grade Finalization**: pick the scope (academic year, term, period, grade level, section). Show per-subject progress (for example 2 / 2).
   Step 1 **Save deadline**. Step 2 **Lock submissions** (teachers see "Period locked"; **Reopen submissions** needs a recorded reason).
   Approve each subject in "Readiness by subject" (**Approve**), then Step 3 **Finalize grades** and **Confirm finalize**.
   Say: after finalization, direct edits are blocked; changes need a formal correction with evidence.
3. **Academic History**: search the student, **Open history**: grades per period, section history, credential completion. Click **Export PDF summary**.

## Act 5: Advisers and access control (about 3 min)

- Sign in as the Adviser: **Advisory Class** shows the roster, and `/academic/grade-entry` is Access denied.
- Sign in as the Teacher and open `/academic/finalize-grades`: Access denied.
- Optional: **User Accounts** (Administrator) to show roles, campus scope and administrator-mediated password recovery.

## Known limits (say them before you are asked)

- Guidance, Cashiering, Principal oversight, Reporting & Monitoring, Class Records and Student Monitoring open, but they are not scripted or rehearsed here. Check them yourself before showing them.
- **Grade Approvals** is live. Its queue is empty until a teacher files a correction request (Teacher > Grade Corrections, needs a finalized period and an evidence file). Rehearse that path before relying on it.
- Honor-roll rules, real attendance dates and grading policy still await the school's approved values.
- The demo database is disposable. A production deployment uses the persistent database.

## If something goes wrong

| Symptom | Fix |
| --- | --- |
| Sign-in loops or "session expired" | Sign out, hard reload, sign in again. |
| "Application failed to start" in the backend terminal | Another process holds port 8081 or 5432. Stop it and rerun `run-review.py`. |
| No term or section in a selector | Re-run `scripts/prepare-demo.py` and use the printed names. |
| Finalize grades is disabled | Every subject must be submitted by its teacher and then approved in "Readiness by subject" (this is expected behaviour, explain it). |
