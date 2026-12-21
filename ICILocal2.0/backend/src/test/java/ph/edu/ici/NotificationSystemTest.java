package ph.edu.ici;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import static org.assertj.core.api.Assertions.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class NotificationSystemTest {
    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", () -> PostgresSupport.DATABASE.getJdbcUrl("postgres", "postgres"));
        r.add("spring.datasource.username", () -> "postgres");
        r.add("spring.datasource.password", () -> "");
        r.add("ici.auth.secret", () -> PostgresSupport.SECRET);
        r.add("ici.bootstrap.enabled", () -> false);
        r.add("ici.notifications.email.mode", () -> "log");
    }

    @Autowired TestRestTemplate rest;
    @Autowired JdbcTemplate db;
    @Autowired PasswordEncoder encoder;

    long campus, term, period, program, section, classOffering, application, enrollment, registrarId, teacherId;
    String registrarToken, teacherToken;

    @BeforeEach
    void fixture() {
        campus = db.queryForObject("SELECT id FROM campuses WHERE code='ILIGAN'", Long.class);
        program = db.queryForObject("SELECT id FROM programs WHERE code='STEM'", Long.class);
        long year = db.queryForObject(
            "INSERT INTO academic_years(label,starts_on,ends_on) VALUES (?,'2026-06-01','2027-04-30') RETURNING id",
            Long.class,
            "NY-" + UUID.randomUUID().toString().substring(0, 12)
        );
        term = db.queryForObject(
            "INSERT INTO academic_terms(academic_year_id,code,name,starts_on,ends_on) VALUES (?,'S1','First semester','2026-06-01','2026-10-31') RETURNING id",
            Long.class,
            year
        );
        period = db.queryForObject(
            "INSERT INTO grading_periods(term_id,code,sequence,starts_on,ends_on) VALUES (?,'Q1',1,'2026-06-01','2026-08-15') RETURNING id",
            Long.class,
            term
        );

        String regUser = "nreg-" + UUID.randomUUID().toString().substring(0, 8);
        registrarId = db.queryForObject(
            "INSERT INTO users(username,email,full_name,password_hash) VALUES (?,?,?,?) RETURNING id",
            Long.class,
            regUser,
            regUser + "@ici.edu.ph",
            "Notification Registrar",
            encoder.encode("Test-password-123!")
        );
        db.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) VALUES (?,'ROLE_REGISTRAR',?)", registrarId, campus);
        registrarToken = login(regUser);

        String teachUser = "nteach-" + UUID.randomUUID().toString().substring(0, 8);
        teacherId = db.queryForObject(
            "INSERT INTO users(username,email,full_name,password_hash) VALUES (?,?,?,?) RETURNING id",
            Long.class,
            teachUser,
            teachUser + "@ici.edu.ph",
            "Notification Teacher",
            encoder.encode("Test-password-123!")
        );
        db.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) VALUES (?,'ROLE_TEACHER',?)", teacherId, campus);
        teacherToken = login(teachUser);

        long student = db.queryForObject(
            "INSERT INTO students(student_number,first_name,last_name,birth_date,campus_id,program_id) VALUES (?,'Nora','Lim','2009-04-01',?,?) RETURNING id",
            Long.class,
            "ST-" + UUID.randomUUID(),
            campus,
            program
        );
        application = db.queryForObject(
            "INSERT INTO applications(application_number,campus_id,term_id,program_id,student_id,category,first_name,last_name,birth_date,email,status) VALUES (?,?,?,?,?,'new','Nora','Lim','2009-04-01','applicant.nora@example.invalid','pre_enlisted') RETURNING id",
            Long.class,
            "APP-" + UUID.randomUUID(),
            campus,
            term,
            program,
            student
        );
        section = db.queryForObject(
            "INSERT INTO sections(campus_id,term_id,program_id,name,grade_level,capacity) VALUES (?,?,?,'STEM 11-Notif','11',40) RETURNING id",
            Long.class,
            campus,
            term,
            program
        );
        long subject = db.queryForObject(
            "INSERT INTO subjects(code,name,units,active) VALUES (?,'General Physics',3,true) RETURNING id",
            Long.class,
            "PHY-" + UUID.randomUUID().toString().substring(0, 6)
        );
        classOffering = db.queryForObject(
            "INSERT INTO class_offerings(section_id,term_id,subject_id,teacher_id) VALUES (?,?,?,?) RETURNING id",
            Long.class,
            section,
            term,
            subject,
            teacherId
        );
        enrollment = db.queryForObject(
            "INSERT INTO enrollments(student_id,application_id,campus_id,term_id,program_id,section_id,status) VALUES (?,?,?,?,?,?,'provisional') RETURNING id",
            Long.class,
            student,
            application,
            campus,
            term,
            program,
            section
        );
        db.update(
            "INSERT INTO class_memberships(class_id,enrollment_id,section_id,term_id) VALUES (?,?,?,?)",
            classOffering,
            enrollment,
            section,
            term
        );
    }

    private String login(String username) {
        return (String) rest.postForObject(
            "/api/auth/login",
            Map.of("username", username, "password", "Test-password-123!"),
            Map.class
        ).get("accessToken");
    }

    private ResponseEntity<Map> call(HttpMethod method, String path, Object body, String bearer) {
        HttpHeaders headers = new HttpHeaders();
        if (bearer != null) headers.setBearerAuth(bearer);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return rest.exchange(path, method, new HttpEntity<>(body, headers), Map.class);
    }

    @Test
    void missingRequirementProducesInAppNotificationAndApplicantEmail() {
        var update = call(
            HttpMethod.PUT,
            "/api/applications/" + application + "/requirements/PSA",
            Map.of("status", "missing", "version", 0, "notes", "Bring original PSA copy"),
            registrarToken
        );
        assertThat(update.getStatusCode()).isEqualTo(HttpStatus.OK);

        var inbox = call(HttpMethod.GET, "/api/notifications?unreadOnly=true", null, registrarToken);
        assertThat(inbox.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(((Number) inbox.getBody().get("unreadCount")).intValue()).isGreaterThanOrEqualTo(1);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> items = (List<Map<String, Object>>) inbox.getBody().get("items");
        assertThat(items).anyMatch(item ->
            "missing_requirement".equals(item.get("eventType"))
                && String.valueOf(item.get("title")).contains("PSA Birth Certificate")
                && "logged".equals(item.get("emailStatus"))
                && item.get("emailedAt") != null
        );

        Integer applicantEmails = db.queryForObject(
            "SELECT count(*) FROM notifications WHERE recipient_user_id IS NULL AND recipient_email='applicant.nora@example.invalid' AND event_type='missing_requirement' AND email_status='logged'",
            Integer.class
        );
        assertThat(applicantEmails).isEqualTo(1);

        // The registrar sees the internal note; the applicant's email must not (ICI2-119 review).
        assertThat(items).anyMatch(item -> String.valueOf(item.get("message")).contains("Bring original PSA copy"));
        String applicantMessage = db.queryForObject(
            "SELECT message FROM notifications WHERE recipient_user_id IS NULL AND recipient_email='applicant.nora@example.invalid' AND event_type='missing_requirement' ORDER BY id DESC LIMIT 1",
            String.class
        );
        assertThat(applicantMessage).doesNotContain("Bring original PSA copy").contains("marked missing").contains("registrar's office");

        // Recipient isolation: teacher cannot mark registrar's notification read
        long notifId = ((Number) items.getFirst().get("id")).longValue();
        assertThat(call(HttpMethod.POST, "/api/notifications/" + notifId + "/read", null, teacherToken).getStatusCode())
            .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(call(HttpMethod.POST, "/api/notifications/" + notifId + "/read", null, registrarToken).getStatusCode())
            .isEqualTo(HttpStatus.OK);
    }

    @Test
    void gradeDeadlineAndApprovalEventsNotifyAssignedTeacherInAppAndByEmail() {
        String futureDeadline = Instant.now().plus(3, ChronoUnit.DAYS).truncatedTo(ChronoUnit.SECONDS).toString();
        var deadlineResp = call(
            HttpMethod.PUT,
            "/api/academic/sections/" + section + "/grading-periods/" + period + "/deadline",
            Map.of("deadline", futureDeadline, "reason", "Q1 submission schedule", "version", 0),
            registrarToken
        );
        assertThat(deadlineResp.getStatusCode()).isEqualTo(HttpStatus.OK);

        // Submit grade for the sole student in the class, then approve the subject roster
        db.update(
            "INSERT INTO grades(class_id,enrollment_id,term_id,grading_period_id,value,state) VALUES (?,?,?,?,91.00,'submitted')",
            classOffering,
            enrollment,
            term,
            period
        );
        var approveResp = call(
            HttpMethod.POST,
            "/api/academic/sections/" + section + "/grading-periods/" + period + "/classes/" + classOffering + "/approve",
            Map.of("reason", "All grades verified", "version", 1),
            registrarToken
        );
        assertThat(approveResp.getStatusCode()).isEqualTo(HttpStatus.OK);

        var teacherInbox = call(HttpMethod.GET, "/api/notifications?unreadOnly=true", null, teacherToken);
        assertThat(teacherInbox.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(((Number) teacherInbox.getBody().get("unreadCount")).intValue()).isEqualTo(2);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> items = (List<Map<String, Object>>) teacherInbox.getBody().get("items");
        assertThat(items).anyMatch(item -> "grade_deadline".equals(item.get("eventType")) && "logged".equals(item.get("emailStatus")));
        assertThat(items).anyMatch(item -> "approval".equals(item.get("eventType")) && "logged".equals(item.get("emailStatus")));

        var readAll = call(HttpMethod.POST, "/api/notifications/read-all", null, teacherToken);
        assertThat(readAll.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(((Number) readAll.getBody().get("unreadCount")).intValue()).isZero();
    }
}
