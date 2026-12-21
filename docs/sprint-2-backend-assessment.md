# Sprint 2 backend assessment: 18 November 2026

Read-only comparison of the live Jira Sprint 2, the local working copy at `7109d2a`, and GitHub main `b6eb6f669760c5bdd9ad324b40c4204f8b53f6c0`. Jira access was authenticated; no statuses, assignees or sprint settings were changed.

The local checkout is 17 commits behind current main. Its uncommitted frontend/prototype/QA files remain in place. An isolated implementation worktree was prepared at `/tmp/ici-sprint2-backend` on `codex/sprint2-grade-locks`, based on current main. No feature source changes have been made there at assessment time. The running shared Supabase backend was not restarted or upgraded.

## Phase 0: documentation and implementation discovery

Sources: live Jira backlog and descriptions of ICI2-25/26/27/30/31/32/33; repository implementation plan; setup, authentication, enrollment and requirement service patterns; published V1–V12 migrations; current upstream academic services/controllers and grade tests. The discovery agent independently inspected local schema, APIs, permissions, audit and real-PostgreSQL test patterns.

Sprint 2 is planned for November 16–28 and contains 12 items: 9 To Do, 1 In Progress, 2 For Review. The board still presents Start sprint. All items are unestimated.

| Ticket | Live Jira | Backend assessment |
| --- | --- | --- |
| ICI2-25 Grading finalization/locks | To Do, unassigned | Missing registrar lock/deadline/finalization service. Upstream teacher APIs check explicit locked_at, but ignore elapsed deadlines. Best first new backend slice. |
| ICI2-26 Correction requests | To Do, unassigned | Schema exists; no request/upload/status service. Requires assigned-teacher scope, justification, protected evidence storage and locked/finalized grade rules. |
| ICI2-27 Correction adjudication | To Do, unassigned | Schema exists; no review API. Needs optimistic versions and atomic grade/correction/audit updates; depends on 25/26. |
| ICI2-28 INC monitoring | In Progress, Pauline | No corresponding implementation in current main. Coordinate API contract with Pauline; do not duplicate her active task. |
| ICI2-29 Academic history | For Review, Elijah | PR 18 merged; AcademicHistoryController/Service and frontend PDF summary exist upstream. Retain and test rather than rebuild. |
| ICI2-30 Withdrawal clearance | To Do, unassigned | Adviser endorsement listing/decision exists through PR 17. Request creation, principal/cashier steps, completion/standing/release gates still need implementation. |
| ICI2-31 Report query engine | To Do, unassigned | No report service. Implement campus-scoped, parameterized aggregation with year/period/grade/section filters using actual Spring JDBC stack. |
| ICI2-32 Operational report exports | To Do, unassigned | No production backend preview/export endpoints. Depends on 31; UI is separate work. PDF/CSV choices need a supported library and tested escaping. |
| ICI2-33 Guidance monitoring | To Do, unassigned | No guidance API. Grade/INC/credential data exists, but consecutive absence rules need ICI2-44 daily attendance and calendar data from Sprint 3. Orientation attendance cannot supply that signal. |
| ICI2-42 Academic setup | To Do, unassigned | CRUD API already implemented for subjects, academic years, terms and grading periods, with validation/versioning/audits. Live local save/reload checks passed. Review existing work instead of rebuilding. |
| ICI2-43 Grade drafts/submission | To Do, unassigned | Persistent GradeController/GradeService and integration tests merged in PR 16. Review existing API; integrate deadline/lock enforcement with 25. |
| ICI2-41 Assignments | For Review, Anton | AcademicController/Service, migration V12, frontend and integration tests merged in PR 17. Retain as prerequisite. |

### Allowed APIs and patterns

Paths below refer to GitHub main/worktree, not the older local backend:

