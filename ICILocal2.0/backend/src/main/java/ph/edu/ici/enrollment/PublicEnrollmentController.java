package ph.edu.ici.enrollment;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Valid;
import jakarta.validation.Validator;
import jakarta.validation.constraints.*;
import java.time.LocalDate;
import java.util.*;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import ph.edu.ici.students.StudentInput.Guardian;

/**
 * Unauthenticated prospective-student enrollment endpoints.
 * Protected by per-IP burst rate limiting (HTTP 429 + Retry-After),
 * server-verified CAPTCHA tokens, and hardened upload validation.
 */
@RestController
@RequestMapping("/api/public/enrollment")
public class PublicEnrollmentController {
    private final PublicEnrollmentService service;
    private final ApplicationCorrectionService corrections;
    private final PublicSubmissionRateLimiter rateLimiter;
    private final PublicCaptchaService captchaService;
    private final ObjectMapper json;
    private final Validator validator;

    public PublicEnrollmentController(
        PublicEnrollmentService service,
        ApplicationCorrectionService corrections,
        PublicSubmissionRateLimiter rateLimiter,
        PublicCaptchaService captchaService,
        ObjectMapper json,
        Validator validator
    ) {
        this.service = service;
        this.corrections = corrections;
        this.rateLimiter = rateLimiter;
        this.captchaService = captchaService;
        this.json = json;
        this.validator = validator;
    }

    public record PortalSubmissionInput(
        @NotNull @Positive Long campusId,
        @NotNull @Positive Long termId,
        @NotNull @Positive Long programId,
        @NotBlank @Pattern(regexp = "new|transferee|returnee|continuing") String category,
        @NotBlank @Pattern(regexp = "ACADEMIC|TVL|TVET") String track,
        @NotBlank @Size(max = 30) String gradeLevel,
        @Pattern(regexp = "QVR|ESC|ALS|REGULAR") String voucher,
        @Size(max = 20) String lrnStatus,
        @Size(max = 80) String psaBirthCertNo,
        @Pattern(regexp = "^$|^[0-9]{12}$") String lrn,
        @NotBlank @Size(max = 150) String firstName,
        @Size(max = 150) String middleName,
        @NotBlank @Size(max = 150) String lastName,
        @Size(max = 30) String extensionName,
        @NotNull @Past LocalDate birthDate,
        @NotBlank @Size(max = 30) String sex,
        @NotBlank @Size(max = 40) String phone,
        @NotBlank @Email @Size(max = 254) String email,
        Boolean indigenousPeople,
        @Size(max = 150) String indigenousGroup,
        @Size(max = 100) String motherTongue,
        @Size(max = 200) String academicHonors,
        @Size(max = 10) List<@Size(max = 60) String> learningModalities,
        @Size(max = 120) String learningModalityOther,
        @NotBlank @Size(max = 250) String streetAddress,
        @NotBlank @Size(max = 150) String province,
        @NotBlank @Size(max = 150) String cityMunicipality,
        @NotBlank @Size(max = 150) String barangay,
        @Size(max = 10) String currentlyEnrolled,
        @Size(max = 250) String previousSchool,
        @Size(max = 500) String previousSchoolAddress,
        @Size(max = 50) String previousSchoolId,
        @Size(max = 150) String referredBy,
        @NotNull @Size(min = 1, max = 10) List<@NotNull @Valid Guardian> guardians,
        @Size(max = 2048) String captchaToken,
        @Size(max = 64) String captchaAnswer
    ) {}

    @GetMapping("/reference-data")
    public Map<String, Object> referenceData() {
        return service.referenceData();
    }

    @GetMapping("/captcha")
    public Map<String, Object> captcha() {
        return captchaService.issueChallenge();
    }

