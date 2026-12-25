package ph.edu.ici.enrollment;

import java.util.HashSet;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import static org.assertj.core.api.Assertions.*;

class CorrectionCodesTest {
    @Test void codesAreEasyToReadAndNeverRepeat() {
        var codes = new CorrectionCodes("a-secret");
        var seen = new HashSet<String>();
        for (int i = 0; i < 2000; i++) {
            String code = codes.create();
            assertThat(code).matches("[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}");
            assertThat(seen.add(code)).isTrue();
        }
    }

    @Test void theHashIgnoresHowTheCodeWasTypedAndNeedsTheServerSecret() {
        var codes = new CorrectionCodes("a-secret");
        String hash = codes.hash("ABCD-EFGH-JKLM");
        assertThat(hash).hasSize(64).isEqualTo(codes.hash(" abcd efghjklm ")).isNotEqualTo(codes.hash("ABCD-EFGH-JKLN"));
        assertThat(hash).isNotEqualTo(new CorrectionCodes("another-secret").hash("ABCD-EFGH-JKLM"));
    }

    @Test void aMissingSecretStopsCodesInsteadOfUsingAKnownKey() {
        for (String secret : new String[] {null, "", "  "})
            assertThatThrownBy(() -> new CorrectionCodes(secret).requireSecret("JWT_SECRET is missing."))
                .isInstanceOfSatisfying(ResponseStatusException.class, e -> assertThat(e.getStatusCode().value()).isEqualTo(503));
        assertThatCode(() -> new CorrectionCodes("a-secret").requireSecret("")).doesNotThrowAnyException();
    }
}
