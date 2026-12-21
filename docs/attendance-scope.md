# Attendance Scope (ICI2-118 / Post-Defense Revision B8)

## Purpose of In-System Attendance
In-system attendance in ICI Local 2.0 is scoped strictly to **first-week enrollment confirmation** (covering approved orientation and first-week class dates). Its operational purpose is to verify that enrolled students physically attend classes at the start of the term, preventing **ghost students** and **invalid DepEd/PEAC voucher claims**.

**Term-long daily attendance tracking is outside the current release scope** and is documented as a future enhancement.

## Reconciled UI Terminology
To avoid contradicting the first-week enrollment confirmation scope, all user-facing labels follow consistent wording:

| Screen / Element | Route / Location | Reconciled Label |
| --- | --- | --- |
| Registrar & Subject Teacher navigation item | `/academic/daily-attendance` | **First-Week Class Attendance** (formerly *Daily Attendance*) |
| Class attendance page title | `/academic/daily-attendance` | **First-Week Class Attendance** |
| Calendar tab & System Settings calendar panel | `/academic/daily-attendance`, `/administration/system-settings` | **Approved attendance calendar** / **Approved Attendance Calendar** |
| At-risk absence signal badge & filter | `/academic/student-monitoring`, `/reporting/reports`, `/reporting/student-profiles` | **First-week absence flag** (formerly *Consecutive absences*) |
| Evidence card & Guidance risk threshold setting | `/academic/student-monitoring`, `/reporting/reports`, `/administration/system-settings` | **First-week unexcused absences** |

## Excused or Sick First-Week Absences (Revision B9)
Students who are sick or have an excused absence during the first week are handled manually through the **Guidance Office** and Registrar coordination. A self-service excused-absence submission workflow is listed under future enhancements.