- `auth/AccessPolicy.java`: `campuses(String permission)` and `hasPermission(String permission)` bind a permission to the same current active role/campus grant. Use `grades.review` for Registrar grading controls, `grades.encode` for assigned teachers, `reports.read` for reports, and `guidance.manage` for Guidance. ADMIN is not automatically granted every permission.
- `academic/GradeController.java`: GET class grading periods/gradebook, PUT class grade drafts, POST class grade submission. Preserve existing frontend contracts.
- `academic/GradeService.java`: mutating teacher operations lock `class_offerings` before grade rows. Lock/finalization operations must serialize against the same aggregate and use a consistent lock order.
- `academic/AcademicService.java`: class creation locks its section; account assignments and adviser decisions are versioned and campus scoped. Preserve those checks when adding section-level controls.
- `requirements/RequirementService.java`: transactional actor attribution via `set_config('app.actor_id',...,true)`, optimistic conflict rejection and scoped 404 patterns.
- `src/test/java/ph/edu/ici/GradeSubmissionTest.java`: Spring Boot RANDOM_PORT, real HTTP Bearer requests and embedded PostgreSQL fixture for grades.
- `EnrollmentWorkflowTest.java`: real concurrent HTTP mutation patterns. Use disposable PostgreSQL, never shared Supabase, for automated conflict/migration tests.
- Published V1–V12 must remain byte-for-byte unchanged. The next migration slot at this snapshot is V13; refresh upstream before publishing.

## Phase 1: integration baseline

Use the isolated current-main branch. Verify baseline backend tests and migration startup before feature edits. Keep the original working copy and its live server unchanged. Copy existing HTTP/database test scaffolding from GradeSubmissionTest; record the exact base SHA.

Guard: do not cherry-pick only an academic controller while omitting its service, tests, V12 or reconciled prerequisites. Do not run migrations against the shared demo during development.

## Phase 2: ICI2-25 lock/deadline/finalization backend

Implement authenticated Registrar read/control endpoints scoped by campus, section, term and period. Add explicit version checks, actor/reason/timestamps, deadline cutoff enforcement and manual lock/finalization semantics. Use the class/section row locking patterns above so teacher writes cannot race a lock. Finalization must validate the entire selected grade set before committing; no partial finalization.

Settle the API contract deliberately: the implementation plan specifies 403 for locked teacher writes, whereas current upstream returns 409. Document and test any change. Preserve existing numeric/INC validation and teacher assignment authorization. Define how classes added after a section lock inherit the restriction, rather than silently reopening that section.

Verification: real PostgreSQL HTTP tests for Registrar/campus scope, deadline cutoff, manual lock, post-lock draft/submit rejection, read access, stale versions, incomplete submission rejection, all-or-nothing finalization, audit attribution, lock-versus-teacher-write concurrency and fresh/V12 migration upgrades.

## Phase 3: corrections backend (ICI2-26/27)

Copy assigned-class authorization and grade version validation; add request/read/evidence upload and authorized evidence download, review queue and reasoned approve/reject endpoints. Apply the grade, request state and audit changes in one transaction. Coordinate finalized INC changes with Pauline rather than inventing a competing resolution flow.

Verification: evidence size/type/path controls, wrong teacher/campus, stale original grade, repeated/double decisions, concurrent approval, preserved old/new marks and both actors. Never accept arbitrary filesystem storage keys from callers.

## Phase 4: withdrawals backend (ICI2-30)

Extend the existing adviser endorsement contract with request creation, principal decision, cashier reference clearance and terminal completion. Reuse V12 clearance version fields. Enforce the agreed order and audit each step; only all-required-cleared requests may update standing or permit release.

Verification: office-specific permission/campus/assignment checks, rejected or incomplete gates, repeated decisions, concurrency and retained academic history.

## Phase 5: reporting/export backend (ICI2-31/32)

Build a bounded, parameterized Spring JDBC query contract with authorized campus intersection and validated filter relationships. Add JSON previews and CSV/PDF exports from the same filtered dataset. Do not introduce JPA merely because the old planning document lists it; this application uses JDBC.

Verification: campus isolation, combined-filter correctness, empty results, pagination, totals, CSV formula escaping, PDF output and query/runtime budgets with synthetic disposable fixtures.

## Phase 6: guidance contract and final verification

Separate available grade/INC/credential flags from unavailable daily attendance signals. Coordinate 28 and 44 before claiming full guidance acceptance. Require institution-defined thresholds and school-day semantics rather than guessing them.

Run the complete backend verification/package suite, migration upgrade checks and relevant existing frontend contract tests. Produce API handoff documentation and tested revision evidence. Jira completion follows team acceptance, not this assessment.
