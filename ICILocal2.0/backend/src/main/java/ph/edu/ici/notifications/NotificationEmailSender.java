package ph.edu.ici.notifications;

import java.io.*;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Locale;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * On-premise-ready email delivery for ICI Local notifications (ICI2-119 / B10).
 *
 * Modes:
 * - {@code log} (default): records and logs outbound notification emails without external network calls.
 * - {@code smtp}: sends RFC-5321 plain-text emails through a configured campus SMTP relay (with optional STARTTLS + AUTH LOGIN).
 * - {@code disabled}: skips email dispatch while still creating in-app notifications.
 */
@Component
public class NotificationEmailSender {
    public record DeliveryResult(String status, String error) {}

    private static final Logger LOG = LoggerFactory.getLogger(NotificationEmailSender.class);

    private final String mode;
    private final String smtpHost;
    private final int smtpPort;
    private final String smtpUsername;
    private final String smtpPassword;
    private final String fromAddress;
    private final boolean startTls;
    private final int timeoutMs;

    public NotificationEmailSender(
        @Value("${ici.notifications.email.mode:log}") String mode,
        @Value("${ici.notifications.email.smtp-host:127.0.0.1}") String smtpHost,
        @Value("${ici.notifications.email.smtp-port:25}") int smtpPort,
        @Value("${ici.notifications.email.smtp-username:}") String smtpUsername,
        @Value("${ici.notifications.email.smtp-password:}") String smtpPassword,
        @Value("${ici.notifications.email.from:noreply@ici.edu.ph}") String fromAddress,
        @Value("${ici.notifications.email.starttls:false}") boolean startTls,
        @Value("${ici.notifications.email.timeout-ms:5000}") int timeoutMs
    ) {
        this.mode = mode == null ? "log" : mode.trim().toLowerCase(Locale.ROOT);
        this.smtpHost = smtpHost == null ? "127.0.0.1" : smtpHost.trim();
        this.smtpPort = smtpPort;
        this.smtpUsername = smtpUsername == null ? "" : smtpUsername.trim();
        this.smtpPassword = smtpPassword == null ? "" : smtpPassword;
        this.fromAddress = fromAddress == null || fromAddress.isBlank() ? "noreply@ici.edu.ph" : fromAddress.trim();
        this.startTls = startTls;
        this.timeoutMs = Math.max(1000, timeoutMs);
    }

    public DeliveryResult send(String recipientEmail, String subject, String body) {
        if (recipientEmail == null || recipientEmail.isBlank()) {
            return new DeliveryResult("skipped", null);
        }
        String cleanRecipient = sanitizeHeader(recipientEmail);
        String cleanSubject = sanitizeHeader(subject);
        if ("disabled".equals(mode)) {
            return new DeliveryResult("skipped", null);
        }
        if ("log".equals(mode)) {
            // The body holds applicant names and application numbers, so it is never written to the application log.
            LOG.info("[NotificationEmail] to={} subject=\"{}\" (body not logged)", maskAddress(cleanRecipient), cleanSubject);
            return new DeliveryResult("logged", null);
        }
        if (!"smtp".equals(mode)) {
            return new DeliveryResult("failed", "Unsupported email delivery mode: " + mode);
        }
        try {
            deliverSmtp(cleanRecipient, cleanSubject, body == null ? "" : body);
            return new DeliveryResult("sent", null);
        } catch (IOException ex) {
            LOG.warn("[NotificationEmail] SMTP delivery failed for {}: {}", cleanRecipient, ex.getMessage());
            return new DeliveryResult("failed", ex.getMessage());
        }
    }

