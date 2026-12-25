package ph.edu.ici.operations;

import io.jsonwebtoken.io.Decoders;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.IntStream;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import ph.edu.ici.notifications.NotificationEmailSender;

/** The settings that matter once real records are in the database. Messages name a setting, never its value. */
final class RealSettings {
    private static final Pattern DATABASE_HOSTS = Pattern.compile("^jdbc:postgresql://([^/?]+)");
    // For the driver, ssl=true without an sslmode means verify-full.
    private static final Pattern ENCRYPTED = Pattern.compile("[?&]sslmode=(require|verify-ca|verify-full)(&|$)|^(?!.*[?&]sslmode=).*[?&]ssl=true(&|$)");
    private static final Pattern TYPED = Pattern.compile("[a-z]+|(?i:.*(change|example|password|replace|secret).*)");

    private RealSettings() {}

    /** Unsafe: the application must not start. */
    static List<String> problems(Environment settings, JdbcTemplate db) {
        List<String> problems = new ArrayList<>();
        if (!isRandomKey(settings.getProperty("ici.auth.secret", "")))
            problems.add("JWT_SECRET looks typed or copied from an example, or is shorter than 32 bytes. Make one for this database only: openssl rand -base64 32");
        if (settings.getProperty("spring.datasource.password", "").startsWith("replace-with-"))
            problems.add("DB_PASSWORD is the example from .env.example. Choose another password for the database account.");
        if (Boolean.TRUE.equals(db.queryForObject("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolsuper AND pg_has_role(current_user, oid, 'MEMBER'))", Boolean.class)))
            problems.add("DB_USER is a database administrator (superuser) or may act as one. Use an ordinary account.");
        if (!databaseIsLocalOrEncrypted(settings.getProperty("spring.datasource.url", "")))
            problems.add("The database is on another computer and DB_URL does not require encryption. Add sslmode=verify-full to DB_URL, or at least sslmode=require if the server has no certificate that can be checked.");
        if ("true".equalsIgnoreCase(settings.getProperty("ici.bootstrap.enabled"))
            && Boolean.TRUE.equals(db.queryForObject("SELECT EXISTS(SELECT 1 FROM users)", Boolean.class)))
            problems.add("BOOTSTRAP_ADMIN_ENABLED is still true, but there are staff accounts already. Set it to false and remove BOOTSTRAP_ADMIN_PASSWORD.");
        if ("smtp".equals(mode(settings, "ici.notifications.email.mode", "log"))
            && !NotificationEmailSender.mayAuthenticate(settings.getProperty("ici.notifications.email.starttls", Boolean.class, false),
                settings.getProperty("ici.notifications.email.smtp-host", "127.0.0.1")))
            problems.add("E-mail goes to another computer without encryption. Set SMTP_STARTTLS=true.");
        if ("disabled".equals(mode(settings, "ici.public-upload.malware-scan.mode", "builtin")))
            problems.add("UPLOAD_MALWARE_SCAN_MODE is disabled. Set it to clamav.");
        if (!settings.getProperty("ici.public-apply.rate-limit.enabled", Boolean.class, true))
            problems.add("PUBLIC_APPLY_RATE_LIMIT_ENABLED is false. Set it to true.");
        String uploads = uploadFolderProblem(settings.getProperty("ici.public-upload.storage-dir", "").trim());
        if (uploads != null) problems.add("PUBLIC_UPLOAD_STORAGE_DIR " + uploads);
        return problems;
    }

    /** Incomplete, but safe: only a line in the log. */
    static List<String> warnings(Environment settings) {
        List<String> warnings = new ArrayList<>();
        if (!"smtp".equals(mode(settings, "ici.notifications.email.mode", "log")))
            warnings.add("NOTIFICATIONS_EMAIL_MODE is not smtp, so nobody receives e-mail.");
        if (!"clamav".equals(mode(settings, "ici.public-upload.malware-scan.mode", "builtin")))
            warnings.add("UPLOAD_MALWARE_SCAN_MODE is not clamav, so uploads get only the built-in check.");
        if ("turnstile".equals(mode(settings, "ici.public-apply.captcha.provider", "self-hosted"))
            && settings.getProperty("ici.public-apply.captcha.turnstile-secret-key", "").isBlank())
            warnings.add("PUBLIC_APPLY_TURNSTILE_SECRET_KEY is missing, so every online application is refused.");
        if (!settings.getProperty("ici.auth.lockout.trust-forwarded-for", Boolean.class, false)
            || !settings.getProperty("ici.public-apply.rate-limit.trust-forwarded-for", Boolean.class, false))
            warnings.add("LOGIN_TRUST_FORWARDED_FOR or PUBLIC_APPLY_TRUST_FORWARDED_FOR is false, so all visitors behind the reverse proxy share one limit. "
                + "See docs/tls-and-reverse-proxy.md.");
        if (!isLocal(settings.getProperty("server.address", "")))
            warnings.add("SERVER_ADDRESS lets other computers connect without the reverse proxy. See docs/tls-and-reverse-proxy.md.");
        return warnings;
    }

    private static String mode(Environment settings, String name, String standard) {
        return settings.getProperty(name, standard).trim().toLowerCase(Locale.ROOT);
    }

    /**
     * Readable text is an example or a password, never a generated key. The published key of the disposable test launcher is text too.
     * Typed letters and digits are also valid Base64. A random key of 32 bytes has about 30 different byte values.
     */
    private static boolean isRandomKey(String secret) {
        try {
            byte[] key = Decoders.BASE64.decode(secret);
            return key.length >= 32 && !TYPED.matcher(secret).matches() && IntStream.range(0, key.length).map(i -> key[i]).distinct().count() >= 20
                && !IntStream.range(0, key.length).allMatch(i -> key[i] >= ' ' && key[i] <= '~');
        } catch (RuntimeException notBase64) {
            return false;
        }
    }

    private static boolean databaseIsLocalOrEncrypted(String url) {
        Matcher hosts = DATABASE_HOSTS.matcher(url);
        if (!hosts.find() || ENCRYPTED.matcher(url).find()) return true;   // without a host the driver uses this computer
        for (String host : hosts.group(1).split(",")) if (!isLocal(host.replaceFirst(":\\d+$", ""))) return false;
        return true;
    }

    private static boolean isLocal(String host) {
        return NotificationEmailSender.mayAuthenticate(false, host);
    }

    /** The folder is optional: the database always keeps the uploads. */
    private static String uploadFolderProblem(String setting) {
        if (setting.isEmpty()) return null;
        try {
            Path folder = Path.of(setting);
            if (!folder.isAbsolute()) return "depends on where the application is started. Use the full path.";
            if (!Files.isDirectory(folder)) return "is not an existing folder. Create it, or connect its drive.";
            folder = folder.toRealPath();
            for (String temporary : List.of(System.getProperty("java.io.tmpdir"), "/tmp", "/var/tmp", "/dev/shm")) {
                Path place = Path.of(temporary);
                if (Files.isDirectory(place) && folder.startsWith(place.toRealPath())) return "is in a temporary folder that the computer empties. Use another folder.";
            }
            if (!Files.isWritable(folder)) return "cannot be written by the account that runs the application.";
            if (folder.getFileSystem().supportedFileAttributeViews().contains("posix")
                && !PosixFilePermissions.fromString("rwx------").containsAll(Files.getPosixFilePermissions(folder)))
                return "can be opened by other accounts on this computer. Run chmod 700 on it.";
            return null;
        } catch (IOException | RuntimeException unusable) {
            return "cannot be used. Check the path.";
        }
    }
}
