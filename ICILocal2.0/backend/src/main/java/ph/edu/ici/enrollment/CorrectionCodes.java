package ph.edu.ici.enrollment;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.Locale;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

/** One-time correction codes: 60 random bits, written as ABCD-EFGH-JKLM. Only the keyed hash is ever stored. */
@Component
class CorrectionCodes {
    // 32 characters. 0, O, 1 and I are left out because they are easy to misread.
    private static final String ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    private static final int LENGTH = 12;

    private final String secret;
    private final SecureRandom random = new SecureRandom();

    CorrectionCodes(@Value("${ici.auth.secret:}") String secret) {
        this.secret = secret;
    }

    /** Codes are never made or checked with a known key, so a missing secret stops both. */
    void requireSecret(String message) {
        if (secret == null || secret.isBlank()) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, message);
    }

    String create() {
        var code = new StringBuilder();
        for (int i = 0; i < LENGTH; i++) {
            if (i > 0 && i % 4 == 0) code.append('-');
            code.append(ALPHABET.charAt(random.nextInt(ALPHABET.length())));
        }
        return code.toString();
    }

    /** Spaces, dashes and small letters make no difference. */
    String hash(String typed) {
        String code = (typed == null ? "" : typed).replaceAll("[^A-Za-z0-9]", "").toUpperCase(Locale.ROOT);
        try {
            byte[] key = MessageDigest.getInstance("SHA-256").digest(("ici-application-correction:" + secret).getBytes(StandardCharsets.UTF_8));
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(code.getBytes(StandardCharsets.UTF_8)));
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException("HMAC unavailable", e);
        }
    }
}
