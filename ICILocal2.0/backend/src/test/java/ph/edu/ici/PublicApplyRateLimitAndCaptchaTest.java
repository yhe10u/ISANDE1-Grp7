package ph.edu.ici;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDate;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import ph.edu.ici.enrollment.PublicSubmissionRateLimiter;

import static org.assertj.core.api.Assertions.*;

/**
 * ICI2-110 verification: per-IP rate limiting (HTTP 429 + Retry-After) and
 * server-side CAPTCHA verification on the public /apply enrollment submission endpoints.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class PublicApplyRateLimitAndCaptchaTest {
    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", () -> PostgresSupport.DATABASE.getJdbcUrl("postgres", "postgres"));
        r.add("spring.datasource.username", () -> "postgres");
        r.add("spring.datasource.password", () -> "");
        r.add("ici.auth.secret", () -> PostgresSupport.SECRET);
        r.add("ici.bootstrap.enabled", () -> false);
        r.add("ici.public-apply.rate-limit.max-requests", () -> 3);
        r.add("ici.public-apply.rate-limit.window-seconds", () -> 60);
    }

    private static final AtomicInteger SEQUENCE = new AtomicInteger();

    @Autowired TestRestTemplate rest;
    @Autowired JdbcTemplate db;
    @Autowired PublicSubmissionRateLimiter rateLimiter;

    long campus;
    long term;
    long program;

    @BeforeEach
    void fixture() {
        rateLimiter.reset();
        campus = db.queryForObject("SELECT id FROM campuses WHERE code='ILIGAN'", Long.class);
        program = db.queryForObject("SELECT id FROM programs WHERE code='STEM'", Long.class);
        long year = db.queryForObject(
            "INSERT INTO academic_years(label,starts_on,ends_on) VALUES (?,'2026-06-01','2027-04-30') RETURNING id",
            Long.class,
            "RL-" + UUID.randomUUID().toString().substring(0, 12)
        );
        term = db.queryForObject(
            "INSERT INTO academic_terms(academic_year_id,code,name,starts_on,ends_on) VALUES (?,'S1','First semester','2026-06-01','2026-10-31') RETURNING id",
            Long.class,
            year
        );
    }

    private Map<String, Object> basePayload() {
        int n = SEQUENCE.incrementAndGet();
        Map<String, Object> input = new LinkedHashMap<>();
        input.put("campusId", campus);
        input.put("termId", term);
        input.put("programId", program);
        input.put("category", "new");
        input.put("track", "ACADEMIC");
        input.put("gradeLevel", "Grade 11");
        input.put("voucher", "REGULAR");
        input.put("firstName", "RateLimit" + n);
        input.put("lastName", "Applicant");
        input.put("birthDate", LocalDate.of(2009, 4, 1).plusDays(n).toString());
        input.put("sex", "Male");
        input.put("phone", "09171112222");
        input.put("email", "applicant" + n + "@example.invalid");
        input.put("streetAddress", "20 Aguinaldo St");
        input.put("province", "Lanao del Norte");
        input.put("cityMunicipality", "Iligan City");
        input.put("barangay", "Tibanga");
        input.put("guardians", List.of(Map.of(
            "fullName", "Guardian Name",
            "relationship", "Father",
            "phone", "09173334444",
            "primaryContact", true
        )));
        return input;
    }

    private Map<String, String> fetchSolvedCaptcha() {
        var challenge = rest.getForObject("/api/public/enrollment/captcha", Map.class);
        assertThat(challenge).containsEntry("provider", "self-hosted");
        String prompt = challenge.get("prompt").toString();
        String[] expr = prompt.replace("What is ", "").replace("?", "").trim().split(" ");
        int solved = "+".equals(expr[1])
            ? Integer.parseInt(expr[0]) + Integer.parseInt(expr[2])
            : Integer.parseInt(expr[0]) - Integer.parseInt(expr[2]);
        return Map.of("token", challenge.get("token").toString(), "answer", Integer.toString(solved));
    }

    @Test
    void captchaTokenDoesNotRevealTheAnswer() {
        for (int i = 0; i < 25; i++) {
            var solved = fetchSolvedCaptcha();
            String token = solved.get("token");
            String payload = new String(
                java.util.Base64.getUrlDecoder().decode(token.substring(0, token.indexOf('.'))),
                java.nio.charset.StandardCharsets.UTF_8);
            String[] parts = payload.split(":");
            assertThat(parts).hasSize(3);
            // Third field is a keyed tag, not the plain number, so a bot cannot read the answer from the token.
            assertThat(parts[2]).isNotEqualTo(solved.get("answer")).hasSizeGreaterThan(20);
            assertThat(payload).doesNotEndWith(":" + solved.get("answer"));
        }
    }

    private ResponseEntity<Map> postJson(Map<String, Object> payload) {
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        return rest.postForEntity("/api/public/enrollment/submissions", new HttpEntity<>(payload, headers), Map.class);
    }

    @Test
    void missingInvalidWrongAndReplayedCaptchaTokensAreRejected() {
        long before = db.queryForObject("SELECT count(*) FROM applications", Long.class);

        // 1. Missing CAPTCHA token -> 400
        var missing = postJson(basePayload());
        assertThat(missing.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(missing.getBody().get("detail").toString()).containsIgnoringCase("CAPTCHA");

        // 2. Tampered / forged CAPTCHA token -> 400
        rateLimiter.reset();
        Map<String, Object> forged = basePayload();
        forged.put("captchaToken", "forged.signature");
        forged.put("captchaAnswer", "9");
        assertThat(postJson(forged).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);

        // 3. Valid token with wrong answer -> 400
        rateLimiter.reset();
        var solved = fetchSolvedCaptcha();
        Map<String, Object> wrongAnswer = basePayload();
        wrongAnswer.put("captchaToken", solved.get("token"));
        wrongAnswer.put("captchaAnswer", "9999");
        var wrongResp = postJson(wrongAnswer);
        assertThat(wrongResp.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(wrongResp.getBody().get("detail").toString()).containsIgnoringCase("Incorrect CAPTCHA");

        assertThat(db.queryForObject("SELECT count(*) FROM applications", Long.class)).isEqualTo(before);

        // 3b. A wrong guess burns the challenge: the correct answer on the same token is refused (no brute-forcing one token).
        rateLimiter.reset();
        Map<String, Object> retrySameToken = basePayload();
        retrySameToken.put("captchaToken", solved.get("token"));
        retrySameToken.put("captchaAnswer", solved.get("answer"));
        var retryResp = postJson(retrySameToken);
        assertThat(retryResp.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(retryResp.getBody().get("detail").toString()).containsIgnoringCase("already been used");

        // 4. Valid solved token succeeds (201), then replaying the same token fails (400)
        rateLimiter.reset();
        solved = fetchSolvedCaptcha();
        Map<String, Object> valid = basePayload();
        valid.put("captchaToken", solved.get("token"));
        valid.put("captchaAnswer", solved.get("answer"));
        assertThat(postJson(valid).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        rateLimiter.reset();
        Map<String, Object> replay = basePayload();
        replay.put("captchaToken", solved.get("token"));
        replay.put("captchaAnswer", solved.get("answer"));
        var replayResp = postJson(replay);
        assertThat(replayResp.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(replayResp.getBody().get("detail").toString()).containsIgnoringCase("already been used");
    }

    @Test
    void burstSubmissionsFromOneIpAreThrottledWith429AndRetryAfterHeader() {
        // Configured burst limit in this test is 3 requests / 60s
        for (int i = 0; i < 3; i++) {
            var solved = fetchSolvedCaptcha();
            Map<String, Object> payload = basePayload();
            payload.put("captchaToken", solved.get("token"));
            payload.put("captchaAnswer", solved.get("answer"));
            var ok = postJson(payload);
            assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        }

        // 4th request in the burst must return 429 Too Many Requests with Retry-After header
        var solved = fetchSolvedCaptcha();
        Map<String, Object> fourth = basePayload();
        fourth.put("captchaToken", solved.get("token"));
        fourth.put("captchaAnswer", solved.get("answer"));
        var throttled = postJson(fourth);

        assertThat(throttled.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        String retryAfter = throttled.getHeaders().getFirst(HttpHeaders.RETRY_AFTER);
        assertThat(retryAfter).isNotNull();
        assertThat(Long.parseLong(retryAfter)).isGreaterThan(0L).isLessThanOrEqualTo(60L);
        assertThat(throttled.getBody().get("detail").toString()).containsIgnoringCase("Too many enrollment submissions");
    }
}
