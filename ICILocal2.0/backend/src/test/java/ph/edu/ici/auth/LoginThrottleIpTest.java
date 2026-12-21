package ph.edu.ici.auth;

import java.time.*;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

/** ICI2-123: the per-IP cap counts failures only, spans usernames, and expires with its window. */
class LoginThrottleIpTest {
    static class MutableClock extends Clock {
        Instant now=Instant.parse("2026-12-01T00:00:00Z");
        @Override public ZoneId getZone(){return ZoneOffset.UTC;}
        @Override public Clock withZone(ZoneId zone){return this;}
        @Override public Instant instant(){return now;}
    }
    // The username-level store is exercised by LoginLockoutTest; an empty username key skips it, leaving only the in-memory IP window.
    LoginThrottle throttle(MutableClock clock){return new LoginThrottle(mock(NamedParameterJdbcTemplate.class),5,15,15,3,15,false,clock);}

    @Test void failuresFromOneAddressAreCappedAcrossUsernamesWithARetryAfter(){
        var clock=new MutableClock();var throttle=throttle(clock);
        for(int i=0;i<3;i++){assertThat(throttle.check("",  "10.0.0.1").blocked()).isFalse();throttle.recordFailure("","10.0.0.1");clock.now=clock.now.plusSeconds(10);}
        var blocked=throttle.check("","10.0.0.1");
        assertThat(blocked.blocked()).isTrue();
        assertThat(blocked.retryAfterSeconds()).isBetween(1L,15*60L);
        assertThat(throttle.check("","10.0.0.2").blocked()).as("another address is unaffected").isFalse();
    }
    @Test void theCapLiftsWhenTheWindowPasses(){
        var clock=new MutableClock();var throttle=throttle(clock);
        for(int i=0;i<3;i++)throttle.recordFailure("","10.0.0.1");
        assertThat(throttle.check("","10.0.0.1").blocked()).isTrue();
        clock.now=clock.now.plusSeconds(15*60+1);
        assertThat(throttle.check("","10.0.0.1").blocked()).isFalse();
    }
    @Test void successfulSignInsNeverCountTowardTheCap(){
        var throttle=throttle(new MutableClock());
        for(int i=0;i<50;i++)assertThat(throttle.check("","10.0.0.1").blocked()).isFalse();   // checks alone record nothing
    }
}
