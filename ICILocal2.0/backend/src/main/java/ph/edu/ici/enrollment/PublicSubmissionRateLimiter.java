package ph.edu.ici.enrollment;

import jakarta.servlet.http.HttpServletRequest;
import java.time.Clock;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Per-IP sliding-window rate limiter for public /apply submission endpoints (ICI2-110).
 * Returns retry-after seconds when a client IP exceeds the configured burst threshold.
 */
@Component
public class PublicSubmissionRateLimiter {
    public record RateLimitResult(boolean allowed, long retryAfterSeconds, int remaining) {}

    private static final int MAX_TRACKED_IPS = 10_000;

    private final boolean enabled;
    private final int maxRequests;
    private final long windowSeconds;
    private final boolean trustForwardedFor;
    private final Clock clock;
    private final ConcurrentHashMap<String, Deque<Long>> buckets = new ConcurrentHashMap<>();

    @Autowired
    public PublicSubmissionRateLimiter(
        @Value("${ici.public-apply.rate-limit.enabled:true}") boolean enabled,
        @Value("${ici.public-apply.rate-limit.max-requests:5}") int maxRequests,
        @Value("${ici.public-apply.rate-limit.window-seconds:60}") long windowSeconds,
        @Value("${ici.public-apply.rate-limit.trust-forwarded-for:false}") boolean trustForwardedFor
    ) {
        this(enabled, maxRequests, windowSeconds, trustForwardedFor, Clock.systemUTC());
    }

    public PublicSubmissionRateLimiter(
        boolean enabled,
        int maxRequests,
        long windowSeconds,
        boolean trustForwardedFor,
        Clock clock
    ) {
        this.enabled = enabled;
        this.maxRequests = Math.max(1, maxRequests);
        this.windowSeconds = Math.max(1L, windowSeconds);
        this.trustForwardedFor = trustForwardedFor;
        this.clock = clock;
    }

    public String resolveClientIp(HttpServletRequest request) {
        if (trustForwardedFor) {
            String forwarded = request.getHeader("X-Forwarded-For");
            if (forwarded != null && !forwarded.isBlank()) {
                int comma = forwarded.indexOf(',');
                String first = (comma >= 0 ? forwarded.substring(0, comma) : forwarded).trim();
                if (!first.isBlank()) {
                    return first;
                }
            }
        }
        String remote = request.getRemoteAddr();
        return (remote == null || remote.isBlank()) ? "unknown" : remote;
    }

    public RateLimitResult tryAcquire(HttpServletRequest request) {
        return tryAcquireForKey(resolveClientIp(request));
    }

    public RateLimitResult tryAcquireForKey(String clientKey) {
        if (!enabled) {
            return new RateLimitResult(true, 0L, maxRequests);
        }
        long nowMs = clock.millis();
        long windowMs = windowSeconds * 1000L;
        long cutoffMs = nowMs - windowMs;

        if (buckets.size() >= MAX_TRACKED_IPS && !buckets.containsKey(clientKey)) {
            pruneExpired(cutoffMs);
        }

        Deque<Long> timestamps = buckets.computeIfAbsent(clientKey, k -> new ArrayDeque<>());
        synchronized (timestamps) {
            while (!timestamps.isEmpty() && timestamps.peekFirst() <= cutoffMs) {
                timestamps.pollFirst();
            }
            if (timestamps.size() >= maxRequests) {
                long oldestMs = timestamps.peekFirst();
                long retryMs = Math.max(1000L, (oldestMs + windowMs) - nowMs);
                long retrySec = (retryMs + 999L) / 1000L;
                return new RateLimitResult(false, retrySec, 0);
            }
            timestamps.addLast(nowMs);
            return new RateLimitResult(true, 0L, Math.max(0, maxRequests - timestamps.size()));
        }
    }

    public void reset() {
        buckets.clear();
    }

    private void pruneExpired(long cutoffMs) {
        buckets.entrySet().removeIf(entry -> {
            Deque<Long> q = entry.getValue();
            synchronized (q) {
                while (!q.isEmpty() && q.peekFirst() <= cutoffMs) {
                    q.pollFirst();
                }
                return q.isEmpty();
            }
        });
    }
}