    private void deliverSmtp(String recipient, String subject, String body) throws IOException {
        try (Socket raw = new Socket()) {
            raw.connect(new InetSocketAddress(smtpHost, smtpPort), timeoutMs);
            raw.setSoTimeout(timeoutMs);
            Socket active = raw;
            BufferedReader in = reader(active);
            BufferedWriter out = writer(active);

            expectCode(in, 220);
            command(out, in, "EHLO ici-local", 250);

            if (startTls) {
                command(out, in, "STARTTLS", 220);
                SSLSocketFactory factory = (SSLSocketFactory) SSLSocketFactory.getDefault();
                SSLSocket tls = (SSLSocket) factory.createSocket(raw, smtpHost, smtpPort, true);
                // Without this the certificate chain is checked but not the server name, so any valid certificate would be accepted.
                SSLParameters tlsParameters = tls.getSSLParameters();
                tlsParameters.setEndpointIdentificationAlgorithm("HTTPS");
                tls.setSSLParameters(tlsParameters);
                tls.startHandshake();
                active = tls;
                in = reader(active);
                out = writer(active);
                command(out, in, "EHLO ici-local", 250);
            }

            if (!smtpUsername.isEmpty()) {
                if (!mayAuthenticate(startTls, smtpHost)) {
                    throw new IOException("Refusing to send SMTP credentials over an unencrypted connection to " + smtpHost + "; enable STARTTLS.");
                }
                command(out, in, "AUTH LOGIN", 334);
                command(out, in, Base64.getEncoder().encodeToString(smtpUsername.getBytes(StandardCharsets.UTF_8)), 334);
                command(out, in, Base64.getEncoder().encodeToString(smtpPassword.getBytes(StandardCharsets.UTF_8)), 235);
            }

            command(out, in, "MAIL FROM:<" + sanitizeHeader(fromAddress) + ">", 250);
            command(out, in, "RCPT TO:<" + recipient + ">", 250);
            command(out, in, "DATA", 354);

            String safeBody = body.replace("\r\n", "\n").replace("\r", "\n").replace("\n.", "\n..").replace("\n", "\r\n");
            out.write("From: ICI Local MIS <" + sanitizeHeader(fromAddress) + ">\r\n");
            out.write("To: <" + recipient + ">\r\n");
            out.write("Subject: " + subject + "\r\n");
            out.write("Content-Type: text/plain; charset=UTF-8\r\n");
            out.write("\r\n");
            out.write(safeBody);
            out.write("\r\n.\r\n");
            out.flush();
            expectCode(in, 250);

            command(out, in, "QUIT", 221);
        }
    }

    private BufferedReader reader(Socket socket) throws IOException {
        return new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
    }

    private BufferedWriter writer(Socket socket) throws IOException {
        return new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8));
    }

    private void command(BufferedWriter out, BufferedReader in, String line, int expected) throws IOException {
        out.write(line + "\r\n");
        out.flush();
        expectCode(in, expected);
    }

    private void expectCode(BufferedReader in, int expected) throws IOException {
        String line;
        int code = -1;
        while ((line = in.readLine()) != null) {
            if (line.length() >= 3 && Character.isDigit(line.charAt(0))) {
                code = Integer.parseInt(line.substring(0, 3));
                if (line.length() == 3 || line.charAt(3) != '-') {
                    break;
                }
            }
        }
        if (code != expected) {
            throw new IOException("SMTP expected " + expected + " but received " + code);
        }
    }

    /** {@code nora@example.org} becomes {@code n***@example.org}: enough to trace a delivery without storing the address in logs. */
    static String maskAddress(String address) {
        int at = address == null ? -1 : address.indexOf('@');
        if (at < 1) return "***";
        return address.charAt(0) + "***" + address.substring(at);
    }

    /** Credentials may only travel over an encrypted channel, or to a relay on this same machine. */
    public static boolean mayAuthenticate(boolean tlsActive, String host) {
        if (tlsActive) return true;
        String h = host == null ? "" : host.trim().toLowerCase(Locale.ROOT);
        return h.equals("localhost") || h.equals("127.0.0.1") || h.equals("::1") || h.equals("[::1]");
    }

    private String sanitizeHeader(String value) {
        return value == null ? "" : value.replace("\r", " ").replace("\n", " ").trim();
    }
}
