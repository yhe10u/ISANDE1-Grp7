package ph.edu.ici.notifications;

import java.util.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import ph.edu.ici.auth.StaffIdentity;

/**
 * In-app notification inbox and outbound email dispatch for ICI Local (ICI2-119 / B10).
 *
 * Covers the operational alert categories:
 * - missing_requirement: missing/invalid admission or voucher credentials
 * - approval: subject grade approvals, grade correction decisions, withdrawal clearances
 * - grade_deadline: grading period submission deadlines set by Registrar
 * - application_correction: a correction that an applicant sent
 */
@Service
public class NotificationService {
    private static final Logger LOG = LoggerFactory.getLogger(NotificationService.class);

    private final NamedParameterJdbcTemplate db;
    private final NotificationEmailSender emailSender;

    public NotificationService(NamedParameterJdbcTemplate db, NotificationEmailSender emailSender) {
        this.db = db;
        this.emailSender = emailSender;
    }

    private StaffIdentity identity() {
        return (StaffIdentity) SecurityContextHolder.getContext().getAuthentication().getPrincipal();
    }

    private void setActor(long userId) {
        db.queryForObject("SELECT set_config('app.actor_id',:actor,true)", Map.of("actor", Long.toString(userId)), String.class);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String, Object> inbox(boolean unreadOnly, int page, int size) {
        if (page < 0 || page > 1000000 || size < 1 || size > 100) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Use page >= 0 and size between 1 and 100.");
        }
        long userId = identity().userId();
        var params = new MapSqlParameterSource("userId", userId)
            .addValue("limit", size)
            .addValue("offset", (long) page * size);
        String where = " WHERE recipient_user_id = :userId" + (unreadOnly ? " AND read_at IS NULL" : "");
        long total = db.queryForObject("SELECT count(*) FROM notifications" + where, params, Long.class);
        long unreadCount = db.queryForObject(
            "SELECT count(*) FROM notifications WHERE recipient_user_id = :userId AND read_at IS NULL",
            Map.of("userId", userId),
            Long.class
        );
        var items = db.queryForList("""
            SELECT id, event_type AS "eventType", title, message, link,
                   reference_type AS "referenceType", reference_id AS "referenceId",
                   read_at AS "readAt", read_at IS NOT NULL AS read,
                   recipient_email AS "recipientEmail", email_status AS "emailStatus",
                   emailed_at AS "emailedAt", created_at AS "createdAt"
            FROM notifications
            """ + where + " ORDER BY created_at DESC, id DESC LIMIT :limit OFFSET :offset", params);
        return Map.of(
            "items", items,
            "total", total,
            "unreadCount", unreadCount,
            "page", page,
            "size", size
        );
    }

