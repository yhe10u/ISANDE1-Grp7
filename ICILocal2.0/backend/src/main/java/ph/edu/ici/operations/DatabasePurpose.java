package ph.edu.ici.operations;

import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;

/** The mark in the database that says whether it holds real records or demo data. */
public final class DatabasePurpose {
    private DatabasePurpose() {}

    /** "demo", "real", or null when the database is not marked. */
    static String of(JdbcTemplate db) {
        if (!Boolean.TRUE.equals(db.queryForObject("SELECT to_regclass('database_purpose') IS NOT NULL", Boolean.class))) return null;
        return db.query("SELECT purpose FROM database_purpose", row -> row.next() ? row.getString(1) : null);
    }

    public static void refuseMismatch(JdbcTemplate db, String environment) {
        if (!List.of("demo", "real").contains(environment)) throw new StartRefused(List.of("ICI_ENVIRONMENT must be demo or real."));
        String purpose = of(db);
        if (purpose == null || purpose.equals(environment)) return;
        throw new StartRefused(List.of("real".equals(purpose)
            ? "This database holds real records, but ICI_ENVIRONMENT is demo or not set. To work with the real records, set ICI_ENVIRONMENT=real. "
                + "For a demo, point DB_URL to another database."
            : "ICI_ENVIRONMENT is real, but this database is marked for demo data. Point DB_URL to the real database. "
                + "If this is the real database and it was started once without ICI_ENVIRONMENT=real, follow \"Fix a wrong mark\" in docs/real-and-demo.md."));
    }
}
