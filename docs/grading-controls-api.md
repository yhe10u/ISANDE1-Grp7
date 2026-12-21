# ICI2-25: section grading controls

The Registrar Grade Finalization screen uses these section controls alongside the teacher grade API.

## Authorization and scope

All control routes require a current `grades.review` grant at the section's campus (Registrar in the seeded policy). A teacher token cannot call Registrar routes. An unrelated campus grant from another role does not extend grading scope. Out-of-scope section/period detail and mutations return 404. An explicitly unauthorized campus list filter returns 403. ADMIN is not implicitly granted grading-review authority.

## Read endpoints

- `GET /api/academic/grading-windows`: paginated section/period directory. Optional filters: `campusId`, `termId`, `sectionId`, `gradingPeriodId`, exact `gradeLevel`; `page` starts at 0, `size` is 1–100. Response: `items`, `total`, `page`, `size`.
- `GET /api/academic/sections/{sectionId}/grading-periods/{periodId}/window`: response has `window`, `classes`, and the latest 50 `history` events. Classes include teacher, active roster counts, submitted and finalized counts, incomplete counts, and approval state. The period must belong to the section's term.

`window` contains section/campus/term/period identifiers, deadline, manual lock and finalization timestamps/actors, last reason, version and section policy status (`open`, `locked`, `finalized`). An unconfigured policy has version 0. Legacy per-class grading windows remain additional restrictions; section status does not override those class policies.

## Write endpoints

`PUT /api/academic/sections/{sectionId}/grading-periods/{periodId}/deadline`

```json
{
  "deadline": "2026-11-28T17:00:00+08:00",
  "version": 0,
  "reason": "Submission deadline approved by the Registrar"
}
```

The deadline is an offset-aware ISO timestamp and must be in the future (database clock); a past or present deadline returns 400. To close grading now, use the lock action, which records `lockedAt`/`lockedBy`. Once the deadline has elapsed, or a manual lock/finalization exists, this endpoint cannot reopen the section by extending it. Before cutoff a versioned deadline edit is allowed. Use the explicit reopen action to clear a deadline or manual section lock before finalization.

`POST /api/academic/sections/{sectionId}/grading-periods/{periodId}/lock`

`POST /api/academic/sections/{sectionId}/grading-periods/{periodId}/reopen`

`POST /api/academic/sections/{sectionId}/grading-periods/{periodId}/classes/{classId}/approve`

`POST /api/academic/sections/{sectionId}/grading-periods/{periodId}/finalize-approved`

`POST /api/academic/sections/{sectionId}/grading-periods/{periodId}/finalize`

These actions accept:

```json
{
  "version": 1,
  "reason": "Registrar review completed"
}
```

Use the version from the latest read response; 0 means no section policy exists. A successful policy mutation increments its version. Missing/invalid fields return 400; stale versions, repeated terminal actions and invalid state transitions return 409. Every reason must contain non-whitespace text and be at most 2,000 characters.

Manual lock freezes teacher draft saves and submission. Reopening clears the section cutoff and manual lock. Class-level locks and existing submitted grades retain their state. A finalized section cannot reopen.

Approving a class records the registrar against the current active roster and grade revision. A roster or grade change invalidates that approval. The Grade Finalization screen uses `finalize-approved`, which requires current approval for each active subject and at least one active roster. The existing `finalize` endpoint continues to enforce submission readiness for existing API callers.

Both finalization routes require complete submissions from active rosters. Empty offerings are skipped and returned in `skippedClasses`. Finalization and the section lock are atomic. Numeric values and INC/NG/DRP marks are retained, and grade versions increment.

Section enrollment and subject-class membership are distinct. This service validates configured active class rosters. Creating a class offering (`POST /api/academic/class-offerings`) adds every active (provisional or enrolled) student of that section and term to the class roster. Students who join the section later are added with `POST /api/academic/class-offerings/{id}/members/sync?academicYearId=&termId=` (requires `enrollment.manage`; safe to repeat; the response includes `addedMembers`). Per-subject membership changes are described in "Per-subject class membership (ICI2-94)" below. This service does not close enrollment. New subject offerings are rejected for a section with any finalized period, avoiding a new ungradable subject beneath an already-finalized section.

## Per-subject class membership (ICI2-94)

Both endpoints require `enrollment.manage` and are campus-scoped (other-campus classes or enrollments return 404). The class's term must match `termId`, and `academicYearId` must own that term.

