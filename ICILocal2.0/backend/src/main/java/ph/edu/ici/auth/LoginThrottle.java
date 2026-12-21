package ph.edu.ici.auth;

import jakarta.servlet.http.HttpServletRequest;
import java.time.Clock;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Brute-force protection for staff sign-in (ICI2-123).
 *
 * Two independent guards, both counting failed attempts only:
 * - Per username (database, survives restarts): after {@code maxFailures} failures inside the window the name is locked
 *   for {@code lockMinutes}. Counters are kept for unknown names too, so a locked response never reveals whether an account exists.
 * - Per client IP (memory): a sliding window caps failures from one address so a script cannot spray many usernames.
 *
 * A successful sign-in clears the username counter. Locks expire on their own; an administrator can clear one early.
 */
@Component
public class LoginThrottle {
    public record Block(boolean blocked, long retryAfterSeconds) {
        static final Block NONE = new Block(false, 0);
    }

    private static final int MAX_TRACKED_IPS = 10_000;

    private final NamedParameterJdbcTemplate db;
    private final int maxFailures;
    private final int windowMinutes;
    private final int lockMinutes;
    private final int ipMaxFailures;
    private final long ipWindowSeconds;
    private final boolean trustForwardedFor;
    private final Clock clock;
    private final ConcurrentHashMap<String, Deque<Long>> ipFailures = new ConcurrentHashMap<>();
    private final AtomicLong lastCleanupMs = new AtomicLong();

    @Autowired
    public LoginThrottle(NamedParameterJdbcTemplate db,
        @Value("${ici.auth.lockout.max-failures:5}") int maxFailures,
        @Value("${ici.auth.lockout.window-minutes:15}") int windowMinutes,
        @Value("${ici.auth.lockout.lock-minutes:15}") int lockMinutes,
        @Value("${ici.auth.lockout.ip-max-failures:30}") int ipMaxFailures,
        @Value("${ici.auth.lockout.ip-window-minutes:15}") int ipWindowMinutes,
        @Value("${ici.auth.lockout.trust-forwarded-for:false}") boolean trustForwardedFor) {
        this(db, maxFailures, windowMinutes, lockMinutes, ipMaxFailures, ipWindowMinutes, trustForwardedFor, Clock.systemUTC());
    }

    LoginThrottle(NamedParameterJdbcTemplate db, int maxFailures, int windowMinutes, int lockMinutes, int ipMaxFailures,
        int ipWindowMinutes, boolean trustForwardedFor, Clock clock) {
        this.db = db;
        this.maxFailures = Math.max(1, maxFailures);
        this.windowMinutes = Math.max(1, windowMinutes);
        this.lockMinutes = Math.max(1, lockMinutes);
        this.ipMaxFailures = Math.max(1, ipMaxFailures);
        this.ipWindowSeconds = Math.max(1, ipWindowMinutes) * 60L;
        this.trustForwardedFor = trustForwardedFor;
        this.clock = clock;
    }

    public static String key(String username) {
        String trimmed = username == null ? "" : username.trim().toLowerCase(Locale.ROOT);
        return trimmed.length() > 100 ? trimmed.substring(0, 100) : trimmed;
    }

    public String clientIp(HttpServletRequest request) {
        if (trustForwardedFor) {
            String forwarded = request.getHeader("X-Forwarded-For");
            if (forwarded != null && !forwarded.isBlank()) {
                int comma = forwarded.indexOf(',');
                String first = (comma >= 0 ? forwarded.substring(0, comma) : forwarded).trim();
                if (!first.isBlank()) return first;
            }
        }
        String remote = request.getRemoteAddr();
        return remote == null || remote.isBlank() ? "unknown" : remote;
    }

    /** Called before any password is checked, so a blocked caller learns nothing about the credentials. */
    public Block check(String usernameKey, String ip) {
        Long accountSeconds = db.query("""
            SELECT ceil(extract(epoch FROM locked_until - clock_timestamp()))::bigint FROM login_lockouts
            WHERE username_key=:key AND locked_until > clock_timestamp()
            """, Map.of("key", usernameKey), rs -> rs.next() ? rs.getLong(1) : null);
        long ipSeconds = ipRetryAfter(ip);
        long retry = Math.max(accountSeconds == null ? 0 : accountSeconds, ipSeconds);
        return retry > 0 ? new Block(true, Math.max(1, retry)) : Block.NONE;
    }

