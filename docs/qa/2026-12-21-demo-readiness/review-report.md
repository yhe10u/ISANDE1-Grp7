# Demo-readiness QA: 21 December 2026

Working copy of `fix/backend-review-fixes-and-reconciliation` (HEAD `d3cf69d`, plus 49 modified and 20 untracked files, Flyway V1-V21). Live runs used a disposable embedded PostgreSQL backend and a fresh administrator; no shared or persistent data was touched.

## Results

| Suite | Result |
| --- | --- |
| Backend (`./mvnw verify`, real PostgreSQL) | 248 tests, 0 failures, 0 errors, 0 skipped (re-run after the wiring changes below) |
| Frontend unit (Vitest) | 16 files, 138 tests passed |
| Schema/archive checks | 15 passed |
| Production build | Succeeds (one chunk-size warning: `index` 508 kB, `historyPdf` 420 kB) |
| Browser journeys (Playwright, live API) | 21 passed, 0 failed, 0 skipped (previously 14; 7 added) |

## Tests added

- `academic-journey.spec.js`: registrar assigns teacher and adviser; teacher encodes in the UI (invalid and out-of-range input rejected), saves, reloads, submits; the sheet becomes read-only; a second submission edit returns 409; another teacher is denied; registrar finalizes with a required reason (blank reason 400, repeat 409); Academic History shows the grade; adviser sees the roster and is denied Grade Entry.
- `incomplete-grades.spec.js`: INC mark opens a case, registrar logs a follow-up, teacher proposes a grade, registrar closes the case, final mark appears in history.
- `access-scope.spec.js`: a single-campus registrar cannot read, review, edit requirements for, or create applicants at another campus and does not see them in the queue; 11 role-boundary requests are refused; unauthenticated requests get 401.
- `demo-readiness.spec.js`: every role opens every sidebar screen at 1440px and 390px; screens are classified live / placeholder / mock against a pinned list; any 5xx response, page error or horizontal overflow fails the test.
- `helpers/academic.js`: shared fixture for academic journeys.
- Fixed a stale assertion in `staff-roles.spec.js` (it expected placeholders on screens that are now real).

## Follow-up: mock screens wired to the live API

Grade Finalization and Grade Approvals no longer use mock data.

- **Grade Approvals** now calls `/api/academic/grade-corrections` (list, detail, `review`, evidence download). "Approved" is shown for the API's `applied` status. The decision sends both record versions, so stale reviews are refused.
- **Grade Finalization** now uses the grading-window API: scope list and detail, deadline (reason + version required), manual lock, and a new **Finalize Grades** action that is enabled only when every subject has submitted. Filters are disabled while a scope reloads.
- **Additive backend changes**: grading windows return `lockedByName`/`finalizedByName`; window detail returns each class's `teacher` and open-INC count (`unresolvedInc`); correction detail returns `reviewedByName`, `evidenceFilename`, `evidenceSize`; teacher grade rows return `gradeId`. Existing tests were extended to assert them.
- **Principal** no longer sees Grade Approvals: the API requires `grades.review`, which the Principal role does not have, so the link only led to an error. `foundation.test.jsx` was updated accordingly. Giving Principal read access would be a permission-model decision for the team.
- New browser tests (`grade-controls.spec.js`): deadline with reason persists across reload; manual lock turns teacher Grade Entry read-only; finalize is disabled until all subjects submit, then makes grades final; a correction request is approved (grade changes, finalized state preserved) and another rejected (grade unchanged), with the evidence download shown and re-review refused (409).
- The Finalization history list is derived from the server's current window (lock/finalize actor, time and reason); per-edit deadline history is not stored by the API.

## Remaining findings that affect the demo

1. **Fifteen sidebar screens are placeholders** (see the audit): Enrollment Records, Reporting & Monitoring (Registrar, Principal), Class Records and Student Monitoring (Adviser), Assigned Classes and Grade Corrections (Teacher; the request API exists but needs the grade id now exposed), Withdrawal Approvals (Principal), Guidance Records / Student Profiles / Reports (Guidance), Enrolled Student Reference and Clearances (Cashier), plus Administrator System Settings and Audit Log. Guidance and Cashier have no working screen at all. Reporting, official documents, honor roll, cashier roster, guidance and withdrawal APIs are tested in the backend but have no frontend.
2. Spring validates a request body before method security runs, so an unauthorized caller with an invalid body receives 400, not 403. No action is performed; low severity.
3. This branch is behind `main` (for example the ICI2-106 registrar grade lock is not in this working copy).

## Not covered

Real institutional attendance dates and grading policy; honor-roll approval rules; deployed (Supabase) environment; a screen-reader/accessibility audit.

## Update: after merging `main` (2026-12-21)

`main` independently wired Grade Finalization and Grade Approvals and redesigned the sign-in, navigation, enrollment queue, Grade Entry and Academic History screens.
This branch now uses `main`'s versions of those screens, and the browser specs were rewritten against them.

- Backend 393 tests, frontend unit 416 tests, `vite build`: all pass.
- Browser suite (serial, fresh database): the eight specs added for this QA pass (academic journey, incomplete grades, access scope, grade controls x3,
  demo readiness, seeded demo) pass, as do `enrollment`, `qa-acceptance`, `shell` and `user-accounts`.
- Six older browser tests fail the same way on an untouched `origin/main` (checked in a clean worktree), so they are not caused by this merge:
  `auth-setup` (create academic calendar: "Add subject" button), `gap-closure` x3 (setup calls rejected; "Role 1" field), `intake-integration`, `staff-roles` (Advisory Class heading).
- Demo readiness: every sidebar screen is now live for every role (no placeholders), with no server errors, page errors or horizontal overflow at 1440 px and 390 px.
- Long serial runs on one database can fail `enrollment` and `qa-acceptance` because the Setup section lists paginate; they pass on a fresh database.
- Fixed: `seed-academic-demo.py` failed on a second run against the same database (the subject name must be unique); it now retries with a distinct name.
