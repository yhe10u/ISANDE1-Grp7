package ph.edu.ici;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.util.LinkedMultiValueMap;
import ph.edu.ici.enrollment.PublicSubmissionRateLimiter;

import static org.assertj.core.api.Assertions.*;

/** The registrar asks for a correction and hands over a one-time code; the applicant uses it to correct details and replace documents. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ExtendWith(OutputCaptureExtension.class)
@SuppressWarnings({"unchecked", "rawtypes"})
class ApplicationCorrectionTest {
    @TempDir static Path privateFiles;

    @DynamicPropertySource static void properties(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", () -> PostgresSupport.DATABASE.getJdbcUrl("postgres", "postgres"));
        r.add("spring.datasource.username", () -> "postgres");
        r.add("spring.datasource.password", () -> "");
        r.add("ici.auth.secret", () -> PostgresSupport.SECRET);
        r.add("ici.bootstrap.enabled", () -> false);
        r.add("ici.public-upload.storage-dir", () -> privateFiles.toString());
        // Nothing answers on this port, so every email fails.
        r.add("ici.notifications.email.mode", () -> "smtp");
        r.add("ici.notifications.email.smtp-port", () -> 1);
    }

    static final ObjectMapper JSON = new ObjectMapper();
    static final Random RANDOM = new Random();
    static final String PUBLIC = "/api/public/enrollment";
    static final byte[] OLD_FILE = "%PDF-1.4 old".getBytes(StandardCharsets.US_ASCII), NEW_FILE = "%PDF-1.4 new".getBytes(StandardCharsets.US_ASCII);

    @Autowired TestRestTemplate rest;
    @Autowired JdbcTemplate db;
    @Autowired PasswordEncoder encoder;
    @Autowired PublicSubmissionRateLimiter rateLimiter;
    long campus, term, program, staff, app;
    String token, number, first, last, birth, lrn;

    @BeforeEach void fixture() throws Exception {
        rateLimiter.reset();
        campus = id("SELECT id FROM campuses WHERE code='ILIGAN'");
        program = id("SELECT id FROM programs WHERE code='STEM'");
        long year = id("INSERT INTO academic_years(label,starts_on,ends_on) VALUES (?,'2026-06-01','2027-04-30') RETURNING id", UUID.randomUUID().toString().substring(0, 20));
        term = id("INSERT INTO academic_terms(academic_year_id,code,name,starts_on,ends_on) VALUES (?,'S1','First semester','2026-06-01','2026-10-31') RETURNING id", year);
        staff = user("Correction Registrar", "ROLE_REGISTRAR", "ILIGAN");
        token = login(staff);
        first = word();
        last = word();
        birth = LocalDate.of(1990, 1, 1).plusDays(RANDOM.nextInt(7000)).toString();
        lrn = digits();
        app = application(first, last, birth, lrn);
        number = db.queryForObject("SELECT application_number FROM applications WHERE id=?", String.class, app);
    }

    long id(String sql, Object... args) { return db.queryForObject(sql, Long.class, args); }
    static String word() { var s = new StringBuilder(); for (int i = 0; i < 12; i++) s.append((char) ('a' + RANDOM.nextInt(26))); return s.toString(); }
    static String digits() { return Long.toString(100_000_000_000L + (long) (RANDOM.nextDouble() * 899_999_999_999L)); }
    long user(String name, String role, String campusCode) {
        String username = "cor-" + UUID.randomUUID();
        long user = id("INSERT INTO users(username,email,full_name,password_hash) VALUES (?,?,?,?) RETURNING id", username, username + "@example.invalid", name, encoder.encode("Test-password-123!"));
        db.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) SELECT ?,?,id FROM campuses WHERE code=?", user, role, campusCode);
        return user;
    }
    String login(long user) {
        String username = db.queryForObject("SELECT username FROM users WHERE id=?", String.class, user);
        return (String) rest.postForObject("/api/auth/login", Map.of("username", username, "password", "Test-password-123!"), Map.class).get("accessToken");
    }

    static final List<Map<String, Object>> GUARDIANS = List.of(
        Map.of("fullName", "Maria Parent", "relationship", "mother", "phone", "09170000001", "address", "1 First St", "primaryContact", false),
        Map.of("fullName", "Jose Parent", "relationship", "father", "phone", "09170000002", "address", "2 Second St", "primaryContact", true),
        Map.of("fullName", "Rosa Aunt", "relationship", "aunt", "phone", "09170000003", "address", "3 Third St", "primaryContact", false));

    /** A staff-typed application: grade 11 without the word, small letters in the number, and answers the public form does not have. */
    long application(String first, String last, String birth, String lrn) throws Exception {
        var profile = new LinkedHashMap<String, Object>();
        profile.put("track", "ACADEMIC");
        profile.put("gradeLevel", "11");
        profile.put("sex", "Female");
        profile.put("district", "Tibanga");
        profile.put("transportRoute", "North");
        profile.put("householdIncome", "Below 10,000");
        profile.put("psaBirthCertNo", "PSA-SECRET-77");
        profile.put("indigenousGroup", "Higaonon");
        profile.put("indigenousPeople", true);
        profile.put("address", Map.of("street", "10 Rizal", "barangay", "Poblacion", "city", "Iligan City", "province", "Lanao del Norte"));
        profile.put("guardians", GUARDIANS);
        return id("""
            INSERT INTO applications(application_number,campus_id,term_id,program_id,category,first_name,last_name,birth_date,lrn,contact_phone,email,profile)
            VALUES (?,?,?,?,'new',?,?,CAST(? AS date),?,'09171110000','applicant@example.invalid',CAST(? AS jsonb)) RETURNING id
            """, "APP-" + UUID.randomUUID(), campus, term, program, first, last, birth, lrn, JSON.writeValueAsString(profile));
    }
    void requirement(String code, String status) {
        boolean accepted = List.of("submitted", "verified").contains(status);
        db.update("""
            INSERT INTO application_requirements(application_id,requirement_code,status,storage_key,original_filename,notes,version,verified_by,verified_at)
            VALUES (?,?,?,'old-key','old.pdf','Staff note',1,?,CASE WHEN ? THEN current_timestamp END)
            """, app, code, status, accepted ? staff : null, accepted);
        db.update("INSERT INTO portal_requirement_attachments(application_id,requirement_code,content) VALUES (?,?,?)", app, code, OLD_FILE);
    }

    ResponseEntity<Map> staff(HttpMethod method, String path, Object body, String bearer) {
        var headers = new HttpHeaders();
        headers.setBearerAuth(bearer);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return rest.exchange(path, method, new HttpEntity<>(body, headers), Map.class);
    }
    String path() { return "/api/applications/" + app + "/corrections"; }
    int version() { return db.queryForObject("SELECT version FROM applications WHERE id=?", Integer.class, app); }
    ResponseEntity<Map> ask(List<String> details, List<String> documents) {
        return staff(HttpMethod.POST, path(), Map.of("details", details, "requirementCodes", documents, "message", "Please correct this.", "version", version()), token);
    }
    String code(List<String> details, List<String> documents) {
        var reply = ask(details, documents);
        assertThat(reply.getStatusCode()).as("%s", reply.getBody()).isEqualTo(HttpStatus.CREATED);
        return (String) reply.getBody().get("code");
    }
    List<Map> items() { return (List<Map>) staff(HttpMethod.GET, path(), null, token).getBody().get("items"); }

    ResponseEntity<Map> open(String number, String code) {
        var captcha = rest.getForObject(PUBLIC + "/captcha", Map.class);
        String[] sum = captcha.get("prompt").toString().replace("What is ", "").replace("?", "").trim().split(" ");
        int answer = "+".equals(sum[1]) ? Integer.parseInt(sum[0]) + Integer.parseInt(sum[2]) : Integer.parseInt(sum[0]) - Integer.parseInt(sum[2]);
        return rest.postForEntity(PUBLIC + "/corrections/open", Map.of("applicationNumber", number, "code", code, "captchaToken", captcha.get("token"), "captchaAnswer", Integer.toString(answer)), Map.class);
    }
    Map<String, Object> answers(String code) {
        rateLimiter.reset();
        var reply = open(number, code);
        assertThat(reply.getStatusCode()).as("%s", reply.getBody()).isEqualTo(HttpStatus.OK);
        return new LinkedHashMap<>((Map<String, Object>) ((Map) reply.getBody().get("details")).get("answers"));
    }
    ResponseEntity<Map> send(String code, Map<String, Object> details, Object... files) { return send(number, code, details, null, files); }
    ResponseEntity<Map> send(String number, String code, Map<String, Object> details, String bearer, Object... files) {
        rateLimiter.reset();
        var parts = new LinkedMultiValueMap<String, Object>();
        var correction = new HashMap<String, Object>(Map.of("applicationNumber", number, "code", code));
        correction.put("details", details);
        try { parts.add("correction", JSON.writeValueAsString(correction)); } catch (Exception e) { throw new IllegalStateException(e); }
        for (int i = 0; i < files.length; i += 2) {
            parts.add("documentCodes", files[i]);
            var headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_PDF);
            parts.add("files", new HttpEntity<>(new ByteArrayResource((byte[]) files[i + 1]) { @Override public String getFilename() { return "new-file.pdf"; } }, headers));
        }
        var headers = new HttpHeaders();
        headers.setContentType(MediaType.MULTIPART_FORM_DATA);
        if (bearer != null) headers.setBearerAuth(bearer);
        return rest.postForEntity(PUBLIC + "/corrections/submit", new HttpEntity<>(parts, headers), Map.class);
    }
    void sent(ResponseEntity<Map> reply) { assertThat(reply.getStatusCode()).as("%s", reply.getBody()).isEqualTo(HttpStatus.OK); }
    void refused(ResponseEntity<Map> reply, HttpStatus status, String text) {
        assertThat(reply.getStatusCode()).as("%s", reply.getBody()).isEqualTo(status);
        assertThat(reply.getBody().get("detail").toString()).contains(text);
    }
    Map<String, Object> row() { return db.queryForMap("SELECT * FROM applications WHERE id=?", app); }
    Map<String, Object> profile() throws Exception { return JSON.readValue(row().get("profile").toString(), Map.class); }
    Map<String, Object> document(String code) { return db.queryForMap("SELECT * FROM application_requirements WHERE application_id=? AND requirement_code=?", app, code); }
    int audits(String table, String key, long id) { return db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name=? AND coalesce(new_data,old_data)->>'" + key + "'=?", Integer.class, table, Long.toString(id)); }

    // ---- The code ----

    @Test void theCodeIsShownOnceAndKeptNowhere(CapturedOutput output) {
        requirement("PSA", "invalid");
        var reply = ask(List.of("identity"), List.of("PSA"));
        assertThat(reply.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        String code = (String) reply.getBody().get("code");
        assertThat(code).matches("[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}");
        String hash = db.queryForObject("SELECT token_hash FROM application_corrections WHERE application_id=?", String.class, app);
        assertThat(hash).hasSize(64);
        sent(send(code, null, "PSA", NEW_FILE));
        open(number, code);

        assertThat(db.queryForObject("SELECT token_hash FROM application_corrections WHERE application_id=?", String.class, app)).isNull();
        String compact = code.replace("-", "");
        for (String secret : List.of(code, compact, hash)) {
            for (String table : List.of("application_corrections", "audit_logs", "notifications", "applications", "application_requirements"))
                assertThat(db.queryForObject("SELECT count(*) FROM " + table + " t WHERE strpos(to_jsonb(t)::text,?)>0", Integer.class, secret)).as("%s", table).isZero();
            assertThat(items().toString()).doesNotContain(secret);
            assertThat(output.getAll()).doesNotContain(secret);
        }
        assertThat(audits("application_corrections", "application_id", app)).isEqualTo(2);
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='application_corrections' AND (jsonb_exists(old_data,'token_hash') OR jsonb_exists(new_data,'token_hash'))", Integer.class)).isZero();
    }

    @Test void everyFailureGivesTheSameAnswerAndWritesNothing() throws Exception {
        requirement("PSA", "invalid");
        long audits = id("SELECT count(*) FROM audit_logs");
        var unknown = open("APP-2026-NOSUCH00", "ABCD-EFGH-JKLM");
        assertThat(unknown.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(id("SELECT count(*) FROM audit_logs")).isEqualTo(audits);

        var answers = new LinkedHashMap<String, ResponseEntity<Map>>();
        String good = code(List.of(), List.of("PSA"));
        answers.put("wrong code", open(number, "ABCD-EFGH-JKLM"));
        long mine = app;
        app = application(word(), word(), "1980-01-01", null);
        String otherNumber = (String) row().get("application_number");
        app = mine;
        answers.put("another application's number", open(otherNumber, good));
        answers.put("empty", open("", ""));
        db.update("UPDATE applications SET status='rejected' WHERE id=?", app);
        rateLimiter.reset();
        answers.put("closed application", open(number, good));
        db.update("UPDATE applications SET status='submitted' WHERE id=?", app);
        db.update("UPDATE application_corrections SET expires_at=current_timestamp - interval '1 second' WHERE application_id=?", app);
        answers.put("expired", open(number, good));
        answers.put("expired, sent", send(good, null, "PSA", NEW_FILE));
        String cancelled = code(List.of(), List.of("PSA"));
        answers.put("replaced", send(good, null, "PSA", NEW_FILE));
        var item = items().getFirst();
        assertThat(staff(HttpMethod.POST, path() + "/" + item.get("id") + "/cancel", Map.of("version", item.get("version")), token).getStatusCode()).isEqualTo(HttpStatus.OK);
        rateLimiter.reset();
        answers.put("cancelled", open(number, cancelled));
        String used = code(List.of(), List.of("PSA"));
        sent(send(used, null, "PSA", NEW_FILE));
        rateLimiter.reset();
        answers.put("used", open(number, used));
        answers.put("used, sent again", send(used, null, "PSA", NEW_FILE));
        answers.put("unknown, sent", send("APP-2026-NOSUCH00", "ABCD-EFGH-JKLM", Map.of("firstName", ""), null, "PSA", NEW_FILE));

        answers.forEach((name, reply) -> {
            assertThat(reply.getStatusCode()).as(name).isEqualTo(HttpStatus.NOT_FOUND);
            var body = new HashMap<>(reply.getBody());
            var expected = new HashMap<>(unknown.getBody());
            body.remove("instance");      // the address of the request itself
            expected.remove("instance");
            assertThat(body).as(name).isEqualTo(expected);
        });
    }

    @Test void theNumberAndTheCodeMayBeTypedInAnyWay() {
        requirement("PSA", "invalid");
        String code = code(List.of(), List.of("PSA"));
        assertThat(open(" " + number.toUpperCase(Locale.ROOT) + " ", code.toLowerCase(Locale.ROOT).replace("-", " ")).getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    @Test void triesAreLimitedApartFromNewApplicationsAndNeedTheVerificationQuestion() {
        for (int i = 0; i < 5; i++) assertThat(open(number, "ABCD-EFGH-JKLM").getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        var sixth = open(number, "ABCD-EFGH-JKLM");
        assertThat(sixth.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(sixth.getHeaders().getFirst(HttpHeaders.RETRY_AFTER)).isNotBlank();
        // Sending shares the limit with opening. A new application does not: it gets as far as its own checks.
        var headers = new HttpHeaders();
        headers.setContentType(MediaType.MULTIPART_FORM_DATA);
        var parts = new LinkedMultiValueMap<String, Object>();
        parts.add("correction", "{}");
        parts.add("application", "{}");
        assertThat(rest.postForEntity(PUBLIC + "/corrections/submit", new HttpEntity<>(parts, headers), Map.class).getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(rest.postForEntity(PUBLIC + "/submissions", new HttpEntity<>(parts, headers), Map.class).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);

        rateLimiter.reset();
        String code = code(List.of("contact"), List.of());
        var noCaptcha = rest.postForEntity(PUBLIC + "/corrections/open", Map.of("applicationNumber", number, "code", code), Map.class);
        refused(noCaptcha, HttpStatus.BAD_REQUEST, "CAPTCHA");
        var captcha = rest.getForObject(PUBLIC + "/captcha", Map.class);
        var wrong = Map.of("applicationNumber", number, "code", code, "captchaToken", captcha.get("token"), "captchaAnswer", "9999");
        refused(rest.postForEntity(PUBLIC + "/corrections/open", wrong, Map.class), HttpStatus.BAD_REQUEST, "Incorrect");
        refused(rest.postForEntity(PUBLIC + "/corrections/open", wrong, Map.class), HttpStatus.BAD_REQUEST, "already been used");
    }

    @Test void onlyTheRequestedDetailsLeaveTheSchool() {
        requirement("PSA", "invalid");
        String documentsOnly = code(List.of(), List.of("PSA"));
        var reply = open(number, documentsOnly).getBody();
        assertThat(reply).containsOnlyKeys("applicationNumber", "message", "expiresAt", "documents", "details").containsEntry("details", null);
        assertThat(reply.toString()).doesNotContain(first).doesNotContain(last).doesNotContain(lrn).doesNotContain("old.pdf").doesNotContain("Staff note");

        String identity = code(List.of("identity"), List.of());
        var details = (Map) open(number, identity).getBody().get("details");
        var shown = (Map) details.get("answers");
        assertThat(shown).containsEntry("firstName", first).containsEntry("birthDate", birth).containsEntry("lrn", lrn).containsEntry("lrnStatus", "yes")
            .containsEntry("psaBirthCertNo", null).doesNotContainKeys("phone", "email", "streetAddress", "guardians", "indigenousGroup", "campusId");
        assertThat(details).containsEntry("psaNumberOnFile", true);
        assertThat(details.toString()).doesNotContain("PSA-SECRET").doesNotContain("Higaonon").doesNotContain("Maria Parent").doesNotContain("Rizal");
    }

    // ---- Staff ----

    @Test void askingFollowsPermissionCampusVersionAndStage() {
        requirement("PSA", "invalid");
        requirement("FORM137", "verified");
        var body = Map.of("details", List.of("identity"), "requirementCodes", List.of(), "message", "Fix it", "version", version());
        assertThat(staff(HttpMethod.POST, path(), body, login(user("Teacher", "ROLE_TEACHER", "ILIGAN"))).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        String elsewhere = login(user("Other campus", "ROLE_REGISTRAR", "BUGO"));
        assertThat(staff(HttpMethod.POST, path(), body, elsewhere).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(staff(HttpMethod.GET, path(), null, elsewhere).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        refused(staff(HttpMethod.POST, path(), Map.of("details", List.of("identity"), "requirementCodes", List.of(), "message", "Fix it", "version", 99), token), HttpStatus.CONFLICT, "Reload");
        assertThat(staff(HttpMethod.POST, path(), Map.of("details", List.of("identity"), "requirementCodes", List.of(), "message", " ", "version", 0), token).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(ask(List.of("everything"), List.of()).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        refused(ask(List.of(), List.of()), HttpStatus.BAD_REQUEST, "Choose what");
        refused(ask(List.of(), List.of("FORM137")), HttpStatus.CONFLICT, "Mark it Invalid first");
        refused(ask(List.of(), List.of("NOPE")), HttpStatus.BAD_REQUEST, "requirements list");
        assertThat(id("SELECT count(*) FROM application_corrections WHERE application_id=?", app)).isZero();

        long student = student(first, last, birth, lrn);
        db.update("UPDATE applications SET status='pre_enlisted',student_id=? WHERE id=?", student, app);
        refused(ask(List.of("contact"), List.of()), HttpStatus.CONFLICT, "Correct it in Academic History, Details");
        assertThat(ask(List.of(), List.of("PSA")).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        db.update("UPDATE applications SET status='enrolled' WHERE id=?", app);
        refused(ask(List.of(), List.of("PSA")), HttpStatus.CONFLICT, "already enrolled");
    }
    long student(String first, String last, String birth, String lrn) {
        return id("INSERT INTO students(student_number,first_name,last_name,birth_date,lrn,campus_id,program_id) VALUES (?,?,?,CAST(? AS date),?,?,?) RETURNING id", "ST-" + UUID.randomUUID(), first, last, birth, lrn, campus, program);
    }

    @Test void preEnlistingAndLinkingWaitForAnOpenDetailsCorrection() {
        String review = "/api/intake/applications/" + app + "/review";
        code(List.of("identity"), List.of());
        refused(staff(HttpMethod.POST, review, Map.of("version", version()), token), HttpStatus.CONFLICT, "correction is still open");

        db.update("UPDATE applications SET lrn=? WHERE id=?", lrn, app);
        long student = student(first, last, birth, lrn);
        var link = Map.of("studentId", student, "version", version(), "studentVersion", 0, "reason", "Same person");
        String linkPath = "/api/intake/applications/" + app + "/link-student";
        refused(staff(HttpMethod.POST, linkPath, link, token), HttpStatus.CONFLICT, "correction is still open");

        var item = items().getFirst();
        String cancel = path() + "/" + item.get("id") + "/cancel";
        refused(staff(HttpMethod.POST, cancel, Map.of("version", 7), token), HttpStatus.CONFLICT, "Reload");
        assertThat(staff(HttpMethod.POST, cancel, Map.of("version", item.get("version")), token).getStatusCode()).isEqualTo(HttpStatus.OK);
        refused(staff(HttpMethod.POST, cancel, Map.of("version", 1), token), HttpStatus.CONFLICT, "already sent or cancelled");
        assertThat(staff(HttpMethod.POST, linkPath, link, token).getStatusCode().is2xxSuccessful()).isTrue();
    }

    @Test void anExpiredCorrectionOrOneForDocumentsOnlyDoesNotBlockPreEnlisting() {
        requirement("PSA", "invalid");
        code(List.of("identity"), List.of());
        db.update("UPDATE application_corrections SET expires_at=current_timestamp - interval '1 second' WHERE application_id=?", app);
        assertThat(items().getFirst()).containsEntry("status", "expired");
        String code = code(List.of(), List.of("PSA"));
        assertThat(staff(HttpMethod.POST, "/api/intake/applications/" + app + "/review", Map.of("version", version()), token).getStatusCode()).isEqualTo(HttpStatus.OK);
        sent(send(code, null, "PSA", NEW_FILE));
        assertThat(document("PSA")).containsEntry("status", "pending");
    }

    @Test void theApplicantListShowsTheLatestCorrection() {
        String list = "/api/enrollment/applications?search=" + number;
        assertThat(((List<Map>) staff(HttpMethod.GET, list, null, token).getBody().get("items")).getFirst()).containsEntry("correction", null);
        String code = code(List.of("contact"), List.of());
        assertThat(((List<Map>) staff(HttpMethod.GET, list, null, token).getBody().get("items")).getFirst()).containsEntry("correction", "waiting");
        var answers = answers(code);
        answers.put("phone", "09179999999");
        sent(send(code, answers));
        assertThat(((List<Map>) staff(HttpMethod.GET, list, null, token).getBody().get("items")).getFirst()).containsEntry("correction", "corrected");
        db.update("UPDATE applications SET status='withdrawn' WHERE id=?", app);
        assertThat(((List<Map>) staff(HttpMethod.GET, list, null, token).getBody().get("items")).getFirst()).containsEntry("correction", null);
    }

    // ---- Details ----

    @Test void aCorrectedBirthDateChangesNothingElseAndSendsAcceptedDocumentsBack() throws Exception {
        requirement("PSA", "verified");
        requirement("FORM137", "submitted");
        requirement("GOOD_MORAL", "invalid");
        db.update("UPDATE application_requirements SET notes=repeat('x',1990) WHERE application_id=? AND requirement_code='FORM137'", app);
        var before = profile();
        int version = version(), audits = audits("applications", "id", app);
        String code = code(List.of("identity", "guardians"), List.of());
        var answers = answers(code);
        String corrected = LocalDate.parse(birth).plusYears(3).toString();
        answers.put("birthDate", corrected);
        // Details that were not asked for are ignored, and the PSA number that was not shown is kept.
        answers.put("phone", "0900");
        sent(send(code, answers));

        assertThat(row().get("birth_date").toString()).isEqualTo(corrected);
        assertThat(row()).containsEntry("version", version + 1).containsEntry("contact_phone", "09171110000").containsEntry("status", "submitted").containsEntry("updated_by", null);
        assertThat(profile()).isEqualTo(before);
        assertThat(audits("applications", "id", app)).isEqualTo(audits + 1);
        assertThat(document("PSA")).containsEntry("status", "pending").containsEntry("verified_by", null).containsEntry("verified_at", null).containsEntry("version", 2)
            .containsEntry("notes", "Staff note\nApplicant details changed. Check this document again.");
        assertThat(document("FORM137").get("notes").toString()).hasSize(2000).startsWith("xxx").endsWith("Check this document again.");
        assertThat(document("GOOD_MORAL")).containsEntry("status", "invalid").containsEntry("version", 1);

        var item = items().getFirst();
        assertThat(item).containsEntry("status", "submitted").containsEntry("requestedBy", "Correction Registrar").containsEntry("submittedBy", null);
        assertThat((List<Map>) item.get("changes")).containsExactly(Map.of("field", "Birth date", "before", birth, "after", corrected));
        assertThat((List<Map>) item.get("documents")).hasSize(2).allMatch(d -> d.get("newFile").equals(false) && d.get("afterStatus").equals("pending"));
    }

    @Test void sendingWithoutAnyChangeIsRefusedAndTheCodeStillWorks() {
        requirement("PSA", "verified");
        requirement("VOUCHER", "verified");
        requirement("GOOD_MORAL", "missing");
        int version = version();
        String code = code(List.of("enrollment", "identity", "contact", "background", "guardians"), List.of("GOOD_MORAL"));
        var answers = answers(code);
        assertThat(answers).containsEntry("gradeLevel", "Grade 11").containsEntry("voucher", "REGULAR");
        answers.put("middleName", "  ");
        refused(send(code, answers), HttpStatus.BAD_REQUEST, "Change something or attach a document first");
        assertThat(version()).isEqualTo(version);

        sent(send(code, answers, "GOOD_MORAL", NEW_FILE));
        assertThat(document("PSA")).containsEntry("status", "verified").containsEntry("version", 1);
        assertThat(document("VOUCHER")).containsEntry("status", "verified").containsEntry("version", 1);
        assertThat((List<Map>) items().getFirst().get("changes")).isEmpty();
        assertThat(row()).containsEntry("voucher_code", null);
    }

    @Test void onlyTheEditedGuardianChanges() throws Exception {
        requirement("PSA", "verified");
        String code = code(List.of("guardians"), List.of());
        var answers = answers(code);
        var people = new ArrayList<Map<String, Object>>();
        for (var person : (List<Map<String, Object>>) answers.get("guardians")) people.add(new LinkedHashMap<>(person));
        people.get(2).put("phone", "09175555555");
        people.get(2).put("primaryContact", true);
        people.add(Map.of("fullName", "Lola New", "relationship", "Grandmother"));
        answers.put("guardians", people.subList(0, 2));
        refused(send(code, answers), HttpStatus.BAD_REQUEST, "cannot be removed");
        answers.put("guardians", people);
        sent(send(code, answers));

        var stored = (List<Map<String, Object>>) profile().get("guardians");
        assertThat(stored.subList(0, 2)).isEqualTo(GUARDIANS.subList(0, 2));
        assertThat(stored.get(2)).isEqualTo(Map.of("fullName", "Rosa Aunt", "relationship", "aunt", "phone", "09175555555", "address", "3 Third St", "primaryContact", false));
        assertThat(stored.get(3)).containsEntry("fullName", "Lola New").containsEntry("primaryContact", false);
        assertThat(document("PSA")).containsEntry("status", "verified");
        assertThat((List<Map>) items().getFirst().get("changes")).extracting(change -> change.get("field")).containsExactly("Parent or guardian 3", "Parent or guardian 4");
    }

    @Test void staffAnswersSurviveAnAddressAndProgramCorrection() throws Exception {
        requirement("PSA", "verified");
        requirement("VOUCHER", "verified");
        String code = code(List.of("enrollment", "address"), List.of());
        var answers = answers(code);
        answers.put("cityMunicipality", "Marawi City");
        answers.put("programId", id("SELECT id FROM programs WHERE code='TVL_ICT'"));
        refused(send(code, answers), HttpStatus.BAD_REQUEST, "Track must match");
        answers.put("track", "TVL");
        answers.put("voucher", "ESC");
        var elsewhere = new LinkedHashMap<>(answers);
        elsewhere.put("campusId", id("SELECT id FROM campuses WHERE code='BUGO'"));
        refused(send(code, elsewhere), HttpStatus.BAD_REQUEST, "Campus and term cannot be changed here");
        elsewhere.put("campusId", campus);
        elsewhere.put("termId", term + 1000);
        refused(send(code, elsewhere), HttpStatus.BAD_REQUEST, "Campus and term cannot be changed here");
        answers.put("province", " ");
        refused(send(code, answers), HttpStatus.BAD_REQUEST, "province");
        answers.put("province", "Lanao del Norte");
        sent(send(code, answers));

        assertThat(profile()).containsEntry("track", "TVL").containsEntry("transportRoute", "North").containsEntry("householdIncome", "Below 10,000")
            .containsEntry("district", "Tibanga").containsEntry("gradeLevel", "11").containsEntry("guardians", GUARDIANS);
        assertThat(((Map) profile().get("address"))).containsEntry("city", "Marawi City").containsEntry("street", "10 Rizal");
        assertThat(row()).containsEntry("voucher_code", "ESC");
        assertThat(document("VOUCHER")).containsEntry("status", "pending");
        assertThat(document("PSA")).containsEntry("status", "verified").containsEntry("version", 1);
        assertThat((List<Map>) items().getFirst().get("changes")).extracting(change -> change.get("field")).containsExactly("Strand or program", "Voucher type", "City or municipality");
        assertThat(items().toString()).contains("Science");
    }

    // ---- Duplicates ----

    @Test void aCorrectedLrnThatBelongsToSomeoneElseIsFlaggedForStaffOnly() throws Exception {
        String taken = digits();
        long other = application(word(), word(), "1980-05-05", taken);
        int audits = audits("applications", "id", app);
        String code = code(List.of("identity"), List.of());
        var answers = answers(code);
        answers.put("lrn", taken);
        var reply = send(code, answers);
        sent(reply);
        assertThat(reply.getBody()).containsOnlyKeys("applicationNumber", "receivedAt");
        assertThat(row()).containsEntry("status", "duplicate_flag");
        assertThat(id("SELECT count(*) FROM duplicate_cases WHERE application_id=? AND matched_application_id=? AND status='open'", app, other)).isOne();
        assertThat(audits("applications", "id", app)).isEqualTo(audits + 1);
    }

    long distinct(String column, long target) {
        return id("INSERT INTO duplicate_cases(application_id," + column + ",status,reason,resolved_by,resolved_at,version) VALUES (?,?,'distinct','Different people',?,current_timestamp,3) RETURNING id", app, target, staff);
    }
    void correctLrn(String value) {
        String code = code(List.of("identity"), List.of());
        var answers = answers(code);
        answers.put("lrn", value);
        sent(send(code, answers));
    }
    void reopened(long decision) {
        assertThat(db.queryForMap("SELECT status,reason,resolved_by,resolved_at,version,evidence->>'type' AS type FROM duplicate_cases WHERE id=?", decision))
            .containsEntry("status", "open").containsEntry("reason", null).containsEntry("resolved_by", null).containsEntry("resolved_at", null)
            .containsEntry("version", 4).containsEntry("type", "LRN_EXACT");
        assertThat(id("SELECT count(*) FROM duplicate_cases WHERE application_id=?", app)).isOne();
        assertThat(row()).containsEntry("status", "duplicate_flag");
    }

    @Test void aDifferentPersonDecisionOnTheStudentIsOpenedAgainWhenTheyNowMatch() {
        String taken = digits();
        long decision = distinct("matched_student_id", student(word(), word(), "1980-05-05", taken));
        correctLrn(taken);
        reopened(decision);
    }

    @Test void aDifferentPersonDecisionOnAnApplicationOfThatStudentIsOpenedAgainToo() throws Exception {
        String taken = digits();
        long matched = application(word(), word(), "1980-05-05", digits());
        db.update("UPDATE applications SET student_id=?,status='pre_enlisted' WHERE id=?", student(word(), word(), "1980-05-05", taken), matched);
        long decision = distinct("matched_application_id", matched);
        correctLrn(taken);
        reopened(decision);
    }

    @Test void otherCorrectionsLeaveDecisionsAndAcceptedDocumentsAlone() throws Exception {
        requirement("PSA", "verified");
        long decision = distinct("matched_application_id", application(first, last, birth, null));
        String code = code(List.of("contact"), List.of());
        var answers = answers(code);
        answers.put("phone", "09178888888");
        sent(send(code, answers));
        assertThat(row()).containsEntry("contact_phone", "09178888888").containsEntry("status", "submitted");
        assertThat(db.queryForObject("SELECT status FROM duplicate_cases WHERE id=?", String.class, decision)).isEqualTo("distinct");
        assertThat(document("PSA")).containsEntry("status", "verified").containsEntry("version", 1);
        // The corrected last name no longer matches the other person, so that decision stays closed.
        code = code(List.of("identity"), List.of());
        answers = answers(code);
        answers.put("lastName", word());
        sent(send(code, answers));
        assertThat(db.queryForObject("SELECT status FROM duplicate_cases WHERE id=?", String.class, decision)).isEqualTo("distinct");
        assertThat(row()).containsEntry("status", "submitted");
    }

    // ---- Documents ----

    @Test void replacedAndFirstTimeDocumentsAreStoredForReview() throws Exception {
        requirement("PSA", "invalid");
        db.update("UPDATE applications SET status='pre_enlisted',student_id=? WHERE id=?", student(first, last, birth, lrn), app);
        int audits = audits("applications", "id", app);
        String code = code(List.of(), List.of("PSA", "FORM137"));
        refused(send(code, null, "GOOD_MORAL", NEW_FILE), HttpStatus.BAD_REQUEST, "Unknown requirement");
        sent(send(code, null, "PSA", NEW_FILE, "FORM137", NEW_FILE));

        assertThat(document("PSA")).containsEntry("status", "pending").containsEntry("original_filename", "new-file.pdf").containsEntry("version", 2)
            .containsEntry("notes", "Staff note\nNew file sent by the applicant.");
        String key = document("PSA").get("storage_key").toString();
        assertThatCode(() -> UUID.fromString(key)).doesNotThrowAnyException();
        assertThat(Files.readAllBytes(privateFiles.resolve(key))).isEqualTo(NEW_FILE);
        assertThat(db.queryForObject("SELECT content FROM portal_requirement_attachments WHERE application_id=? AND requirement_code='PSA'", byte[].class, app)).isEqualTo(NEW_FILE);
        assertThat(document("FORM137")).containsEntry("status", "pending").containsEntry("version", 1);
        assertThat((List<Map>) profile().get("uploadedDocuments")).extracting(file -> file.get("code")).containsExactly("PSA", "FORM137");
        assertThat(audits("applications", "id", app)).isEqualTo(audits + 1);
        assertThat((List<Map>) items().getFirst().get("documents")).anySatisfy(file -> assertThat(file).containsEntry("code", "PSA").containsEntry("beforeFile", "old.pdf").containsEntry("afterFile", "new-file.pdf").containsEntry("beforeStatus", "invalid"))
            .anySatisfy(file -> assertThat(file).containsEntry("beforeFile", null).containsEntry("afterFile", "new-file.pdf").containsEntry("beforeStatus", null)).hasSize(2);
        refused(staff(HttpMethod.POST, "/api/applications/" + app + "/confirm-enrollment", Map.of("version", version()), token), HttpStatus.CONFLICT, "Submit every mandatory credential");
    }

    @Test void aDocumentThatStaffAcceptedInTheMeantimeStays() {
        requirement("PSA", "invalid");
        String code = code(List.of("contact"), List.of("PSA"));
        var answers = answers(code);
        answers.put("phone", "09177777777");
        db.update("UPDATE application_requirements SET status='verified',version=2 WHERE application_id=? AND requirement_code='PSA'", app);
        refused(send(code, answers, "PSA", NEW_FILE), HttpStatus.CONFLICT, "already accepted your PSA");
        assertThat(document("PSA")).containsEntry("status", "verified").containsEntry("storage_key", "old-key");
        assertThat(row()).containsEntry("contact_phone", "09171110000");
        sent(send(code, answers));
    }

    @Test void aDocumentThatStaffAcceptedIsNoLongerAskedFor() {
        requirement("PSA", "invalid");
        requirement("FORM137", "missing");
        String list = "/api/enrollment/applications?search=" + number;
        String code = code(List.of(), List.of("PSA", "FORM137"));
        db.update("UPDATE application_requirements SET status='verified',version=2 WHERE application_id=? AND requirement_code='PSA'", app);
        assertThat((List<Map>) open(number, code).getBody().get("documents")).extracting(document -> document.get("code")).containsExactly("FORM137");
        assertThat(((List<Map>) staff(HttpMethod.GET, list, null, token).getBody().get("items")).getFirst()).containsEntry("correction", "waiting");

        // Nothing is left to correct: the code gets the usual answer, and staff no longer wait.
        db.update("UPDATE application_requirements SET status='submitted',version=2 WHERE application_id=? AND requirement_code='FORM137'", app);
        refused(open(number, code), HttpStatus.NOT_FOUND, "We could not open a correction with this number and code");
        assertThat(((List<Map>) staff(HttpMethod.GET, list, null, token).getBody().get("items")).getFirst()).containsEntry("correction", null);

        // Details that were asked for can still be corrected.
        db.update("UPDATE application_requirements SET status='invalid' WHERE application_id=? AND requirement_code='PSA'", app);
        code = code(List.of("contact"), List.of("PSA"));
        db.update("UPDATE application_requirements SET status='verified' WHERE application_id=? AND requirement_code='PSA'", app);
        var reply = open(number, code);
        assertThat(reply.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat((List<Map>) reply.getBody().get("documents")).isEmpty();
        assertThat(((List<Map>) staff(HttpMethod.GET, list, null, token).getBody().get("items")).getFirst()).containsEntry("correction", "waiting");
    }

    @Test void badFilesAreRefusedAndTheCodeStillWorks() {
        requirement("PSA", "invalid");
        String code = code(List.of(), List.of("PSA"));
        byte[] tooLarge = Arrays.copyOf(NEW_FILE, 2_097_153);
        refused(send(code, null, "PSA", "MZ not a pdf".getBytes(StandardCharsets.US_ASCII)), HttpStatus.BAD_REQUEST, "disguised");
        refused(send(code, null, "PSA", tooLarge), HttpStatus.PAYLOAD_TOO_LARGE, "2.00 MB");
        refused(send(code, null, "PSA", "%PDF-1.4 X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*".getBytes(StandardCharsets.ISO_8859_1)), HttpStatus.UNPROCESSABLE_ENTITY, "malware");
        assertThat(document("PSA")).containsEntry("status", "invalid").containsEntry("version", 1);
        sent(send(code, null, "PSA", NEW_FILE));
    }

    // ---- Sending ----

    @Test void anApplicationThatMovedOnIsNotChanged() {
        String code = code(List.of("contact"), List.of());
        var answers = answers(code);
        answers.put("phone", "09177777777");
        db.update("UPDATE applications SET status='pre_enlisted',student_id=? WHERE id=?", student(first, last, birth, lrn), app);
        refused(send(code, answers), HttpStatus.CONFLICT, "moved this application forward");
        assertThat(row()).containsEntry("contact_phone", "09171110000");
    }

    @Test void twoSendsAtOnceStoreOneCorrection() throws Exception {
        String code = code(List.of("contact"), List.of());
        var one = answers(code);
        one.put("phone", "09171111111");
        var two = new LinkedHashMap<>(one);
        two.put("phone", "09172222222");
        int version = version();
        var pool = Executors.newFixedThreadPool(2);
        var start = new CountDownLatch(1);
        var replies = new ArrayList<Future<ResponseEntity<Map>>>();
        for (var answers : List.of(one, two)) replies.add(pool.submit(() -> { start.await(); return send(code, answers); }));
        start.countDown();
        assertThat(List.of(replies.get(0).get().getStatusCode().value(), replies.get(1).get().getStatusCode().value())).containsExactlyInAnyOrder(200, 404);
        pool.shutdown();
        assertThat(version()).isEqualTo(version + 1);
    }

    @Test void registrarsAreToldInTheAppEvenWhenEmailFails() {
        String code = code(List.of("contact"), List.of());
        var answers = answers(code);
        answers.put("phone", "09176666666");
        sent(send(code, answers));
        var notice = db.queryForMap("SELECT * FROM notifications WHERE recipient_user_id=? AND event_type='application_correction'", staff);
        assertThat(notice).containsEntry("link", "/enrollment/queue?applicationId=" + app + "&tab=corrections").containsEntry("email_status", "failed");
        assertThat(notice.get("message").toString()).contains(first).contains(number).doesNotContain("09176666666").doesNotContain("09171110000");
    }

    @Test void aCorrectionTypedAtTheSchoolNamesTheStaffMember() {
        String code = code(List.of("contact"), List.of());
        var answers = answers(code);
        answers.put("email", "corrected@example.invalid");
        sent(send(number, code, answers, token));
        assertThat(items().getFirst()).containsEntry("submittedBy", "Correction Registrar");
        assertThat(row()).containsEntry("updated_by", staff);
    }
}
