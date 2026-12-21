package ph.edu.ici.auth;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.util.List;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/auth")
public class AuthController {
    public record Login(@NotBlank @Size(max=100) String username,@NotBlank @Size(max=72) String password) {}
    public record Profile(long userId,String username,String fullName,List<StaffIdentity.Grant> grants,boolean passwordChangeRequired) {}
    public record LoginResponse(String accessToken,String tokenType,Instant expiresAt,Profile user) {}
    private final StaffRepository staff;
    private final TokenService tokens;
    private final PasswordEncoder passwords;
    private final String dummyHash;
    private final LoginThrottle throttle;
    public AuthController(StaffRepository staff,TokenService tokens,PasswordEncoder passwords,LoginThrottle throttle) {
        this.staff=staff;this.tokens=tokens;this.passwords=passwords;this.throttle=throttle;
        this.dummyHash=passwords.encode("non-account-timing-check");
    }
    @PostMapping("/login")
    public ResponseEntity<?> login(@Valid @RequestBody Login input,HttpServletRequest request) {
        String key=LoginThrottle.key(input.username()),ip=throttle.clientIp(request);
        var blocked=throttle.check(key,ip);
        if(blocked.blocked()) return tooManyAttempts(blocked.retryAfterSeconds());
        StaffRepository.Account account=staff.find(input.username().trim()).orElse(null);
        boolean match=false;
        try { match=passwords.matches(input.password(),account==null?dummyHash:account.hash()); }
        catch(IllegalArgumentException ignored) { /* Invalid credentials use the same response. */ }
        if(account==null||!match||!account.active()) {
            throttle.recordFailure(key,ip);
            // The attempt that reaches the limit gets the same generic 401; the next one is told to wait.
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"Invalid username or password.");
        }
        throttle.recordSuccess(key);
        List<StaffIdentity.Grant> grants=staff.grants(account.id());
        TokenService.Issued token=tokens.issue(account.id(),grants,account.tokenVersion());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .body(new LoginResponse(token.accessToken(),"Bearer",token.expiresAt(),new Profile(account.id(),account.username(),account.fullName(),grants,account.passwordChangeRequired())));
    }
    private static ResponseEntity<ProblemDetail> tooManyAttempts(long retryAfterSeconds) {
        long minutes=Math.max(1,(retryAfterSeconds+59)/60);
        ProblemDetail problem=ProblemDetail.forStatusAndDetail(HttpStatus.TOO_MANY_REQUESTS,
            "Too many failed sign-in attempts. Try again in about "+minutes+" minute"+(minutes==1?"":"s")+", or ask an administrator to unlock your account.");
        problem.setTitle("Too Many Requests");
        return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS).header(HttpHeaders.RETRY_AFTER,Long.toString(Math.max(1,retryAfterSeconds)))
            .cacheControl(CacheControl.noStore()).contentType(MediaType.APPLICATION_PROBLEM_JSON).body(problem);
    }
    @GetMapping("/me")
    public Profile me(@AuthenticationPrincipal StaffIdentity identity) { return profile(identity); }
    @PostMapping("/logout")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void logout(@AuthenticationPrincipal StaffIdentity identity) { staff.revoke(identity); }
    static Profile profile(StaffIdentity identity) { return new Profile(identity.userId(),identity.username(),identity.fullName(),identity.grants(),identity.passwordChangeRequired()); }
}
