# Live browser acceptance: 18 November 2026

Tested the running React application at http://127.0.0.1:5173 using the existing Registrar session and persistent backend. Local HEAD was `7109d2a`, with the pre-existing uncommitted frontend changes. This is evidence for that working copy, not certification of GitHub's newer academic features. No source fixes, Git merges, deployments or Jira transitions were performed.

## Scope and retained records

All new business mutations used labelled fictional QA data. The original SPRINT DEMO 65633D scenarios were not changed by this run.

- Academic year: `QA 20261118`, 2026-06-01 through 2027-05-31.
- Term: `QA Acceptance 20261118`, code QA, 2026-06-01 through 2026-12-31.
- Subject: `QA-20261118`, renamed to `QA Acceptance Subject Updated`, 1 unit.
- Grading period: QA1, sequence 1, 2026-06-01 through 2026-08-31.
- Applicant 10: Qaalpha Acceptance, application APP-dcb2c1b1-6cfe-4c51-9287-31f33e01b283, linked student 9, confirmed and finally assigned to QA 20261118 A.
- Applicant 11: Qabeta Capacitytest, application APP-709969d8-27eb-411b-85ad-f32b3029b2a4, linked student 10, confirmed and assigned to QA 20261118 B.
- Applicant 12: intentional exact-LRN duplicate of applicant 10, APP-16fe0f6c-2a71-4bb2-a035-46acc7672a4d, rejected through duplicate case 4 with a recorded QA reason.
- Section A: capacity 1, final occupancy 1/1, QA Room A.
- Section B: capacity 2, final occupancy 1/2, room updated to QA Room B Updated.
- Attendance calendar for this QA term only: November 16–20. Its saved reason explicitly identifies fictional QA dates, not institution-approved operational dates.

These records remain available for review. They were not deleted or reset.

## Executed checks

| Check | Result and observed evidence |
| --- | --- |
| Academic year and term creation | PASS. Both saved and remained available after full reload and in intake/section selectors. |
| Subject create/update/reload | PASS. Subject created, renamed, and the updated name persisted after full browser reload. |
| Grading-period create/reload | PASS. QA1 and its exact dates persisted after full reload. |
| Intake persistence | PASS. Applicant 10's identity, category, QVR classification, STEM preference, fictional prior school and primary QA Guardian loaded from the saved detail page. |
| Explicit review and master linking | PASS. Review changed applicant 10 from Submitted to Pre-enlisted and linked student 9. Standing and identity survived full reload. Applicant 11 separately linked student 10. |
| Credential state and note update | PASS. PSA changed Pending to Missing with a QA note; Incomplete summary, the note and Missing state persisted after full reload. |
| Attributed verification history | PASS. The Missing event recorded Demo Registrar and a timestamp; subsequent submitted credentials retained earlier history. |
| Completeness and reload | PASS. All four mandatory credentials were saved as Submitted. Full reload showed Complete, 4/4 and saved notes/verifier timestamps. |
| No-attendance blocker | PASS. Confirmation disabled with complete documents and no qualifying attendance. |
| Configured attendance dates | PASS. QA-only November 16–20 calendar saved and persisted across later reloads. |
| Out-of-range attendance | PASS. Present on November 15 was rejected with an outside-approved-window message. |
| Absent blocker | PASS. November 18 Absent saved with staff attribution and confirmation remained disabled. |
| Present update/reload | PASS. The same date updated to Present, confirmation became enabled and eligibility survived full reload. |
| Confirmation/reload | PASS. Explicit confirmation dialog saved applicant 10 as enrolled. Full reload displayed confirmation timestamp and allocation link. Applicant 11 was separately confirmed for the capacity check. |
| Section create and persisted capacity | PASS. QA sections created with capacities 1 and 2. Subsequent full reloads and allocation pages retained them. |
| Assignment/reload | PASS. Applicant 10 assigned to A; full reload retained current assignment and 1/1 occupancy. |
| Reassignment/reload | PASS. Applicant 10 moved A to B; full reload retained B, with A 0/1 and B 1/2. |
| Removal/reload | PASS. Removed applicant 10 from B. Full reload showed Awaiting section allocation; subsequent counts showed both empty. Applicant 10 was then restored to A. |
| Full-section UI gate | PASS. For separately confirmed applicant 11, A displayed Full, 1/1 and disabled Assign. B remained selectable. This proves the UI gate, not a direct adversarial API or simultaneous-write test. |
| Second valid assignment | PASS. Applicant 11 assigned to B. Later full section-page reload showed A 1/1 and B 1/2. |
| Section edit/reload | PASS. B room changed to QA Room B Updated; full section-page reload retained the edit and occupancy. |
| Exact-LRN duplicate detection | PASS. Applicant 12 produced case 4 with LRN_EXACT evidence against the existing QA master. The flagged application's detail did not offer normal pre-enlistment. |
| Duplicate rejection/reload | PASS. Explicit rejection with QA reason saved. Full reload retained rejected standing and the attributed decision history; the matched master remained active. Subsequent section reload retained the original student's occupied seat. |
| Session restoration | PASS. Authenticated session restored after browser reloads. One session expiry interrupted the run; user signed back in and the saved applicant was inspected before further mutation. |

## Limits

No failing business behavior was observed in the executed checks. This is not an exhaustive system acceptance or a Jira Done decision.

Not executed in this run: cross-campus/other-role authorization, simultaneous last-seat writes, stale two-tab saves, fuzzy-match distinct-person resolution, same-person returnee linking, account/password management, protected deletion, mobile layout, or newly merged teacher assignments/advisory/grade-entry code absent from local HEAD. Earlier automated test evidence is separate from this live browser run.

The current local Academic History screen was observed as a development placeholder during the preceding inspection. Real institutional attendance dates and grading policy were not certified.

## Screenshots

- [Reassignment after full reload](reassignment-reloaded.jpg)
- [Full section disabled for second confirmed student](full-section-blocker.jpg)
- [Duplicate rejection and history after full reload](duplicate-rejected-reloaded.jpg)
- [Section room edit and occupancy after full reload](sections-reloaded.jpg)
- [Grading-period configuration after full reload](grading-period-reloaded.jpg)
