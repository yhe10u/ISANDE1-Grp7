package ph.edu.ici.operations;

import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.test.system.*;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.mock.env.MockEnvironment;
import ph.edu.ici.*;
import static org.assertj.core.api.Assertions.*;

@ExtendWith(OutputCaptureExtension.class)
class RealOrDemoTest {
    static final String KEY = randomKey();
    static final JdbcTemplate SERVER = new JdbcTemplate(new DriverManagerDataSource(PostgresSupport.DATABASE.getJdbcUrl("postgres", "postgres"), "postgres", ""));
    static JdbcTemplate shared;   // a new database of an ordinary account; the settings tests only read it

    static String randomKey() {
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        return Base64.getEncoder().encodeToString(key);
    }

    /** As docs/real-and-demo.md says to make one: owned by an account that is not an administrator. */
    static String newDatabase() {
        String name = "purpose_" + UUID.randomUUID().toString().replace("-", "");
        SERVER.execute("CREATE ROLE " + name + " LOGIN");
        SERVER.execute("CREATE DATABASE " + name + " OWNER " + name + " TEMPLATE template0 ENCODING 'UTF8'");
        SERVER.execute("REVOKE CONNECT ON DATABASE " + name + " FROM PUBLIC");
        return name;
    }

    static JdbcTemplate connect(String name) {
        return new JdbcTemplate(new DriverManagerDataSource(PostgresSupport.DATABASE.getJdbcUrl(name, name), name, ""));
    }

    static JdbcTemplate migrated() {
        JdbcTemplate db = connect(newDatabase());
        Flyway.configure().dataSource(db.getDataSource()).load().migrate();
        return db;
    }

    static void addAccount(JdbcTemplate db) {
        db.update("INSERT INTO users(username,email,full_name,password_hash) VALUES ('first','first@example.invalid','First account','hash')");
    }

    static MockEnvironment demo() {
        return new MockEnvironment().withProperty("ici.environment", "demo");
    }

    static MockEnvironment real() {
        return new MockEnvironment().withProperty("ici.environment", "real").withProperty("ici.auth.secret", KEY)
            .withProperty("spring.datasource.url", "jdbc:postgresql://localhost:5432/ici_real").withProperty("server.address", "127.0.0.1");
    }

    @BeforeAll static void prepare() {
        shared = migrated();
    }

    // ---- the mark ----

    @Test void theFirstStartMarksTheDatabaseAndLaterStartsKeepIt() {
        for (var settings : List.of(demo(), real())) {
            var db = migrated();
            assertThat(DatabasePurpose.of(db)).isNull();
            String environment = new EnvironmentCheck(db, settings).environment();
            assertThat(DatabasePurpose.of(db)).isEqualTo(environment);
            addAccount(db);   // from now on it holds records, and must still start
            new EnvironmentCheck(db, settings);
            assertThat(db.queryForObject("SELECT count(*) FROM database_purpose", Integer.class)).isEqualTo(1);
        }
    }

    @Test void withoutTheVariableItIsDemo() {
        var db = migrated();
        assertThat(new EnvironmentCheck(db, new MockEnvironment()).environment()).isEqualTo("demo");
        assertThat(DatabasePurpose.of(db)).isEqualTo("demo");
    }

    @ParameterizedTest @ValueSource(strings = {"", "Real", "production", "demo "})
    void anyOtherValueStopsTheStartAndMarksNothing(String value) {
        assertThatThrownBy(() -> new EnvironmentCheck(shared, demo().withProperty("ici.environment", value)))
            .isInstanceOf(StartRefused.class).hasMessageContaining("ICI_ENVIRONMENT must be demo or real");
        assertThat(DatabasePurpose.of(shared)).isNull();
    }

    @Test void aRealDatabaseNeverBecomesDemoWhenTheVariableIsForgotten() {
        var db = migrated();
        new EnvironmentCheck(db, real());
        assertThatThrownBy(() -> new EnvironmentCheck(db, new MockEnvironment())).isInstanceOf(StartRefused.class)
            .hasMessageContaining("holds real records").hasMessageContaining("set ICI_ENVIRONMENT=real");
        assertThat(DatabasePurpose.of(db)).isEqualTo("real");
    }

