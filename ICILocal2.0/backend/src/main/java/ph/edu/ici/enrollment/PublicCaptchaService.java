package ph.edu.ici.enrollment;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/**
 * Server-side CAPTCHA issuance and verification for the public /apply form (ICI2-110).
 *
 * Providers:
 * - "self-hosted" (default, $0 cost, 100% on-premise): issues an HMAC-SHA256 signed,
 *   short-lived, single-use arithmetic challenge verified completely locally without
 *   third-party network dependencies or applicant telemetry sharing.
 * - "turnstile" (optional, Cloudflare Turnstile free tier): verifies client widget tokens
 *   against Cloudflare's siteverify endpoint.
 */
@Service
public class PublicCaptchaService {
    private static final String HMAC_ALG = "HmacSHA256";
    private static final String TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
    private static final int MAX_CONSUMED_NONCES = 20_000;

    private final String provider;
    private final byte[] signingKey;
    private final long ttlSeconds;
    private final String turnstileSiteKey;
    private final String turnstileSecretKey;
    private final ObjectMapper json;
    private final Clock clock;
    private final SecureRandom random = new SecureRandom();
    private final ConcurrentHashMap<String, Long> consumedNonces = new ConcurrentHashMap<>();

    @Autowired
    public PublicCaptchaService(
        @Value("${ici.public-apply.captcha.provider:self-hosted}") String provider,
        @Value("${ici.public-apply.captcha.ttl-seconds:300}") long ttlSeconds,
        @Value("${ici.public-apply.captcha.turnstile-site-key:}") String turnstileSiteKey,
        @Value("${ici.public-apply.captcha.turnstile-secret-key:}") String turnstileSecretKey,
        @Value("${ici.auth.secret}") String authSecret,
        ObjectMapper json
    ) {
        this(provider, ttlSeconds, turnstileSiteKey, turnstileSecretKey, authSecret, json, Clock.systemUTC());
    }

    public PublicCaptchaService(
        String provider,
        long ttlSeconds,
        String turnstileSiteKey,
        String turnstileSecretKey,
        String authSecret,
        ObjectMapper json,
        Clock clock
    ) {
        this.provider = provider == null ? "self-hosted" : provider.trim().toLowerCase(Locale.ROOT);
        this.ttlSeconds = Math.max(30L, ttlSeconds);
        this.turnstileSiteKey = turnstileSiteKey == null ? "" : turnstileSiteKey.trim();
        this.turnstileSecretKey = turnstileSecretKey == null ? "" : turnstileSecretKey.trim();
        this.signingKey = deriveKey(authSecret);
        this.json = json;
        this.clock = clock;
    }

    public Map<String, Object> issueChallenge() {
        if ("turnstile".equals(provider)) {
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("provider", "turnstile");
            result.put("siteKey", turnstileSiteKey);
            return result;
        }

        int left = 3 + random.nextInt(15);
        int right = 2 + random.nextInt(12);
        boolean subtract = random.nextBoolean() && left > right;
        int expected = subtract ? left - right : left + right;
        String prompt = subtract
            ? "What is " + left + " - " + right + "?"
            : "What is " + left + " + " + right + "?";

        String nonce = UUID.randomUUID().toString();
        long expiresAtEpochSec = clock.instant().getEpochSecond() + ttlSeconds;
        // The token carries only a keyed tag of the answer, never the answer itself, so decoding the token reveals nothing (ICI2-110 review).
        String payload = nonce + ":" + expiresAtEpochSec + ":" + answerTag(nonce, Integer.toString(expected));
        String encodedPayload = Base64.getUrlEncoder().withoutPadding().encodeToString(payload.getBytes(StandardCharsets.UTF_8));
        String signature = sign(encodedPayload);
        String token = encodedPayload + "." + signature;

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("provider", "self-hosted");
        result.put("prompt", prompt);
        result.put("token", token);
        result.put("expiresAt", Instant.ofEpochSecond(expiresAtEpochSec).toString());
        return result;
    }

    public void verify(String captchaToken, String captchaAnswer, String clientIp) {
        if (captchaToken == null || captchaToken.isBlank()) {
            throw new ResponseStatusException(
                HttpStatus.BAD_REQUEST,
                "Complete the CAPTCHA verification challenge before submitting."
            );
        }
        if ("turnstile".equals(provider)) {
            verifyTurnstile(captchaToken.trim(), clientIp);
            return;
        }
        verifySelfHosted(captchaToken.trim(), captchaAnswer);
    }

