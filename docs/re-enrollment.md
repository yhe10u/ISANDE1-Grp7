# Returning students (bulk re-enrollment)

`/enrollment/re-enrollment` moves last term's students into a new term in one go, then confirms the ones who arrive. Registrar and Admin accounts can use it, only in campuses where they hold a grant. No migration is needed.

Moving only **holds a place**. It creates a linked, pre-enlisted application and a provisional enrollment. The student becomes enrolled the same way as everyone else: complete documents and at least one recorded Present day inside the approved first-week dates.

## Move to a new term

1. Choose the campus, the old term, the new term and the new section, then **Show students**. The new term must start after the old term and must not have ended.
2. Check the four lists.
3. Choose **Move**. Students are saved in groups of 100. If a group fails, the earlier groups stay saved and **Try again** goes on with the rest.

| List | Who | Can be moved |
| --- | --- | --- |
| Ready | Nothing to look at. Ticked at first. | Yes |
| Check first | A person must decide. Not ticked at first; ticking accepts the notes shown. | Yes |
| Cannot move | Something must be settled first, or there is no known next level. | No |
| Already done | Already has a record for the new term. | No |

**Check first**, only for a new school year: an open INC, a grade below the failing mark set for the old term, a class with a grade missing in any grading period, a grade marked NG or DRP, or no class at all. In both kinds of move: a term between the old and the new one that the student was not in. Within one school year an open INC or a low grade is only a note. Only submitted and finalized grades are read, never a teacher's draft: a draft counts as missing, the same as an empty grade.

**Cannot move**: withdrew from the old or the new term, has a withdrawal waiting for clearance, was never confirmed in the old term, is archived, has an application for the new term waiting (also one that is not linked yet but matches the person; when it is at another campus the text says so without naming the campus), has an open duplicate case, has a newer record in a term between, or, for a new school year, finished Grade 12, has no grade level, or is in a level with no known next one (TESDA / TVET).

The system does not decide on promotion. It lists the facts, and the registrar decides.

### Sections

- **Same section name** is offered only within one school year. Names carry the grade level, so in a new year the registrar chooses a section or **Decide later, place one by one**.
- The new section must be in the same program and the right grade level.
- Seats go by last name. When a section is full, the rest are moved without a section. They can be placed in Enrolled & Assigned after they are confirmed.
- When a section already has classes, a Registrar must add the new students to those classes from Teacher & Adviser Assignments.

### What the new application holds

| From | Details |
| --- | --- |
| Student record | Name, birth date, LRN, sex, suffix, address, guardians. The last four come from the old application only when the student record has none. |
| Old application | Phone, email, voucher, previous school, and the other details of the form. Phone, email and voucher come from the student record only when the application has none. |
| Set by the move | Category `continuing`, the new grade level, and `reenrolledFrom` with the old enrollment and term |

Document checks are copied with who checked them and when, and a note that names the old application. The files stay with the old application. The voucher certificate is copied only within the same school year; a new year needs a new one.

Students who have no enrollment in any term, for example imported records, cannot be listed. The screen shows how many there are. Students who already have an open application are being enrolled and are not counted.

Until it is confirmed, a held place does not replace the student's current term: Academic History describes the latest confirmed term and its documents, and Official Documents leaves the held term unticked.

## Confirm arrivals

Lists everyone waiting to be confirmed for a term, held places and new applicants, by last name. Choose who came, set the date, and **Confirm**. Each student is saved alone, so one refusal does not stop the others, and the reason is shown beside the name.

- The first-week dates must be set first, in First-Week Attendance. The screen shows them and starts on today, or on the last approved day after the first week.
- A student already marked present within those dates is confirmed without a second mark. The row says so.
- A student marked absent or excused on that date is left out. The mark is never changed here.
- Students with incomplete documents cannot be confirmed. The row links to the checklist.

**Give back** frees a held place when a student does not come back. It needs a reason. The provisional enrollment, its class places and its absent marks are removed, the application becomes withdrawn, and the audit log keeps all of it. The student can be moved again later: a change here clears the list in the first tab, so choose **Show students** again. It is refused when the student was marked present or is already confirmed, or when the term already has grades, a withdrawal request, a special order, a guidance case or a note for that student.

## API

All endpoints need `enrollment.manage`. A campus outside the account's grants answers 404.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/enrollment/re-enrollment/preview?campusId&sourceTermId&targetTermId&programId&sectionId&placement&targetSectionId` | The lists above. Writes nothing. `placement` is `same_name`, `section` or `none`. More than 5,000 students answers 413. |
| POST | `/api/enrollment/re-enrollment` | Move 1 to 100 students: `{campusId, sourceTermId, targetTermId, students:[{enrollmentId, version, sectionId, accepted}]}` |
| POST | `/api/enrollment/arrivals/confirm` | Confirm 1 to 50 students: `{date, students:[{applicationId, version}]}` |
| POST | `/api/enrollment/arrivals/release` | Give back 1 to 50 places: `{reason, students:[{applicationId, version, enrollmentVersion}]}` |

`accepted` lists the reason codes the registrar saw. When a new reason appeared after the preview, the student is skipped, not moved. The codes are compared and not stored.

Each student in the answer has a `result`: `moved`, `moved_without_section`, `already_done`, `skipped`, `confirmed` or `released`, with a `reason` when skipped.

A group is moved in one transaction: all of it or none of it. The move runs the same rules as the preview again after taking its locks, so sending a group twice, or two registrars moving the same students, creates each student once. Lock order: advisory lock 142014, applications by id, students, enrollments, sections by id, classes. When the records stay busy for five seconds the answer is 409 and nothing is saved.

## Tests

- `./mvnw test -Dtest=ReEnrollmentTest`. Add `-Dici.reenrollment.students=4000` to measure with more synthetic students.
- `npx vitest run src/test/returning-students.test.jsx`
- `npx playwright test tests/re-enrollment.spec.js`, against a disposable backend only (see the root README).