    @Test void aDemoDatabaseRefusesRealAndTheDocumentedCommandCorrectsAWrongMark() {
        var db = migrated();
        new EnvironmentCheck(db, demo());
        addAccount(db);
        assertThatThrownBy(() -> new EnvironmentCheck(db, real())).isInstanceOf(StartRefused.class)
            .hasMessageContaining("marked for demo data").hasMessageContaining("Fix a wrong mark");
        assertThat(DatabasePurpose.of(db)).isEqualTo("demo");
        markAsReal(db);
        new EnvironmentCheck(db, real());
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='database_purpose' AND old_data->>'purpose'='demo' AND new_data->>'purpose'='real'",
            Integer.class)).isEqualTo(1);
    }

    @Test void anUnmarkedDatabaseWithRecordsIsNotTakenForRealSilently() {
        var db = migrated();
        addAccount(db);
        assertThatThrownBy(() -> new EnvironmentCheck(db, real())).isInstanceOf(StartRefused.class)
            .hasMessageContaining("1 staff accounts, 0 applications and 0 students").hasMessageContaining("Mark an existing real database");
        assertThat(DatabasePurpose.of(db)).isNull();
        markAsReal(db);
        new EnvironmentCheck(db, real());
    }

    @Test void anUnmarkedDatabaseWithRecordsBecomesDemoWithAWarning(CapturedOutput output) {
        var db = migrated();
        addAccount(db);
        new EnvironmentCheck(db, demo());
        assertThat(DatabasePurpose.of(db)).isEqualTo("demo");
        assertThat(output).contains("It already held 1 staff accounts").contains("Fix a wrong mark");
    }

    /** The command in docs/real-and-demo.md, so that a change of the table cannot leave the guide behind. */
    static void markAsReal(JdbcTemplate db) {
        try {
            var command = java.util.regex.Pattern.compile("INSERT INTO database_purpose[^;]+;").matcher(Files.readString(Path.of("../../docs/real-and-demo.md")));
            assertThat(command.find()).isTrue();
            db.execute(command.group());
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
        assertThat(DatabasePurpose.of(db)).isEqualTo("real");
    }

    @Test void theDatabaseHoldsOneMarkOnly() {
        var db = migrated();
        new EnvironmentCheck(db, demo());
        assertThatThrownBy(() -> db.update("INSERT INTO database_purpose(only_row,purpose) VALUES (false,'real')")).hasMessageContaining("check");
        assertThatThrownBy(() -> db.update("UPDATE database_purpose SET purpose='test'")).hasMessageContaining("check");
    }

    @RepeatedTest(5) void twoStartsTogetherAgreeOnOneMark() throws Exception {
        var db = migrated();
        assertThat(startTogether(db, real(), real())).containsOnlyNulls();
        assertThat(DatabasePurpose.of(db)).isEqualTo("real");

        var disputed = migrated();
        var refused = startTogether(disputed, demo(), real());
        String mark = DatabasePurpose.of(disputed);
        assertThat(refused.get(0) == null).isEqualTo("demo".equals(mark));
        assertThat(refused.get(1) == null).isEqualTo("real".equals(mark));
        assertThat(refused).filteredOn(Objects::nonNull).singleElement().isInstanceOf(StartRefused.class);
    }

    static List<Throwable> startTogether(JdbcTemplate db, MockEnvironment... settings) throws Exception {
        var gate = new CyclicBarrier(settings.length);
        var pool = Executors.newFixedThreadPool(settings.length);
        try {
            var starts = new ArrayList<Future<Throwable>>();
            for (var one : settings) starts.add(pool.submit(() -> {
                gate.await();
                return catchThrowable(() -> new EnvironmentCheck(db, one));
            }));
            var results = new ArrayList<Throwable>();
            for (var start : starts) results.add(start.get(30, TimeUnit.SECONDS));
            return results;
        } finally {
            pool.shutdownNow();
        }
    }

    // ---- the settings for real records ----

    static List<String> problems(String name, String value) {
        return RealSettings.problems(real().withProperty(name, value), shared);
    }

    @Test void goodSettingsHaveNoProblems() {
        assertThat(RealSettings.problems(real(), shared)).isEmpty();
    }

    static List<String> badKeys() {
        return List.of(PostgresSupport.SECRET, "replace-with-a-generated-base64-key", "", Base64.getEncoder().encodeToString(new byte[31]),
            Base64.getEncoder().encodeToString("please-change-this-key-before-you-go-live".getBytes()),
            // Letters and digits are valid Base64 too, so these decode to unreadable bytes.
            "changeme".repeat(6), "secret".repeat(8), "thisIsAnExampleSecretKeyPleaseChangeItBeforeProduction00", "correcthorsebatterystaplecorrecthorsebatterystar",
            Base64.getEncoder().encodeToString(new byte[32]));
    }

    @ParameterizedTest @MethodSource("badKeys")
    void aPublishedTypedOrShortKeyIsRefusedWithoutPrintingIt(String key) {
        assertThat(problems("ici.auth.secret", key)).singleElement().asString().startsWith("JWT_SECRET");
        if (!key.isEmpty()) assertThat(problems("ici.auth.secret", key).toString()).doesNotContain(key);
    }

    @Test void theExampleDatabasePasswordIsRefused() throws Exception {
        String example = Files.readAllLines(Path.of("../../.env.example")).stream().filter(line -> line.startsWith("DB_PASSWORD=")).findFirst().orElseThrow().substring(12);
        assertThat(problems("spring.datasource.password", example)).singleElement().asString().startsWith("DB_PASSWORD").doesNotContain(example);
    }

    @Test void aSuperuserIsRefused() {
        assertThat(RealSettings.problems(real(), SERVER)).singleElement().asString().startsWith("DB_USER");
    }

    @Test void anAccountThatMayActAsASuperuserIsRefused() {
        String account = newDatabase();
        assertThat(RealSettings.problems(real(), connect(account))).isEmpty();
        SERVER.execute("GRANT postgres TO " + account);
        assertThat(RealSettings.problems(real(), connect(account))).singleElement().asString().startsWith("DB_USER");
    }

    @ParameterizedTest @CsvSource({
        "jdbc:postgresql://db.example.edu:5432/ici_real, false",
        "jdbc:postgresql://db.example.edu/ici_real?sslmode=prefer, false",
        "'jdbc:postgresql://localhost,db.example.edu/ici_real', false",
        "jdbc:postgresql://db.example.edu/ici_real?connectTimeout=5&sslmode=verify-full, true",
        "jdbc:postgresql://db.example.edu/ici_real?sslmode=require&connectTimeout=5, true",
        "jdbc:postgresql://db.example.edu/ici_real?ssl=true, true",
        "jdbc:postgresql://db.example.edu/ici_real?ssl=false, false",
        "jdbc:postgresql://db.example.edu/ici_real?ssl=true&sslmode=prefer, false",
        "jdbc:postgresql://127.0.0.1:5433/ici_real, true",
        "jdbc:postgresql://[::1]:5433/ici_real, true",
        "jdbc:postgresql:ici_real, true"})
    void aDatabaseOnAnotherComputerNeedsEncryption(String url, boolean allowed) {
        assertThat(problems("spring.datasource.url", url)).hasSize(allowed ? 0 : 1).allMatch(problem -> problem.contains("sslmode=verify-full"));
    }

    @Test void theFirstAdministratorSwitchIsForAnEmptyDatabaseOnly() {
        assertThat(problems("ici.bootstrap.enabled", "true")).isEmpty();
        var db = migrated();
        addAccount(db);
        assertThat(RealSettings.problems(real().withProperty("ici.bootstrap.enabled", "true"), db)).singleElement().asString().startsWith("BOOTSTRAP_ADMIN_ENABLED");
    }

    @Test void mailToAnotherComputerNeedsStarttls() {
        var settings = real().withProperty("ici.notifications.email.mode", " SMTP ").withProperty("ici.notifications.email.smtp-host", "mail.example.edu");
        assertThat(RealSettings.problems(settings, shared)).singleElement().asString().contains("SMTP_STARTTLS=true");
        assertThat(RealSettings.problems(settings.withProperty("ici.notifications.email.starttls", "true"), shared)).isEmpty();
        assertThat(problems("ici.notifications.email.mode", "smtp")).as("a relay on this computer").isEmpty();
    }

    @Test void protectionOfTheOnlineFormMustStayOn() {
        assertThat(problems("ici.public-upload.malware-scan.mode", "disabled")).singleElement().asString().startsWith("UPLOAD_MALWARE_SCAN_MODE");
        assertThat(problems("ici.public-apply.rate-limit.enabled", "false")).singleElement().asString().startsWith("PUBLIC_APPLY_RATE_LIMIT_ENABLED");
    }

    @Test void theUploadFolderMustExistBePrivateAndLast() throws Exception {
        // Not in target: the project itself may be in a temporary folder, as in scripts/local/ci.py.
        Path folder = Files.createTempDirectory(Path.of(System.getProperty("user.home")), ".ici-uploads-test");
        try {
            checkUploadFolder(folder);
        } finally {
            Files.delete(folder);
        }
    }

    private void checkUploadFolder(Path folder) throws Exception {
        String name = "ici.public-upload.storage-dir";
        assertThat(problems(name, "")).isEmpty();
        assertThat(problems(name, "uploads")).singleElement().asString().contains("full path");
        assertThat(problems(name, folder.resolve("missing").toString())).singleElement().asString().contains("not an existing folder");
        assertThat(problems(name, Files.createTempDirectory("uploads").toString())).singleElement().asString().contains("temporary folder");
        Assumptions.assumeTrue(folder.getFileSystem().supportedFileAttributeViews().contains("posix"));
        Files.setPosixFilePermissions(folder, PosixFilePermissions.fromString("rwx------"));
        assertThat(problems(name, folder.toString())).isEmpty();
        Files.setPosixFilePermissions(folder, PosixFilePermissions.fromString("rwxr-x---"));
        assertThat(problems(name, folder.toString())).singleElement().asString().contains("chmod 700");
        Files.setPosixFilePermissions(folder, PosixFilePermissions.fromString("r-x------"));
        assertThat(problems(name, folder.toString())).singleElement().asString().contains("cannot be written");
    }

    @Test void whatIsOnlyIncompleteIsAWarning() {
        assertThat(RealSettings.warnings(real())).hasSize(3).anyMatch(line -> line.startsWith("NOTIFICATIONS_EMAIL_MODE"))
            .anyMatch(line -> line.startsWith("UPLOAD_MALWARE_SCAN_MODE")).anyMatch(line -> line.startsWith("LOGIN_TRUST_FORWARDED_FOR"));
        var complete = real().withProperty("ici.notifications.email.mode", "smtp").withProperty("ici.public-upload.malware-scan.mode", "clamav")
            .withProperty("ici.auth.lockout.trust-forwarded-for", "true").withProperty("ici.public-apply.rate-limit.trust-forwarded-for", "true");
        assertThat(RealSettings.warnings(complete)).isEmpty();
        assertThat(RealSettings.warnings(complete.withProperty("server.address", "0.0.0.0"))).singleElement().asString().startsWith("SERVER_ADDRESS");
        assertThat(RealSettings.warnings(complete.withProperty("server.address", "127.0.0.1").withProperty("ici.public-apply.captcha.provider", "turnstile")))
            .singleElement().asString().startsWith("PUBLIC_APPLY_TURNSTILE_SECRET_KEY");
    }

    @Test void demoIgnoresTheSettingsRules() {
        var db = migrated();
        var unsafe = demo().withProperty("ici.auth.secret", PostgresSupport.SECRET).withProperty("ici.public-upload.malware-scan.mode", "disabled")
            .withProperty("ici.public-upload.storage-dir", "/nowhere").withProperty("spring.datasource.url", "jdbc:postgresql://db.example.edu/ici");
        assertThatCode(() -> new EnvironmentCheck(db, unsafe)).doesNotThrowAnyException();
    }

    // ---- the whole application ----

    static ConfigurableApplicationContext start(String database, String... settings) {
        var arguments = new ArrayList<>(List.of("--server.port=0", "--spring.datasource.username=" + database, "--spring.datasource.password=",
            "--spring.datasource.url=" + PostgresSupport.DATABASE.getJdbcUrl(database, database), "--spring.datasource.hikari.maximum-pool-size=2"));
        arguments.addAll(List.of(settings));
        return new SpringApplicationBuilder(IciLocalApplication.class).run(arguments.toArray(String[]::new));
    }

    @Test void theApplicationStartsForRealAndSaysSo(CapturedOutput output) {
        String database = newDatabase();
        try (var application = start(database, "--ici.environment=real", "--ici.auth.secret=" + KEY)) {
            var answer = new TestRestTemplate().getForObject("http://127.0.0.1:" + application.getEnvironment().getProperty("local.server.port") + "/api/public/environment", Map.class);
            assertThat(answer).isEqualTo(Map.of("environment", "real"));
            assertThat(output).contains("NOTIFICATIONS_EMAIL_MODE is not smtp");
        }
        assertThat(DatabasePurpose.of(connect(database))).isEqualTo("real");
    }

    @Test void oneListNamesEveryProblemAndNothingIsMarked(CapturedOutput output) {
        String database = newDatabase(), key = "replace-with-a-generated-base64-key";
        assertThatThrownBy(() -> start(database, "--ici.environment=real", "--ici.auth.secret=" + key, "--ici.public-upload.malware-scan.mode=disabled",
            "--ici.public-apply.rate-limit.enabled=false")).hasRootCauseInstanceOf(StartRefused.class);
        assertThat(output).contains("APPLICATION FAILED TO START").contains("- JWT_SECRET").contains("- UPLOAD_MALWARE_SCAN_MODE")
            .contains("- PUBLIC_APPLY_RATE_LIMIT_ENABLED").contains("docs/real-and-demo.md").doesNotContain(key);
        assertThat(DatabasePurpose.of(connect(database))).isNull();
    }

    @Test void aDemoStartDoesNotUpgradeTheRealDatabase() {
        String database = newDatabase();
        var db = connect(database);
        Flyway.configure().dataSource(db.getDataSource()).load().migrate();
        new EnvironmentCheck(db, real());
        String newest = db.queryForObject("SELECT version FROM flyway_schema_history ORDER BY installed_rank DESC LIMIT 1", String.class);
        assertThat(db.update("DELETE FROM flyway_schema_history WHERE version=?", newest)).isOne();   // as if this release brought a migration the database lacks
        assertThatThrownBy(() -> start(database, "--ici.auth.secret=" + KEY)).hasRootCauseInstanceOf(StartRefused.class);
        assertThat(db.queryForObject("SELECT count(*) FROM flyway_schema_history WHERE version=?", Integer.class, newest)).isZero();
    }
}
