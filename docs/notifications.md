# Notifications System: User Stories, Requirements, and Delivery Design (ICI2-119 / Revision B10)

## 1. User Stories

### US-NOTIF-01 — Missing or Invalid Requirements Alert
> **As a** Registrar Staff member (and prospective Applicant with an email on file),  
> **I want** an automatic in-app alert and email notification whenever an admission or voucher requirement is marked `missing` or `invalid`,  
> **So that** follow-up happens promptly before enrollment confirmation or voucher claiming is delayed.

### US-NOTIF-02 — Approval & Clearance Decisions
> **As a** Subject Teacher, Principal, Cashiering Reference officer, or Registrar,  
> **I want** an automatic in-app alert and email notification when subject grades are approved, a grade correction request is approved/rejected, or a withdrawal clearance step advances,  
> **So that** I know immediately when my action is complete or when the next approval step is ready for my office.

### US-NOTIF-03 — Grade Submission Deadlines
> **As a** Subject Teacher,  
> **I want** an automatic in-app alert and email notification whenever the Registrar sets or updates a grading period submission deadline for one of my sections,  
> **So that** I can encode and submit all grades before the grading window locks.

---

## 2. Functional & Non-Functional Requirements

| ID | Requirement |
| --- | --- |
| **FR-NOTIF-01** | Every missing/invalid requirement update, approval decision (subject grade approval, returned grades, grade correction review, withdrawal clearance transition), and grade deadline update persists a notification row in `notifications` and dispatches an email. |
| **FR-NOTIF-02** | Authenticated staff access their personal notification inbox via the top-bar **Notification Bell** (`GET /api/notifications`), filter between `All` and `Unread`, open linked records directly, and mark single (`POST /api/notifications/{id}/read`) or all (`POST /api/notifications/read-all`) alerts as read. |
| **FR-NOTIF-03** | Users can only read or update notifications addressed to their own `recipient_user_id`. |
| **NFR-NOTIF-01 (Fault Isolation)** | Email or notification delivery failures are recorded (`email_status = 'failed'`, `email_error`) and logged, and **never** roll back the underlying enrollment, grading, or withdrawal transaction. |
| **NFR-NOTIF-02 (RA 10173 Data Minimization)** | Outbound emails contain only operational status summaries (requirement name, section/period, request ID, remarks) and never include raw grade values, passwords, or uploaded document attachments. |

---

## 3. Event Trigger Matrix

| Event Type (`event_type`) | Trigger Point | Recipients | Deep Link |
| --- | --- | --- | --- |
| `missing_requirement` | `RequirementService.update()` sets status to `missing` or `invalid` | Active campus `ROLE_REGISTRAR` users (in-app + email) + applicant email if recorded (email) | `/enrollment/requirements?applicationId={id}` |
| `approval` | `GradingWindowService.approve()` approves a class offering | Assigned subject teacher (`class_offerings.teacher_id`, in-app + email) | `/academic/grade-entry` |
| `approval` | `GradingWindowService.returnToTeacher()` returns a class's submitted grades. Shown as "Grades returned". The message leaves out the reason, because it can name a student | Assigned subject teacher (in-app + email) | `/academic/grade-entry?classId={id}&academicYearId={id}&termId={id}&gradingPeriodId={id}` |
| `approval` | `GradeResolutionService.reviewCorrection()` approves or rejects a correction | Requesting teacher (`grade_corrections.requested_by`, in-app + email) | `/academic/progress-reports` |
| `approval` | `WithdrawalService.decide()` advances or rejects a withdrawal clearance | Next clearance office (`ROLE_PRINCIPAL` → `ROLE_CASHIER_REF`) or `ROLE_REGISTRAR` on completion/rejection (in-app + email) | `/academic/withdrawal-approvals` or `/cashiering/clearances` |
| `grade_deadline` | `GradingWindowService.deadline()` sets/updates a grading window deadline | All active subject teachers assigned to the section (in-app + email) | `/academic/grade-entry` |
| `application_correction` | `ApplicationCorrectionService.submit()` saves a correction sent by an applicant | Active campus `ROLE_REGISTRAR` users (in-app + email). Names the applicant and the application number only | `/enrollment/queue?applicationId={id}&tab=corrections` |

---

## 4. On-Premise Email Configuration

Email delivery uses `NotificationEmailSender` (pure-JDK RFC-5321 SMTP client — zero external third-party SaaS lock-in):

| Property | Environment Variable | Default | Notes |
| --- | --- | --- | --- |
| `ici.notifications.email.mode` | `NOTIFICATIONS_EMAIL_MODE` | `log` | `log` (dev/tests: records `email_status=logged`), `smtp` (production campus SMTP relay: records `sent`/`failed`), or `disabled` (`skipped`) |
| `ici.notifications.email.smtp-host` | `SMTP_HOST` | `127.0.0.1` | On-premise SMTP relay host |
| `ici.notifications.email.smtp-port` | `SMTP_PORT` | `25` | `25`, `587` (STARTTLS), or campus relay port |
| `ici.notifications.email.smtp-username` | `SMTP_USERNAME` | *(empty)* | Optional SMTP `AUTH LOGIN` username |
| `ici.notifications.email.smtp-password` | `SMTP_PASSWORD` | *(empty)* | Optional SMTP `AUTH LOGIN` password |
| `ici.notifications.email.from` | `SMTP_FROM` | `noreply@ici.edu.ph` | Envelope & header `From` address |
| `ici.notifications.email.starttls` | `SMTP_STARTTLS` | `false` | Set `true` for TLS-enabled SMTP submission (`587`) |
| `ici.notifications.email.timeout-ms` | `SMTP_TIMEOUT_MS` | `5000` | Socket connect/read timeout |