    @Transactional
    public Map<String, Object> markRead(long id) {
        long userId = identity().userId();
        setActor(userId);
        int updated = db.update(
            "UPDATE notifications SET read_at = coalesce(read_at, current_timestamp) WHERE id = :id AND recipient_user_id = :userId",
            Map.of("id", id, "userId", userId)
        );
        if (updated == 0) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Notification not found.");
        }
        long unreadCount = db.queryForObject(
            "SELECT count(*) FROM notifications WHERE recipient_user_id = :userId AND read_at IS NULL",
            Map.of("userId", userId),
            Long.class
        );
        return Map.of("id", id, "read", true, "unreadCount", unreadCount);
    }

    @Transactional
    public Map<String, Object> markAllRead() {
        long userId = identity().userId();
        setActor(userId);
        int updated = db.update(
            "UPDATE notifications SET read_at = current_timestamp WHERE recipient_user_id = :userId AND read_at IS NULL",
            Map.of("userId", userId)
        );
        return Map.of("updated", updated, "unreadCount", 0L);
    }

    /**
     * Persists a notification record and dispatches an email whenever a recipient address is available.
     * Failures are logged so notification issues never roll back core enrollment or grading workflows.
     */
    public void dispatch(
        Long recipientUserId,
        String recipientEmail,
        Long campusId,
        String eventType,
        String title,
        String message,
        String link,
        String referenceType,
        String referenceId
    ) {
        try {
            String resolvedEmail = recipientEmail;
            if ((resolvedEmail == null || resolvedEmail.isBlank()) && recipientUserId != null) {
                var rows = db.queryForList(
                    "SELECT email FROM users WHERE id = :id AND active",
                    Map.of("id", recipientUserId)
                );
                if (!rows.isEmpty() && rows.getFirst().get("email") != null) {
                    resolvedEmail = rows.getFirst().get("email").toString();
                }
            }
            var delivery = emailSender.send(resolvedEmail, "[ICI Local] " + title, message);
            var params = new MapSqlParameterSource()
                .addValue("recipientUserId", recipientUserId)
                .addValue("recipientEmail", resolvedEmail)
                .addValue("campusId", campusId)
                .addValue("eventType", eventType)
                .addValue("title", truncate(title, 200))
                .addValue("message", message)
                .addValue("link", truncate(link, 300))
                .addValue("referenceType", truncate(referenceType, 60))
                .addValue("referenceId", truncate(referenceId, 100))
                .addValue("emailStatus", delivery.status())
                .addValue("emailError", delivery.error())
                .addValue("emailed", "sent".equals(delivery.status()) || "logged".equals(delivery.status()));
            db.update("""
                INSERT INTO notifications(
                    recipient_user_id, recipient_email, campus_id, event_type,
                    title, message, link, reference_type, reference_id,
                    email_status, email_error, emailed_at
                ) VALUES (
                    :recipientUserId, :recipientEmail, :campusId, :eventType,
                    :title, :message, :link, :referenceType, :referenceId,
                    :emailStatus, :emailError, CASE WHEN :emailed THEN current_timestamp ELSE NULL END
                )
                """, params);
        } catch (Exception ex) {
            LOG.warn("Failed to record notification ({}): {}", eventType, ex.getMessage());
        }
    }

    private void notifyCampusRole(
        long campusId,
        String roleCode,
        String eventType,
        String title,
        String message,
        String link,
        String referenceType,
        String referenceId
    ) {
        var recipients = db.queryForList("""
            SELECT DISTINCT u.id, u.email
            FROM users u
            JOIN user_role_grants g ON g.user_id = u.id
            WHERE u.active AND g.campus_id = :campusId AND g.role_code = :roleCode
            ORDER BY u.id
            """, Map.of("campusId", campusId, "roleCode", roleCode));
        for (var user : recipients) {
            dispatch(
                ((Number) user.get("id")).longValue(),
                (String) user.get("email"),
                campusId,
                eventType,
                title,
                message,
                link,
                referenceType,
                referenceId
            );
        }
    }

    public void notifyMissingRequirement(long applicationId, String requirementCode, String status, String notes) {
        if (!Set.of("missing", "invalid").contains(status)) {
            return;
        }
        try {
            var rows = db.queryForList("""
                SELECT a.id, a.application_number, a.campus_id, a.first_name, a.last_name, a.email,
                       rt.name AS requirement_name
                FROM applications a
                JOIN requirement_types rt ON rt.code = :code
                WHERE a.id = :id
                """, Map.of("id", applicationId, "code", requirementCode));
            if (rows.isEmpty()) return;
            var app = rows.getFirst();
            long campusId = ((Number) app.get("campus_id")).longValue();
            String applicantName = app.get("first_name") + " " + app.get("last_name");
            String requirementName = String.valueOf(app.get("requirement_name"));
            String title = ("invalid".equals(status) ? "Invalid requirement: " : "Missing requirement: ") + requirementName;
            String noteSuffix = notes != null && !notes.isBlank() ? " Note: " + notes.trim() : "";
            String message = applicantName + " (" + app.get("application_number") + ") has " + requirementName
                + " marked " + status + "." + noteSuffix;
            String link = "/enrollment/requirements?applicationId=" + applicationId;

            // In-app + email alert for campus Registrars
            notifyCampusRole(campusId, "ROLE_REGISTRAR", "missing_requirement", title, message, link, "application_requirements", applicationId + ":" + requirementCode);

            // Direct email alert to the applicant when an email address is on file. The registrar's internal note is
            // deliberately left out: it may contain remarks about the document or the applicant that are not meant for them.
            String applicantEmail = (String) app.get("email");
            if (applicantEmail != null && !applicantEmail.isBlank()) {
                String applicantMessage = "Your application (" + app.get("application_number") + ") has " + requirementName
                    + " marked " + status + ". Please contact the registrar's office to submit or correct it.";
                dispatch(null, applicantEmail, campusId, "missing_requirement", title, applicantMessage, null, "application_requirements", applicationId + ":" + requirementCode);
            }
        } catch (Exception ex) {
            LOG.warn("Missing-requirement notification failed for application {}: {}", applicationId, ex.getMessage());
        }
    }

    /** Names the application only: the old and new details stay in the Corrections tab. */
    public void notifyApplicationCorrected(long applicationId, long correctionId) {
        try {
            var app = db.queryForMap(
                "SELECT application_number, campus_id, first_name, last_name FROM applications WHERE id = :id",
                Map.of("id", applicationId)
            );
            String message = "A correction was sent for " + app.get("first_name") + " " + app.get("last_name")
                + " (" + app.get("application_number") + "). Check the application again.";
            notifyCampusRole(((Number) app.get("campus_id")).longValue(), "ROLE_REGISTRAR", "application_correction", "Application corrected", message,
                "/enrollment/queue?applicationId=" + applicationId + "&tab=corrections", "application_corrections", Long.toString(correctionId));
        } catch (Exception ex) {
            LOG.warn("Correction notification failed for application {}: {}", applicationId, ex.getMessage());
        }
    }

    public void notifySubjectGradeApproved(long sectionId, long gradingPeriodId, long classId, String reason) {
        try {
            var rows = db.queryForList("""
                SELECT co.teacher_id, u.email, s.campus_id, s.name AS section_name,
                       sub.code AS subject_code, sub.name AS subject_name, gp.code AS period_code
                FROM class_offerings co
                JOIN users u ON u.id = co.teacher_id
                JOIN sections s ON s.id = co.section_id
                JOIN subjects sub ON sub.id = co.subject_id
                JOIN grading_periods gp ON gp.id = :periodId
                WHERE co.id = :classId AND co.section_id = :sectionId
                """, Map.of("classId", classId, "sectionId", sectionId, "periodId", gradingPeriodId));
            if (rows.isEmpty()) return;
            var row = rows.getFirst();
            long teacherId = ((Number) row.get("teacher_id")).longValue();
            long campusId = ((Number) row.get("campus_id")).longValue();
            String title = "Subject grades approved: " + row.get("subject_code") + " (" + row.get("period_code") + ")";
            String message = "Submitted grades for " + row.get("subject_name") + " in " + row.get("section_name")
                + " (" + row.get("period_code") + ") were approved." + (reason != null && !reason.isBlank() ? " Reason: " + reason.trim() : "");
            dispatch(teacherId, (String) row.get("email"), campusId, "approval", title, message, "/academic/grade-entry", "grading_subject_approvals", classId + ":" + gradingPeriodId);
        } catch (Exception ex) {
            LOG.warn("Subject-approval notification failed for class {}: {}", classId, ex.getMessage());
        }
    }

    /** The reason can name a student, so it stays in Grade Entry and out of the email. */
    public void notifyGradesReturned(long gradingPeriodId, long classId) {
        try {
            var row = db.queryForMap("""
                SELECT co.teacher_id, u.email, s.campus_id, s.name AS section_name, co.term_id, t.academic_year_id,
                       sub.code AS subject_code, sub.name AS subject_name, gp.code AS period_code
                FROM class_offerings co
                JOIN users u ON u.id = co.teacher_id
                JOIN sections s ON s.id = co.section_id
                JOIN subjects sub ON sub.id = co.subject_id
                JOIN academic_terms t ON t.id = co.term_id
                JOIN grading_periods gp ON gp.id = :periodId
                WHERE co.id = :classId
                """, Map.of("classId", classId, "periodId", gradingPeriodId));
            String title = "Grades returned: " + row.get("subject_code") + " (" + row.get("period_code") + ")";
            String message = "The Registrar returned the " + row.get("period_code") + " grades of " + row.get("subject_name") + " in "
                + row.get("section_name") + ". Open Grade Entry to read the reason, correct the grades and submit them again.";
            dispatch(((Number) row.get("teacher_id")).longValue(), (String) row.get("email"), ((Number) row.get("campus_id")).longValue(), "approval", title, message,
                "/academic/grade-entry?classId=" + classId + "&academicYearId=" + row.get("academic_year_id") + "&termId=" + row.get("term_id")
                    + "&gradingPeriodId=" + gradingPeriodId,
                "grade_returns", classId + ":" + gradingPeriodId);
        } catch (Exception ex) {
            LOG.warn("Returned-grades notification failed for class {}: {}", classId, ex.getMessage());
        }
    }

    public void notifyGradeCorrectionReviewed(long correctionId, long requestedByUserId, long campusId, String decision, String reason) {
        try {
            boolean approved = "approve".equals(decision) || "applied".equals(decision);
            String title = approved ? "Grade correction approved" : "Grade correction rejected";
            String message = "Grade correction request #" + correctionId + " was " + (approved ? "approved and applied" : "rejected")
                + "." + (reason != null && !reason.isBlank() ? " Remarks: " + reason.trim() : "");
            dispatch(requestedByUserId, null, campusId, "approval", title, message, "/academic/progress-reports", "grade_corrections", Long.toString(correctionId));
        } catch (Exception ex) {
            LOG.warn("Grade-correction notification failed for correction {}: {}", correctionId, ex.getMessage());
        }
    }

    public void notifyGradeDeadlineSet(long sectionId, long gradingPeriodId, Object deadline, String reason) {
        try {
            var rows = db.queryForList("""
                SELECT DISTINCT co.teacher_id, u.email, s.campus_id, s.name AS section_name, gp.code AS period_code
                FROM class_offerings co
                JOIN users u ON u.id = co.teacher_id AND u.active
                JOIN sections s ON s.id = co.section_id
                JOIN grading_periods gp ON gp.id = :periodId
                WHERE co.section_id = :sectionId
                ORDER BY co.teacher_id
                """, Map.of("sectionId", sectionId, "periodId", gradingPeriodId));
            for (var row : rows) {
                long teacherId = ((Number) row.get("teacher_id")).longValue();
                long campusId = ((Number) row.get("campus_id")).longValue();
                String title = "Grade submission deadline: " + row.get("section_name") + " (" + row.get("period_code") + ")";
                String message = "Grade submission deadline for " + row.get("section_name") + " (" + row.get("period_code")
                    + ") is set to " + deadline + "." + (reason != null && !reason.isBlank() ? " Note: " + reason.trim() : "");
                dispatch(teacherId, (String) row.get("email"), campusId, "grade_deadline", title, message, "/academic/grade-entry", "section_grading_windows", sectionId + ":" + gradingPeriodId);
            }
        } catch (Exception ex) {
            LOG.warn("Grade-deadline notification failed for section {}: {}", sectionId, ex.getMessage());
        }
    }

    public void notifyWithdrawalDecision(long withdrawalId, long campusId, String office, String decision, String newState) {
        try {
            String title = "Withdrawal #" + withdrawalId + " " + ("rejected".equals(decision) ? "rejected" : "cleared by " + office);
            String message = "Withdrawal request #" + withdrawalId + " was " + decision + " by " + office + " (current status: " + newState + ").";
            if ("cleared".equals(decision) && "adviser".equals(office)) {
                notifyCampusRole(campusId, "ROLE_PRINCIPAL", "approval", title, message, "/academic/withdrawal-approvals", "withdrawals", Long.toString(withdrawalId));
            } else if ("cleared".equals(decision) && "principal".equals(office)) {
                notifyCampusRole(campusId, "ROLE_CASHIER_REF", "approval", title, message, "/cashiering/clearances", "withdrawals", Long.toString(withdrawalId));
            } else {
                notifyCampusRole(campusId, "ROLE_REGISTRAR", "approval", title, message, "/academic/withdrawal-approvals", "withdrawals", Long.toString(withdrawalId));
            }
        } catch (Exception ex) {
            LOG.warn("Withdrawal notification failed for withdrawal {}: {}", withdrawalId, ex.getMessage());
        }
    }

    private String truncate(String value, int max) {
        if (value == null) return null;
        return value.length() <= max ? value : value.substring(0, max);
    }
}
