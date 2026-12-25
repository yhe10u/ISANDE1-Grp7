package ph.edu.ici.operations;

import java.util.ArrayList;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** Runs after the migrations and before the first request: demo data and real records must never share a database. */
@Component
public class EnvironmentCheck {
    private static final Logger LOG = LoggerFactory.getLogger(EnvironmentCheck.class);

    private final String environment;

    public EnvironmentCheck(JdbcTemplate db, Environment settings) {
        environment = settings.getProperty("ici.environment", "demo");
        DatabasePurpose.refuseMismatch(db, environment);
        // Count before looking for the mark: another instance may mark the database and add its first account in between.
        String records = records(db);
        boolean claimsRecords = !records.isEmpty() && DatabasePurpose.of(db) == null;
        if ("real".equals(environment)) {
            List<String> problems = new ArrayList<>();
            if (claimsRecords) problems.add("This database is not marked yet and already holds " + records
                + ". If they are real, follow \"Mark an existing real database\" in docs/real-and-demo.md. If they are demo data, use a new database.");
            problems.addAll(RealSettings.problems(settings, db));
            if (!problems.isEmpty()) throw new StartRefused(problems);
            RealSettings.warnings(settings).forEach(LOG::warn);
        }
        if (db.update("INSERT INTO database_purpose(purpose) VALUES (?) ON CONFLICT DO NOTHING", environment) == 1) {
            LOG.info("This database is now marked: {}", environment);
            if (claimsRecords) LOG.warn("It already held {}. If they are real, stop now and follow \"Fix a wrong mark\" in docs/real-and-demo.md.", records);
        }
        DatabasePurpose.refuseMismatch(db, environment);
    }

    public String environment() {
        return environment;
    }

    private static String records(JdbcTemplate db) {
        return db.queryForObject("SELECT CASE WHEN u + a + s > 0 THEN format('%s staff accounts, %s applications and %s students', u, a, s) ELSE '' END "
            + "FROM (SELECT (SELECT count(*) FROM users) u, (SELECT count(*) FROM applications) a, (SELECT count(*) FROM students) s) counts", String.class);
    }
}