- `DELETE /api/academic/class-offerings/{id}/members/{enrollmentId}?academicYearId=&termId=&discardDrafts=false` removes one student from one class. Returns the class plus `removedEnrollmentId` and `discardedDrafts`.
- `POST /api/academic/class-offerings/{id}/members` with `{academicYearId, termId, enrollmentId}` adds one provisional/enrolled student of the same campus and term, including a student from a different section (201). Already a member returns 409; non-active students 409; wrong campus/term 400/404.

Grade rule on removal: a submitted or finalized grade always blocks removal (409, message says so). **Draft grades also block by default** (409 naming the draft count); the registrar must pass `discardDrafts=true` to delete the draft rows together with the membership. Drafts are never discarded implicitly. Both changes are rejected (409) once any period of the class's section is finalized.

`sync` and class creation skip students deliberately removed from a class of their own section (table `class_membership_exclusions`), so a sync never undoes a removal. Adding the student again clears the exclusion. Cross-section additions need no exclusion.

Audit: `class_memberships` insert/delete, `class_membership_exclusions` and discarded `grades` rows go through the standard `audit_logs` triggers with the acting user (`app.actor_id`). Grade entry, finalization, honor roll, advisory records, history and official documents all read `class_memberships`, so they reflect the change immediately. Honor roll keeps its "exactly one class membership per configured subject" rule: a removed student reports `missing_subject`, a student in two classes of the same configured subject reports `ambiguous_subject`.

Migration `V26__class_membership_exclusions.sql` replaces the membership-to-enrollment section foreign key with a term-level key (so cross-section members are possible) and creates the exclusions table.

## Enforcement, concurrency and audit

- Policies are stored per section and period, including when there are no classes yet. Later classes inherit section locks/deadlines. They cannot bypass the restriction through an absent class-specific window.
- The Registrar mutation locks the section, then offerings in ascending ID order. Teacher mutations lock their offering before evaluating controls. They cannot race past a manual section lock or finalization.
- Teacher reads expose the earliest section/class deadline. Either manual lock, or either elapsed deadline, blocks both draft and submit writes with **403**. This intentionally replaces the old class-lock 409 response to match the implementation plan; ordinary stale-grade/duplicate-submission conflicts remain 409.
- The PostgreSQL wall clock (`clock_timestamp()`) evaluates deadlines after waiting for the offering lock. Teacher writes check again after processing the batch and roll back if the deadline crossed. This is request-transaction cutoff enforcement, not a scheduler that stamps `locked_at` at the deadline or a guarantee about network delivery time.
- An elapsed deadline reports `locked` even if `lockedAt` is null. Manual lock and finalization record their explicit actor/timestamp.
- Section policies and grade changes use the existing transaction actor and append-only before/after audit triggers. A single transaction covers grades, policy and audit events. Prior reasons remain in the audit history.

## Deadlines and empty class offerings (ICI2-93)

- Past deadlines are rejected with 400 (`Deadline must be in the future...`). A deadline that later elapses reports `status: locked` with `lockedAt`/`lockedBy` null; no actor is invented, since no scheduler stamps the lock.
- Finalization skips class offerings with no active (provisional or enrolled) members, for example an elective whose students all withdrew. The finalize response adds `skippedClasses` (`classId`, `subjectCode`, `subject`) so skipped offerings are visible. Every non-empty offering must still have all grades submitted. A section whose offerings are all empty can be finalized; it finalizes no grades.

## Migration and verification

New migration: `V13__section_grading_controls.sql`. Published V1–V12 are unchanged. Fresh and previously published databases upgrade through Flyway. The existing unpublished-history bridge still applies before the new migration. Do not run Flyway repair or reset a shared database to adopt this change.

Integration coverage is in `GradingWindowTest`: deadline persistence, stale controls, manual locks, elapsed section and legacy class deadlines, post-lock reads, teacher write rejection, cross-campus/mixed-grant denial, finalization rollback, audit actor, late class inheritance, prevention of new offerings after finalization, two simultaneous Registrar locks/finalizations, a teacher batch racing a lock, and a teacher blocked until after deadline. `GradeSubmissionTest`, foundation/upgrade tests and the complete backend suite remain regression gates.

No migration or grading change was applied to the shared Supabase database during development. The original local app and its uncommitted frontend fixes remain separate from this worktree.