    private void verifySelfHosted(String token, String rawAnswer) {
        if (rawAnswer == null || rawAnswer.isBlank()) {
            throw new ResponseStatusException(
                HttpStatus.BAD_REQUEST,
                "Enter your answer to the CAPTCHA verification challenge."
            );
        }
        int dot = token.indexOf('.');
        if (dot <= 0 || dot == token.length() - 1 || token.indexOf('.', dot + 1) >= 0) {
            throw invalidChallenge();
        }
        String encodedPayload = token.substring(0, dot);
        String providedSig = token.substring(dot + 1);
        String expectedSig = sign(encodedPayload);
        if (!MessageDigest.isEqual(
            providedSig.getBytes(StandardCharsets.US_ASCII),
            expectedSig.getBytes(StandardCharsets.US_ASCII)
        )) {
            throw invalidChallenge();
        }

        String decoded;
        try {
            decoded = new String(Base64.getUrlDecoder().decode(encodedPayload), StandardCharsets.UTF_8);
        } catch (IllegalArgumentException e) {
            throw invalidChallenge();
        }
        String[] parts = decoded.split(":");
        if (parts.length != 3) {
            throw invalidChallenge();
        }

        String nonce = parts[0];
        long expSec;
        try {
            expSec = Long.parseLong(parts[1]);
        } catch (NumberFormatException e) {
            throw invalidChallenge();
        }
        long nowSec = clock.instant().getEpochSecond();
        if (expSec < nowSec) {
            throw new ResponseStatusException(
                HttpStatus.BAD_REQUEST,
                "CAPTCHA challenge expired. Request a new challenge and try again."
            );
        }

        // A challenge allows exactly one attempt: consume the nonce before checking the answer so a wrong guess cannot be retried against the same token.
        if (consumedNonces.size() >= MAX_CONSUMED_NONCES) {
            consumedNonces.entrySet().removeIf(entry -> entry.getValue() < nowSec);
        }
        if (consumedNonces.putIfAbsent(nonce, expSec) != null) {
            throw new ResponseStatusException(
                HttpStatus.BAD_REQUEST,
                "CAPTCHA challenge has already been used. Request a new challenge and try again."
            );
        }

        String expectedTag = parts[2];
        String providedTag = answerTag(nonce, rawAnswer.trim());
        if (!MessageDigest.isEqual(
            providedTag.getBytes(StandardCharsets.US_ASCII),
            expectedTag.getBytes(StandardCharsets.US_ASCII)
        )) {
            throw new ResponseStatusException(
                HttpStatus.BAD_REQUEST,
                "Incorrect CAPTCHA answer. Request a new challenge and try again."
            );
        }
    }

    private String answerTag(String nonce, String answer) {
        return sign("answer:" + nonce + ":" + answer);
    }

    private void verifyTurnstile(String token, String clientIp) {
        if (turnstileSecretKey.isBlank()) {
            throw new ResponseStatusException(
                HttpStatus.SERVICE_UNAVAILABLE,
                "CAPTCHA verification is not configured on this server."
            );
        }
        try {
            StringBuilder form = new StringBuilder();
            form.append("secret=").append(URLEncoder.encode(turnstileSecretKey, StandardCharsets.UTF_8));
            form.append("&response=").append(URLEncoder.encode(token, StandardCharsets.UTF_8));
            if (clientIp != null && !clientIp.isBlank()) {
                form.append("&remoteip=").append(URLEncoder.encode(clientIp, StandardCharsets.UTF_8));
            }
            HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
            HttpRequest request = HttpRequest.newBuilder(URI.create(TURNSTILE_VERIFY_URL))
                .timeout(Duration.ofSeconds(5))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(form.toString()))
                .build();
            HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) {
                throw new ResponseStatusException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "Unable to verify CAPTCHA right now. Try again shortly."
                );
            }
            Map<String, Object> body = json.readValue(response.body(), new TypeReference<Map<String, Object>>() {});
            if (!Boolean.TRUE.equals(body.get("success"))) {
                throw invalidChallenge();
            }
        } catch (ResponseStatusException rse) {
            throw rse;
        } catch (Exception e) {
            throw new ResponseStatusException(
                HttpStatus.SERVICE_UNAVAILABLE,
                "Unable to verify CAPTCHA right now. Try again shortly."
            );
        }
    }

    private static ResponseStatusException invalidChallenge() {
        return new ResponseStatusException(
            HttpStatus.BAD_REQUEST,
            "Invalid or expired CAPTCHA token. Request a new challenge and try again."
        );
    }

    private byte[] deriveKey(String secret) {
        try {
            String material = (secret == null || secret.isBlank()) ? "ici-local-captcha-fallback" : secret;
            return MessageDigest.getInstance("SHA-256")
                .digest(("ici-public-captcha:" + material).getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    private String sign(String value) {
        try {
            Mac mac = Mac.getInstance(HMAC_ALG);
            mac.init(new SecretKeySpec(signingKey, HMAC_ALG));
            byte[] raw = mac.doFinal(value.getBytes(StandardCharsets.UTF_8));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        } catch (Exception e) {
            throw new IllegalStateException("HMAC unavailable", e);
        }
    }
}
