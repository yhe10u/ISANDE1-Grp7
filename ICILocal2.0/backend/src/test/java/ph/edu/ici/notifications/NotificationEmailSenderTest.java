package ph.edu.ici.notifications;

import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

/** ICI2-119 review fixes: no personal data in logs, no SMTP credentials over plain text to another machine. */
class NotificationEmailSenderTest {
    @Test void addressesAreMaskedForTheLog(){
        assertThat(NotificationEmailSender.maskAddress("nora.lim@example.org")).isEqualTo("n***@example.org");
        assertThat(NotificationEmailSender.maskAddress("not-an-address")).isEqualTo("***");
        assertThat(NotificationEmailSender.maskAddress(null)).isEqualTo("***");
    }
    @Test void credentialsNeedTlsUnlessTheRelayIsOnThisMachine(){
        assertThat(NotificationEmailSender.mayAuthenticate(true,"smtp.school.example")).isTrue();
        assertThat(NotificationEmailSender.mayAuthenticate(false,"smtp.school.example")).isFalse();
        assertThat(NotificationEmailSender.mayAuthenticate(false,"127.0.0.1")).isTrue();
        assertThat(NotificationEmailSender.mayAuthenticate(false,"localhost")).isTrue();
        assertThat(NotificationEmailSender.mayAuthenticate(false,null)).isFalse();
    }
}
