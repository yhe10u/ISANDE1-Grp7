# Enrollment completion and acceptance

Updated 10 November 2026. Scope is Epic 2 / ICI2-13–19 in the [implementation plan](reference/implementation-plan.md), plus the authentication/setup needed to operate those workflows. Academic records, report exports, billing/payment and legacy-data cutover are separate scope.

## Current implementation

| Ticket | Implemented workflow | Acceptance evidence |
| --- | --- | --- |
| ICI2-13 | Exact LRN / normalized fuzzy-name-DOB detection; persisted review queue; scoped side-by-side comparison; same-person linking, distinct-person decision and incoming rejection; reasons, versions and immutable history | Backend tests and real browser duplicate/returnee journeys |
| ICI2-14 | Walk-in intake, guardian/demographic/voucher/program data, queue, explicit review and permanent identity linking; campus/program/status/search plus academic-term filtering | Real intake-to-allocation browser journey; term filter component regression |
| ICI2-15 | Four document states, notes, verifier/time, attributed immutable before/after history and stale-save conflicts | PostgreSQL and two-tab browser checks |
| ICI2-16 | Persisted checklist, completeness summary, follow-up contacts and history; combined campus/term/program/completeness/search directory filters | Checklist browser journeys and combined-filter regression |
| ICI2-17 | Configurable campus/term orientation and first-week ranges, eligibility blockers, versioned attendance and authoritative confirmation | Browser confirmation journey and backend date/gate/concurrency tests; owner-confirmed policy: at least one qualifying Present record |
| ICI2-18 | Scoped section configuration, adviser/room/grade/program/term, protected edits/deletion and capacity limits | Real section CRUD and simultaneous-seat backend tests |
| ICI2-19 | District/transport filters, current seat counts, assignment/reassignment/removal, scope/compatibility/full-section guards | Live assignment, reload, conflict and final-seat browser/backend tests |

This is implementation/QA status, not an automatic Jira Done decision. Use the [manual acceptance checklist](demo-13-19-checklist.md) on the shared/presentation revision before closing each issue.

## Latest completion work

- The main enrollment queue now includes an academic-term selector, making the existing demo guide's term filter possible. Filter changes reset pagination; Clear filters resets the term too.
- Requirements now has campus and academic-term selectors, combined with the existing program/completeness/search filters. Server scoping still limits accessible campuses.
- Queue summary cards explicitly describe their all-term/authorized-campus scope; list filters do not misleadingly claim to filter those summary totals.
- The previously fixture-dependent enrollment browser test now creates a unique, valid academic year/term, intake application, explicit pre-enlistment and fictional approved date window in the disposable backend. It no longer skips merely because ICI_ENROLLMENT_APPLICATION_ID is absent. External fixtures remain optional.
- Current workflow documentation was reconciled with the already implemented duplicate/linking features; older historical handoffs are not the current feature-status source.
- The preceding local session-generation fix and Supabase-connected queue display snapshots are retained. They remain local until published with the final changes. Supabase is still the shared persistent database; no offline/local production database was introduced.

## Final sign-off steps

1. Publish the reviewed application changes together and have teammates pull that revision. No new database migration is needed for this frontend completion pass.
2. Run the ICI2-13–19 manual checklist against the shared presentation environment using the existing fictional demo term and a Registrar account. Keep pass/fail evidence tied to the tested revision. Do not reseed/reset shared records to manufacture a pass.
3. Apply the attendance rule confirmed by the project owner on 10 November 2026: all mandatory credentials plus at least one qualifying Present record in the configured orientation/first-week ranges. It does not require both events or all five days; no code policy change was needed.
4. Configure actual staff-approved campus/term dates for operational use. Existing demo dates and the test fixture calendar are fictional. The unconfigured-calendar fallback is explicitly identified in the UI and does not certify institutional calendar compliance.
5. Record the professor/product owner's acceptance for each ticket; then update Jira. No Jira status was changed automatically.

The original Epic 2 exit criterion is: Registrar staff can intake students, identify duplicates, update requirement checklists, confirm after attendance verification, and allocate into sections without exceeding room limits. The automated journeys exercise this criterion. Production-scale performance and real institution policy approval require separate evidence.

## Deferred capacity/performance plan

Keep large-scale performance work separate from immediate functional acceptance. Future synthetic baseline:

| Campus | Enrolled students |
| --- | ---: |
| Iligan | 2,000 |
| Cagayan de Oro / Bugo | 1,500 |
| Kapatagan | 500 |
| Total | 4,000 |

The implementation plan identifies Cagayan de Oro as Bugo, matching the existing BUGO campus code; no campus was renamed or added. Use a separate test database, not the shared demo, and include realistic guardians, requirement history, sections, prior terms and duplicate candidates rather than only 4,000 empty student rows. Test 5/10/20 active staff, first loads, paged/search queries and conflicting writes; repeat at 8,000 students for growth. Separate database execution, database transport, API response and cached browser rendering. Sub-500 ms fresh reads and sub-100 ms cached navigation are investigation targets, not established service guarantees. No large synthetic data or cloud infrastructure was created in this completion pass.