    public void recordFailure(String usernameKey, String ip) {
        recordIpFailure(ip);
        if (usernameKey.isEmpty()) return;
        // "stale" = the previous lock has expired, or no lock exists and the counting window has ended; a stale row starts over at 1.
        String stale = "(CASE WHEN login_lockouts.locked_until IS NOT NULL THEN login_lockouts.locked_until<=clock_timestamp() "
            + "ELSE login_lockouts.window_started_at<=clock_timestamp()-make_interval(mins=>:window) END)";
        var row = db.queryForMap("""
            INSERT INTO login_lockouts(username_key,failed_count,window_started_at,last_failed_at)
            VALUES(:key,1,clock_timestamp(),clock_timestamp())
            ON CONFLICT(username_key) DO UPDATE SET
              failed_count=CASE WHEN %1$s THEN 1 ELSE login_lockouts.failed_count+1 END,
              window_started_at=CASE WHEN %1$s THEN clock_timestamp() ELSE login_lockouts.window_started_at END,
              locked_at=CASE WHEN %1$s THEN NULL ELSE login_lockouts.locked_at END,
              locked_until=CASE WHEN %1$s THEN NULL ELSE login_lockouts.locked_until END,
              last_failed_at=clock_timestamp()
            RETURNING failed_count, locked_until
            """.formatted(stale), Map.of("key", usernameKey, "window", windowMinutes));
        int count = ((Number) row.get("failed_count")).intValue();
        if (count >= maxFailures && row.get("locked_until") == null) {
            db.update("UPDATE login_lockouts SET locked_at=clock_timestamp(),locked_until=clock_timestamp()+make_interval(mins=>:lock) WHERE username_key=:key",
                Map.of("key", usernameKey, "lock", lockMinutes));
            db.update("""
                INSERT INTO audit_logs(table_name,record_id,operation,new_data,actor_id)
                VALUES('login_lockouts',:key,'LOCK',jsonb_build_object('failedCount',CAST(:count AS integer),'lockMinutes',CAST(:lock AS integer),'clientIp',CAST(:ip AS text)),NULL)
                """, Map.of("key", usernameKey, "count", count, "lock", lockMinutes, "ip", ip == null ? "unknown" : ip));
        }
        cleanupOccasionally();
    }

    public void recordSuccess(String usernameKey) {
        db.update("DELETE FROM login_lockouts WHERE username_key=:key", Map.of("key", usernameKey));
    }

    /** Administrator clears a lock (and the failure counter). Returns true when a row existed. */
    public boolean unlock(String usernameKey, long actorId) {
        var rows = db.queryForList("SELECT failed_count,locked_until IS NOT NULL AND locked_until>clock_timestamp() AS locked FROM login_lockouts WHERE username_key=:key", Map.of("key", usernameKey));
        if (rows.isEmpty()) return false;
        db.update("DELETE FROM login_lockouts WHERE username_key=:key", Map.of("key", usernameKey));
        db.update("""
            INSERT INTO audit_logs(table_name,record_id,operation,old_data,actor_id)
            VALUES('login_lockouts',:key,'UNLOCK',jsonb_build_object('failedCount',CAST(:count AS integer),'wasLocked',CAST(:locked AS boolean)),:actor)
            """, Map.of("key", usernameKey, "count", ((Number) rows.getFirst().get("failed_count")).intValue(), "locked", rows.getFirst().get("locked"), "actor", actorId));
        ipFailures.clear();
        return true;
    }

    // ---- per-IP sliding window (failures only) -----------------------------------------------------------------

    private long ipRetryAfter(String ip) {
        Deque<Long> timestamps = ipFailures.get(ip == null ? "unknown" : ip);
        if (timestamps == null) return 0;
        long nowMs = clock.millis(), cutoff = nowMs - ipWindowSeconds * 1000L;
        synchronized (timestamps) {
            while (!timestamps.isEmpty() && timestamps.peekFirst() <= cutoff) timestamps.pollFirst();
            if (timestamps.size() < ipMaxFailures) return 0;
            long retryMs = Math.max(1000L, timestamps.peekFirst() + ipWindowSeconds * 1000L - nowMs);
            return (retryMs + 999L) / 1000L;
        }
    }

    private void recordIpFailure(String ip) {
        String key = ip == null ? "unknown" : ip;
        long nowMs = clock.millis(), cutoff = nowMs - ipWindowSeconds * 1000L;
        if (ipFailures.size() >= MAX_TRACKED_IPS && !ipFailures.containsKey(key)) {
            ipFailures.entrySet().removeIf(entry -> {
                synchronized (entry.getValue()) {
                    while (!entry.getValue().isEmpty() && entry.getValue().peekFirst() <= cutoff) entry.getValue().pollFirst();
                    return entry.getValue().isEmpty();
                }
            });
        }
        Deque<Long> timestamps = ipFailures.computeIfAbsent(key, k -> new ArrayDeque<>());
        synchronized (timestamps) {
            while (!timestamps.isEmpty() && timestamps.peekFirst() <= cutoff) timestamps.pollFirst();
            timestamps.addLast(nowMs);
        }
    }

    /** Removes counters that no longer matter, at most once every ten minutes. */
    private void cleanupOccasionally() {
        long now = clock.millis(), last = lastCleanupMs.get();
        if (now - last < 600_000L || !lastCleanupMs.compareAndSet(last, now)) return;
        db.update("DELETE FROM login_lockouts WHERE last_failed_at<clock_timestamp()-interval '1 day' AND (locked_until IS NULL OR locked_until<clock_timestamp())", Map.of());
    }

    List<Map<String, Object>> lockedRows() {
        return db.queryForList("SELECT username_key,failed_count,locked_at,locked_until FROM login_lockouts WHERE locked_until>clock_timestamp() ORDER BY locked_until DESC", Map.of());
    }
}
