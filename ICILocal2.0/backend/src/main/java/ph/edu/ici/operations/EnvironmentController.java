package ph.edu.ici.operations;

import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** Open to everyone, so that the demo tools can ask before they send a password. */
@RestController
class EnvironmentController {
    private final EnvironmentCheck check;

    EnvironmentController(EnvironmentCheck check) {
        this.check = check;
    }

    @GetMapping("/api/public/environment")
    Map<String, String> environment() {
        return Map.of("environment", check.environment());
    }
}
