package ph.edu.ici;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.web.server.ResponseStatusException;
import ph.edu.ici.enrollment.HardenedUploadValidator;
import ph.edu.ici.enrollment.UploadMalwareScanner;

import static org.assertj.core.api.Assertions.*;

/**
 * ICI2-109 security verification for public /apply enrollment uploads:
 * magic-byte validation, per-file/per-request size limits, malware scanning (built-in + ClamAV),
 * randomized storage keys, and private non-public storage.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class PublicUploadSecurityTest {
    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry r) {
        r.add("spring.datasource.url", () -> PostgresSupport.DATABASE.getJdbcUrl("postgres", "postgres"));
        r.add("spring.datasource.username", () -> "postgres");
        r.add("spring.datasource.password", () -> "");
        r.add("ici.auth.secret", () -> PostgresSupport.SECRET);
        r.add("ici.bootstrap.enabled", () -> false);
    }

    private static final AtomicInteger SEQUENCE = new AtomicInteger();
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final byte[] MINIMAL_PNG = new byte[] {
        (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52
    };
    private static final byte[] MINIMAL_JPEG = new byte[] {
        (byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, (byte) 0xFF, (byte) 0xD9
    };

    @Autowired TestRestTemplate rest;
    @Autowired JdbcTemplate db;
    @Autowired PasswordEncoder encoder;
    @Autowired ph.edu.ici.enrollment.PublicSubmissionRateLimiter rateLimiter;

    long campus;
    long term;
    long program;
    String registrarToken;

    @BeforeEach
    void fixture() {
        rateLimiter.reset();
        campus = db.queryForObject("SELECT id FROM campuses WHERE code='ILIGAN'", Long.class);
        program = db.queryForObject("SELECT id FROM programs WHERE code='STEM'", Long.class);
        long year = db.queryForObject(
            "INSERT INTO academic_years(label,starts_on,ends_on) VALUES (?,'2026-06-01','2027-04-30') RETURNING id",
            Long.class,
            "SEC-" + UUID.randomUUID().toString().substring(0, 12)
        );
        term = db.queryForObject(
            "INSERT INTO academic_terms(academic_year_id,code,name,starts_on,ends_on) VALUES (?,'S1','First semester','2026-06-01','2026-10-31') RETURNING id",
            Long.class,
            year
        );
        String username = "sec-reg-" + UUID.randomUUID();
        long actor = db.queryForObject(
            "INSERT INTO users(username,email,full_name,password_hash) VALUES (?,?,?,?) RETURNING id",
            Long.class,
            username,
            username + "@example.invalid",
            "Security Test Registrar",
            encoder.encode("Test-password-123!")
        );
        db.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) VALUES (?,'ROLE_REGISTRAR',?)", actor, campus);
        registrarToken = (String) rest.postForObject(
            "/api/auth/login",
            Map.of("username", username, "password", "Test-password-123!"),
            Map.class
        ).get("accessToken");
    }

    private Map<String, Object> validApplication() {
        Map<String, Object> input = new LinkedHashMap<>();
        input.put("campusId", campus);
        input.put("termId", term);
        input.put("programId", program);
        input.put("category", "new");
        input.put("track", "ACADEMIC");
        input.put("gradeLevel", "Grade 11");
        input.put("voucher", "REGULAR");
        input.put("firstName", "Applicant" + SEQUENCE.incrementAndGet());
        input.put("lastName", "SecurityTest");
        input.put("birthDate", LocalDate.of(2009, 3, 1).plusDays(SEQUENCE.get()).toString());
        input.put("sex", "Female");
        input.put("phone", "09170001111");
        input.put("email", "applicant@example.invalid");
        input.put("streetAddress", "10 Rizal Ave");
        input.put("province", "Lanao del Norte");
        input.put("cityMunicipality", "Iligan City");
        input.put("barangay", "Poblacion");
        input.put("guardians", List.of(Map.of(
            "fullName", "Parent Security",
            "relationship", "Mother",
            "phone", "09170002222",
            "primaryContact", true
        )));
        return input;
    }

    private byte[] validPdf() throws Exception {
        try (var pdf = new PDDocument(); var out = new ByteArrayOutputStream()) {
            pdf.addPage(new PDPage());
            pdf.save(out);
            return out.toByteArray();
        }
    }

    private HttpEntity<ByteArrayResource> filePart(String filename, byte[] bytes, MediaType contentType) {
        ByteArrayResource resource = new ByteArrayResource(bytes) {
            @Override
            public String getFilename() {
                return filename;
            }
        };
        HttpHeaders partHeaders = new HttpHeaders();
        partHeaders.setContentType(contentType);
        return new HttpEntity<>(resource, partHeaders);
    }

    private ResponseEntity<Map> postSubmission(List<String> codes, List<HttpEntity<ByteArrayResource>> fileParts) throws Exception {
        rateLimiter.reset();
        Map<String, Object> app = validApplication();
        var captcha = rest.getForObject("/api/public/enrollment/captcha", Map.class);
        String[] expr = captcha.get("prompt").toString().replace("What is ", "").replace("?", "").trim().split(" ");
        int solved = "+".equals(expr[1])
            ? Integer.parseInt(expr[0]) + Integer.parseInt(expr[2])
            : Integer.parseInt(expr[0]) - Integer.parseInt(expr[2]);
        app.put("captchaToken", captcha.get("token"));
        app.put("captchaAnswer", Integer.toString(solved));

        var parts = new LinkedMultiValueMap<String, Object>();
        parts.add("application", JSON.writeValueAsString(app));
        for (String code : codes) {
            parts.add("documentCodes", code);
        }
        for (var fp : fileParts) {
            parts.add("files", fp);
        }
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.MULTIPART_FORM_DATA);
        return rest.postForEntity("/api/public/enrollment/submissions", new HttpEntity<>(parts, headers), Map.class);
    }

    @Test
    void disguisedExecutableRenamedAsPdfIsRejectedWithoutWritingDatabaseRows() throws Exception {
        long beforeApps = db.queryForObject("SELECT count(*) FROM applications", Long.class);
        byte[] exeBytes = new byte[] { 'M', 'Z', (byte) 0x90, 0x00, 0x03, 0x00, 0x00, 0x00 };

        var response = postSubmission(
            List.of("PSA"),
            List.of(filePart("trojan.pdf", exeBytes, MediaType.APPLICATION_PDF))
        );

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(response.getBody().get("detail").toString()).containsIgnoringCase("disguised");
        assertThat(db.queryForObject("SELECT count(*) FROM applications", Long.class)).isEqualTo(beforeApps);
    }

    @Test
    void htmlScriptDisguisedAsJpgAndExtensionMismatchAreRejected() throws Exception {
        byte[] scriptBytes = "<html><script>alert(1)</script></html>".getBytes(StandardCharsets.UTF_8);
        var htmlAsJpg = postSubmission(
            List.of("PSA"),
            List.of(filePart("photo.jpg", scriptBytes, MediaType.IMAGE_JPEG))
        );
        assertThat(htmlAsJpg.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);

        // Real PNG magic bytes renamed to .pdf must be rejected
        var pngAsPdf = postSubmission(
            List.of("PSA"),
            List.of(filePart("wrong-ext.pdf", MINIMAL_PNG, MediaType.APPLICATION_PDF))
        );
        assertThat(pngAsPdf.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(pngAsPdf.getBody().get("detail").toString()).containsIgnoringCase("extension");

        // Real PDF bytes with mismatched declared Content-Type image/png must be rejected
        var wrongDeclaredType = postSubmission(
            List.of("PSA"),
            List.of(filePart("birth.pdf", validPdf(), MediaType.IMAGE_PNG))
        );
        assertThat(wrongDeclaredType.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(wrongDeclaredType.getBody().get("detail").toString()).containsIgnoringCase("media type");
    }

    @Test
    void pathTraversalFilenameIsRejected() throws Exception {
        var response = postSubmission(
            List.of("PSA"),
            List.of(filePart("../../etc/passwd.pdf", validPdf(), MediaType.APPLICATION_PDF))
        );
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(response.getBody().get("detail").toString()).containsIgnoringCase("plain filename");
    }

    @Test
    void oversizeSingleFileAndOversizeCombinedRequestAreRejectedWith413() throws Exception {
        // Single file > 2 MB (2,097,152 bytes)
        byte[] oversizeSingle = new byte[2_097_153];
        System.arraycopy("%PDF-1.7\n".getBytes(StandardCharsets.US_ASCII), 0, oversizeSingle, 0, 9);
        var singleResp = postSubmission(
            List.of("PSA"),
            List.of(filePart("huge.pdf", oversizeSingle, MediaType.APPLICATION_PDF))
        );
        assertThat(singleResp.getStatusCode()).isEqualTo(HttpStatus.PAYLOAD_TOO_LARGE);
        assertThat(singleResp.getBody().get("detail").toString()).containsIgnoringCase("2.00 MB");

        // Combined 3 x 1.9 MB = 5.7 MB > 5 MB per-request cap (within 6 MB global multipart limit)
        byte[] chunkPdf = new byte[1_900_000];
        System.arraycopy("%PDF-1.7\n".getBytes(StandardCharsets.US_ASCII), 0, chunkPdf, 0, 9);
        var combinedResp = postSubmission(
            List.of("PSA", "FORM137", "COMPLETION"),
            List.of(
                filePart("doc1.pdf", chunkPdf, MediaType.APPLICATION_PDF),
                filePart("doc2.pdf", chunkPdf, MediaType.APPLICATION_PDF),
                filePart("doc3.pdf", chunkPdf, MediaType.APPLICATION_PDF)
            )
        );
        assertThat(combinedResp.getStatusCode()).isEqualTo(HttpStatus.PAYLOAD_TOO_LARGE);
        assertThat(combinedResp.getBody().get("detail").toString()).containsIgnoringCase("per-request limit");
    }

    @Test
    void malwarePayloadsIncludingEicarAndPdfJavascriptAreRejected() throws Exception {
        long beforeApps = db.queryForObject("SELECT count(*) FROM applications", Long.class);

        byte[] eicarPdf = ("%PDF-1.4\n" +
            "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n%%EOF")
            .getBytes(StandardCharsets.ISO_8859_1);
        var eicarResp = postSubmission(
            List.of("PSA"),
            List.of(filePart("eicar.pdf", eicarPdf, MediaType.APPLICATION_PDF))
        );
        assertThat(eicarResp.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_ENTITY);
        assertThat(eicarResp.getBody().get("detail").toString()).containsIgnoringCase("malware");

        byte[] jsPdf = "%PDF-1.4\n1 0 obj << /S /JavaScript /JS (app.alert(1)) >> endobj\n%%EOF"
            .getBytes(StandardCharsets.US_ASCII);
        var jsResp = postSubmission(
            List.of("PSA"),
            List.of(filePart("scripted.pdf", jsPdf, MediaType.APPLICATION_PDF))
        );
        assertThat(jsResp.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_ENTITY);
        assertThat(db.queryForObject("SELECT count(*) FROM applications", Long.class)).isEqualTo(beforeApps);
    }

    @Test
    void validUploadsUseRandomizedUuidKeysAreUnreachableByDirectUrlAndRequireAuthToDownload() throws Exception {
        byte[] pdfBytes = validPdf();
        var response = postSubmission(
            List.of("PSA", "FORM137", "COMPLETION"),
            List.of(
                filePart("birth-cert.pdf", pdfBytes, MediaType.APPLICATION_PDF),
                filePart("report-card.png", MINIMAL_PNG, MediaType.IMAGE_PNG),
                filePart("diploma.jpg", MINIMAL_JPEG, MediaType.IMAGE_JPEG)
            )
        );

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        long appId = ((Number) response.getBody().get("id")).longValue();
        String appNumber = response.getBody().get("applicationNumber").toString();

        // Storage key must be a pure random UUID (not predictable, no appNumber, no original filename)
        String storageKey = db.queryForObject(
            "SELECT storage_key FROM application_requirements WHERE application_id=? AND requirement_code='PSA'",
            String.class,
            appId
        );
        assertThatCode(() -> UUID.fromString(storageKey)).doesNotThrowAnyException();
        assertThat(storageKey).doesNotContain(appNumber).doesNotContain("birth-cert");

        // Uploaded files must NOT be reachable via any direct/public URL
        for (String directPath : List.of(
            "/" + storageKey,
            "/uploads/" + storageKey,
            "/portal-uploads/" + appNumber + "/PSA",
            "/birth-cert.pdf",
            "/api/public/enrollment/" + storageKey
        )) {
            var probe = rest.getForEntity(directPath, byte[].class);
            assertThat(probe.getStatusCode().value()).as("Direct URL %s must not serve uploaded file", directPath)
                .isIn(401, 403, 404);
        }

        // Unauthenticated download on staff endpoint fails with 401
        String downloadUrl = "/api/applications/" + appId + "/requirements/PSA/attachment";
        assertThat(rest.getForEntity(downloadUrl, byte[].class).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);

        // Authenticated Registrar downloads exact bytes with safe download headers
        HttpHeaders authHeaders = new HttpHeaders();
        authHeaders.setBearerAuth(registrarToken);
        var download = rest.exchange(downloadUrl, HttpMethod.GET, new HttpEntity<>(authHeaders), byte[].class);
        assertThat(download.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(download.getBody()).containsExactly(pdfBytes);
        assertThat(download.getHeaders().getFirst("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(download.getHeaders().getContentDisposition().isAttachment()).isTrue();
    }

    @Test
    void clamAvInstreamProtocolAcceptsCleanAndRejectsInfectedOrUnavailable() throws Exception {
        byte[] pdfBytes = validPdf();

        // 1. Mock clamd returning FOUND -> rejected with 422
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            ExecutorService pool = Executors.newSingleThreadExecutor();
            pool.submit(() -> respondClamd(server, "stream: Win.Test.EICAR_HDB-1 FOUND\0"));
            var scanner = new UploadMalwareScanner("clamav", "127.0.0.1", server.getLocalPort(), 3000);
            assertThatThrownBy(() -> scanner.scan(pdfBytes, "application/pdf", "test.pdf"))
                .isInstanceOf(ResponseStatusException.class)
                .satisfies(ex -> assertThat(((ResponseStatusException) ex).getStatusCode())
                    .isEqualTo(HttpStatus.UNPROCESSABLE_ENTITY));
            pool.shutdownNow();
        }

        // 2. Mock clamd returning OK -> passes
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            ExecutorService pool = Executors.newSingleThreadExecutor();
            pool.submit(() -> respondClamd(server, "stream: OK\0"));
            var scanner = new UploadMalwareScanner("clamav", "127.0.0.1", server.getLocalPort(), 3000);
            assertThatCode(() -> scanner.scan(pdfBytes, "application/pdf", "test.pdf")).doesNotThrowAnyException();
            pool.shutdownNow();
        }

        // 3. Unreachable ClamAV daemon fails closed with 503
        int unusedPort;
        try (ServerSocket s = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            unusedPort = s.getLocalPort();
        }
        var unavailableScanner = new UploadMalwareScanner("clamav", "127.0.0.1", unusedPort, 1000);
        assertThatThrownBy(() -> unavailableScanner.scan(pdfBytes, "application/pdf", "test.pdf"))
            .isInstanceOf(ResponseStatusException.class)
            .satisfies(ex -> assertThat(((ResponseStatusException) ex).getStatusCode())
                .isEqualTo(HttpStatus.SERVICE_UNAVAILABLE));
    }

    @Test
    void privateDiskStorageWritesRandomizedUuidOutsideWebPath(@TempDir Path privateDir) throws Exception {
        var validator = new HardenedUploadValidator(
            new UploadMalwareScanner("builtin", "127.0.0.1", 3310, 1000),
            2_097_152,
            5_242_880,
            4,
            privateDir.toString()
        );
        MockMultipartFile file = new MockMultipartFile("files", "my-psa.pdf", "application/pdf", validPdf());
        var validated = validator.validateAll(List.of("PSA"), List.of(file), Set.of("PSA"));
        assertThat(validated).hasSize(1);
        validator.persistPrivateCopyIfConfigured(validated.getFirst());

        Path stored = privateDir.resolve(validated.getFirst().storageKey());
        assertThat(Files.exists(stored)).isTrue();
        assertThat(Files.exists(privateDir.resolve("my-psa.pdf"))).isFalse();
        assertThat(Files.readAllBytes(stored)).containsExactly(validated.getFirst().content());
    }

    private static void respondClamd(ServerSocket server, String reply) {
        try (Socket client = server.accept();
             DataInputStream in = new DataInputStream(client.getInputStream());
             OutputStream out = client.getOutputStream()) {
            // Read "zINSTREAM\0"
            byte[] cmd = new byte[10];
            in.readFully(cmd);
            while (true) {
                int len = in.readInt();
                if (len <= 0) break;
                in.skipNBytes(len);
            }
            out.write(reply.getBytes(StandardCharsets.US_ASCII));
            out.flush();
        } catch (Exception ignored) {
            // Test server closes once response is written.
        }
    }
}
