# ICI2-12: Student master record API

## Scope delivered

Persistent student identities with LRN, names, date of birth, sex, contact information and structured address; previous-school name/ID/address; household income bracket; normalized parent/guardian records; campus, program/strand, track and QVR/ESC/ALS/REGULAR voucher classification. Includes paginated search, optimistic updates, soft archiving, metadata and transactional audit history.

Students represent permanent identities. The program, campus and voucher on the master profile are current profile/intake preferences; term-specific enrollment and historical assignments remain in applications/enrollments. Creating a student does not confirm enrollment, create an application, reserve a section or issue academic records.

## Endpoints

| Method | Path | Result |
| --- | --- | --- |
| POST | /api/students | Create profile and guardians atomically; 201 with Location header |
| GET | /api/students/{id} | Profile with address object and guardians; 200 |
| GET | /api/students | Paginated directory; 200 |
| PUT | /api/students/{id} | Full profile replacement using current version; 200. Refuses a change of name, suffix, birth date, sex or LRN with 400 |
| PUT | /api/students/{id}/details | Correct personal details, with a reason for identity changes; 200. See Corrections |
| GET | /api/students/{id}/changes | Latest 50 changes with staff, date and reason, plus issued documents that still show old details and applications that show other details; 200 |
| POST | /api/students/{id}/archive | Archive with `{version, reason}`; identity and history are kept |
| POST | /api/students/{id}/restore | Make an archived student active again with `{version, reason}` |
| GET | /api/students/reference-data | Authorized campuses, program catalog and voucher catalog |

All requests require the Bearer token from /api/auth/login. Missing/invalid authentication returns 401. Baseline access requires ROLE_ADMIN or ROLE_REGISTRAR **at the requested student's campus**. Grants are read from the verified current identity, not a caller-provided actor header. Out-of-scope record IDs return 404; an explicit unauthorized campus filter or create returns 403. This local guard is the handoff point for ICI2-7; shared authentication/security configuration was not changed.

## Create request example

```json
{
  "campusId": 1,
  "programId": 1,
  "voucherCode": "QVR",
  "track": "ACADEMIC",
  "lrn": "123456789012",
  "firstName": "Ana",
  "middleName": "Reyes",
  "lastName": "Santos",
  "birthDate": "2009-01-01",
  "phone": "09171234567",
  "email": "ana@example.invalid",
  "address": {"street":"Purok 1","barangay":"Tibanga","city":"Iligan","province":"Lanao del Norte","postalCode":"9200"},
  "previousSchoolName": "Example Junior High School",
  "previousSchoolId": "EXAMPLE-001",
  "previousSchoolAddress": "Iligan City",
  "householdIncomeBracket": "Institution-defined bracket",
  "guardians": [{"fullName":"Maria Santos","relationship":"mother","phone":"09171234568","primaryContact":true}],
  "active": true
}
```

Use IDs from reference-data rather than assuming seed IDs. A nullable LRN must be omitted or null, never an empty string; when present it must have exactly 12 digits. It is unique across permanent student identities. Exact LRN conflicts return a generic 409 without exposing another campus's record. Fuzzy matching, duplicate queues and merging belong to ICI2-13.

Names, birthDate, campusId, programId, voucherCode, track, address, guardians and active are required. Names cannot be blank; birthDate must be in the past; email must be valid when supplied. Optional blank text is normalized to null. Track must match the catalog: academic SHS codes use ACADEMIC, TVL_ codes use TVL, and TVET programs use TVET. Catalog modeling can be extended with the program-configuration task.

Guardian relationship records represent mother, father or other guardian contacts; up to 10 contacts and at most one primary contact are permitted. An empty guardian list is accepted for incomplete intake. Household income is a descriptive school-defined bracket, not an invented set of monetary thresholds. Optional previous-school and family data can be completed later.

Student numbers are generated immutable STU-UUID values. Updates cannot change identity IDs/numbers or move a student to another campus; campus transfer is a separate controlled workflow. PUT requires the current version and all required fields. It cannot change the first, middle or last name, suffix, birth date, sex or LRN, because those need a reason: use the details correction below. Guardians are replaced as a complete set in the same transaction, only when the list differs: their row IDs are internal and may change on replacement. Omitted optional fields clear those values. A stale update/archive returns 409 without modifying profile, guardians or audit records. Unrecognized IDs return 404. Referenced catalog/validation failures return 400.

## Corrections

Registrars correct a student in **Academic History, Details** (`/academic/registrar-records?studentId={id}&tab=details`). The tab uses `PUT /api/students/{id}/details`:

```json
{
  "version": 3,
  "firstName": "Ana", "middleName": "Reyes", "lastName": "Santos", "suffix": null,
  "birthDate": "2009-01-01", "sex": "Female", "lrn": "123456789012",
  "phone": "09171234567", "email": "ana@example.invalid",
  "address": {"street":"Purok 1","barangay":"Tibanga","city":"Iligan","province":"Lanao del Norte","postalCode":null},
  "previousSchoolName": "Example Junior High School", "previousSchoolId": null, "previousSchoolAddress": null,
  "guardians": [{"fullName":"Maria Santos","relationship":"mother","phone":"09171234568","address":null,"primaryContact":true}],
  "correctApplications": false,
  "reason": "Checked the PSA birth certificate"
}
```

