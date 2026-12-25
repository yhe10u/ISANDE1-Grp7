package ph.edu.ici.operations;

import java.util.List;

/** Stops the start. The message lists every problem found, never a secret. */
public class StartRefused extends RuntimeException {
    public StartRefused(List<String> problems) {
        super("ICI Local did not start:\n- " + String.join("\n- ", problems));
    }
}