    @PostMapping(value = "/submissions", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<?> submitMultipart(
        HttpServletRequest request,
        @RequestPart("application") String applicationJson,
        @RequestParam(value = "documentCodes", required = false) List<String> documentCodes,
        @RequestPart(value = "files", required = false) List<MultipartFile> files,
        @RequestParam(value = "captchaToken", required = false) String captchaTokenParam,
        @RequestParam(value = "captchaAnswer", required = false) String captchaAnswerParam
    ) {
        ResponseEntity<?> throttled = checkRateLimit(rateLimiter.resolveClientIp(request), "enrollment submissions");
        if (throttled != null) {
            return throttled;
        }

        PortalSubmissionInput input;
        try {
            input = json.readValue(applicationJson, PortalSubmissionInput.class);
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid enrollment application payload.");
        }

        String token = firstNonBlank(captchaTokenParam, input.captchaToken());
        String answer = firstNonBlank(captchaAnswerParam, input.captchaAnswer());
        captchaService.verify(token, answer, rateLimiter.resolveClientIp(request));

        Set<ConstraintViolation<PortalSubmissionInput>> violations = validator.validate(input);
        if (!violations.isEmpty()) {
            String message = violations.stream()
                .map(v -> v.getPropertyPath() + ": " + v.getMessage())
                .sorted()
                .findFirst()
                .orElse("Check the required application fields.");
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
        }
        return ResponseEntity.status(HttpStatus.CREATED).body(service.submit(input, documentCodes, files));
    }

    @PostMapping(value = "/submissions", consumes = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<?> submitJson(
        HttpServletRequest request,
        @Valid @RequestBody PortalSubmissionInput input
    ) {
        ResponseEntity<?> throttled = checkRateLimit(rateLimiter.resolveClientIp(request), "enrollment submissions");
        if (throttled != null) {
            return throttled;
        }
        captchaService.verify(input.captchaToken(), input.captchaAnswer(), rateLimiter.resolveClientIp(request));
        return ResponseEntity.status(HttpStatus.CREATED).body(service.submit(input, List.of(), List.of()));
    }

    // No rules on the code itself: a refused value would be written to the server log.
    public record OpenCorrectionInput(String applicationNumber, String code, String captchaToken, String captchaAnswer) {}
    public record SendCorrectionInput(String applicationNumber, String code, PortalSubmissionInput details) {}

    /** POST, so that the code is never part of an address. */
    @PostMapping(value = "/corrections/open", consumes = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<?> openCorrection(HttpServletRequest request, @RequestBody OpenCorrectionInput input) {
        ResponseEntity<?> throttled = checkCorrectionLimit(request);
        if (throttled != null) {
            return throttled;
        }
        captchaService.verify(input.captchaToken(), input.captchaAnswer(), rateLimiter.resolveClientIp(request));
        return ResponseEntity.ok(corrections.open(input.applicationNumber(), input.code()));
    }

    @PostMapping(value = "/corrections/submit", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<?> submitCorrection(
        HttpServletRequest request,
        @RequestPart("correction") String correctionJson,
        @RequestParam(value = "documentCodes", required = false) List<String> documentCodes,
        @RequestPart(value = "files", required = false) List<MultipartFile> files
    ) {
        ResponseEntity<?> throttled = checkCorrectionLimit(request);
        if (throttled != null) {
            return throttled;
        }
        SendCorrectionInput input;
        try {
            input = json.readValue(correctionJson, SendCorrectionInput.class);
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "The correction could not be read. Check your answers and try again.");
        }
        return ResponseEntity.ok(corrections.submit(input.applicationNumber(), input.code(), input.details(), documentCodes, files));
    }

    /** Counted apart from new applications, so that wrong codes do not use up a family's chances to apply. */
    private ResponseEntity<?> checkCorrectionLimit(HttpServletRequest request) {
        return checkRateLimit("correction:" + rateLimiter.resolveClientIp(request), "correction requests");
    }

    private ResponseEntity<?> checkRateLimit(String key, String what) {
        var result = rateLimiter.tryAcquireForKey(key);
        if (result.allowed()) {
            return null;
        }
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(
            HttpStatus.TOO_MANY_REQUESTS,
            "Too many " + what + " from your network. Please wait "
                + result.retryAfterSeconds()
                + " second(s) and try again."
        );
        problem.setTitle("Too Many Requests");
        return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
            .header(HttpHeaders.RETRY_AFTER, Long.toString(result.retryAfterSeconds()))
            .contentType(MediaType.APPLICATION_PROBLEM_JSON)
            .body(problem);
    }

    private static String firstNonBlank(String a, String b) {
        if (a != null && !a.isBlank()) return a;
        if (b != null && !b.isBlank()) return b;
        return null;
    }
}