The response is `{student, similarStudents: [{id, studentNumber, name}], similarElsewhere}`. Campus, program, voucher, track, income and active state are not part of the request, so a correction cannot change them. Old records without a program or voucher can be corrected.

- **Who:** `enrollment.manage` at the student's home campus. Other campuses get 404. Academic history returns `student.detailsAccess` (`edit`, `home_campus` or `none`) so the screen can say whom to ask.
- **Reason:** required when the name, suffix, birth date, sex or LRN changes, including when a blank is filled in, and when `correctApplications` corrects an application. It is stored in `students.correction_reason`, so the audit row carries it with the old and new values. No proof is uploaded and no second person approves.
- **Suffix:** Jr., Sr. or II to VIII, and not when the first or last name already ends with it. Intake uses the same rule and leaves out anything else.
- **Address:** when it changes, give street, barangay, city and province, or leave it completely blank.
- **LRN:** 409 when another student has it. The other record is named only if it is in the caller's campuses.
- **No change:** the version stays the same and nothing is written to the audit log.
- **Look-alikes:** when the name or birth date changes, students with the same birth date and a similar name are returned as a warning. The save is not blocked, because twins are real. Matches at other campuses are only counted.
- **Applications:** a corrected name, birth date or LRN is copied to the student's own applications, except rejected ones. Phone and email are copied only where the application still holds the old value, so a newer contact is kept. The submitted `profile` is never rewritten. For a linked application, screens read the suffix, sex, address and guardians from the student record. The applicant page also lists what the application gave differently, so a registrar can decide whether to update the record.
- **Applications with other details:** an application can hold another name, birth date or LRN although the student record is right or blank, for example after linking. `changes` lists these in `applicationsWithOtherDetails` as `[{id, applicationNumber, fields: [{field, value}]}]`. The newest application that is not rejected or withdrawn is also compared by phone and email, when both have one, because staff contact the family with it and the next enrollment copies it. Older applications keep the contact of their time. Send `correctApplications: true` with a reason to copy all five values from the student record, blanks included, and to give the newest application the phone and email on record. Without it they are left alone, because the application may hold the right value. The history marks such a save with `applicationsCorrected`.
- **Issued documents:** never changed. `changes` lists those whose printed name, suffix, birth date, sex or LRN differs from the record now, at the caller's `documents.manage` campuses. Accepted credentials are kept as they are.
- **Conflicts:** a stale version or a busy record returns 409 and nothing is saved. Locks are taken in this order: advisory lock 142014, the student's applications by ID, then the student.

Accepting an application copies its suffix, address, previous school ID and previous school address to a new student. For an application linked to an existing student it fills only a blank address, and blank previous school details when the school name is the same. It never fills the suffix or LRN of an existing student.

## Archive and restore

Registrars archive a student who graduated or left, and restore the record if the student comes back: Academic History, Details, Archive student. Only the student's own campus can do it. Nothing is deleted. Grades and documents stay available, but an archived student cannot be enrolled or placed in a section.

The reason is required (at most 2,000 characters) and is shown with the change under Changes. Archiving is refused (409) while the student is enrolled or holds a place in a term that has not ended. An open application without a place does not stop it, but that application cannot be confirmed until the student is restored. A stale version, or a record that is already in that state, also gives 409. PUT must send the current `active` value and cannot change it (400).

## Directory and response contract

GET /api/students?search=Santos&campusId=1&programId=1&voucherCode=QVR&active=true&page=0&size=25

Search matches full name, LRN or generated student number, with SQL wildcard characters treated literally. Filters are optional; omitted active includes archived identities. Pagination is zero-based, size 1 to 100 (default 25), with stable last-name/first-name/ID sorting. Response: items, total, page, size. The directory deliberately omits guardian, birth-date and address data; request authorized detail when needed.

Responses use database field names (first_name, campus_id, previous_school_name, household_income_bracket, is_primary), consistent with existing setup APIs. POST/PUT inputs use camelCase. Detail includes the current version and created_at/created_by/updated_at/updated_by; all writes and guardian replacements are attributed to the authenticated staff member in append-only audits.

## Migration and integration handoff

V5 adds master-profile fields, version/active state, name validation and directory indexes without rewriting V1-V4. Existing student identities remain intact. Historical rows with no verified campus are deliberately hidden from this API until their campus is assigned through a controlled migration; the system does not guess ownership. No archive/demo/frontend files are changed.

- ICI2-7: integrate module permission rules using the existing per-campus ADMIN/REGISTRAR guard; do not broaden reads to every role just because it is authenticated.
- ICI2-13: duplicate detection and resolution must operate on applicant records before issuing/merging a permanent identity. Do not weaken the permanent-student LRN uniqueness constraint.
- ICI2-14: connect intake/directory UI to this contract; use reference-data and versions, and map camelCase requests to snake_case responses.

The backend suite runs against PostgreSQL 17.6: 5 student tests plus 12 foundation/authentication regressions passed. No full enrollment intake UI or enrollment confirmation is claimed by this task.
