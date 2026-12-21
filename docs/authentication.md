# Authentication and JWT (ICI2-6)

Current November 10 reconciliation: published V1–V7 plus local V8–V11; live permission checks, one versioned account API, and persisted enrollment/attendance. See [migration reconciliation](migration-reconciliation.md) and [demo/manual pass](demo-13-19-checklist.md). Earlier delivery notes below retain their historical version references.

## Delivered behavior

- POST /api/auth/login validates a username/password against BCrypt hashes (cost 12). Invalid credentials and inactive accounts receive the same 401 response.
- Successful login returns accessToken, tokenType (Bearer), expiresAt and the staff profile. Signed HS256 JWTs include sub/userId, unique jti, issuer, issued/expiry times, roles and explicit per-campus role grants.
- GET /api/auth/me verifies the token and returns the current staff profile. All business APIs require a valid token; academic setup currently permits admin/registrar roles.
- POST /api/auth/logout durably revokes the current token by jti in PostgreSQL. Revocation survives application restarts when the database is retained. Other independent sign-ins stay valid.
- Every protected request verifies the signature, issuer and expiry, rejects revoked tokens, checks the account is still active and reloads current campus-role grants. Removed permissions do not stay effective until token expiry.
- No server login sessions or authentication cookies are created. Bearer headers are explicit, so CSRF cookie authentication is not used. Login/token responses are not cached.
- React provides a real staff sign-in form, invalid-credential feedback, protected setup route, session restoration, expired-session handling and sign-out. The token is kept in sessionStorage for that browser tab and removed on confirmed logout or a 401. Passwords are never stored in browser storage.

## Configuration

JWT_SECRET is required for the packaged backend: generate at least 32 random bytes using openssl rand -base64 32. No production default is supplied. JWT_TTL_MINUTES defaults to 15 and accepts 1 to 60. All instances must use the same signing key and PostgreSQL revocation data. Keep keys in deployment secrets; use HTTPS for remote deployments.

The initial administrator is opt-in: set BOOTSTRAP_ADMIN_ENABLED=true and provide BOOTSTRAP_ADMIN_USERNAME, BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD. Passwords must be at least 12 characters and at most 72 UTF-8 bytes. Startup hashes the password and grants ROLE_ADMIN across active campuses. Existing usernames are never reset. Disable bootstrap and remove the bootstrap password from the environment after first provisioning. There is no default account or public registration endpoint.

The disposable native-PostgreSQL developer launcher lives on the test classpath and uses a test signing key. Its database is erased on shutdown; use it only for development/testing. It is excluded from the production JAR.

## API examples

Login JSON: {"username":"your-staff-name","password":"your-password"}

For subsequent calls, send Authorization: Bearer <accessToken>. Logout is POST with that same header and returns 204; token reuse then returns 401.

A missing/invalid/expired token returns 401. A signed-in user without the required setup role receives 403. Validation returns 400 with field errors. The API does not trust caller-supplied actor IDs: setup audit actors come from the verified staff identity in the same database transaction.

## Task boundary

This completes authentication/token issuance and invalidation. Full module/campus-specific RBAC (ICI2-7), user-account management (ICI2-9), password recovery, refresh tokens and rate-limit infrastructure are separate work. Existing static mockups retain their original demo-only role selector inside the archive.

Sources: [Spring Security stateless sessions](https://docs.spring.io/spring-security/reference/servlet/authentication/session-management.html), [JJWT signing and verification](https://github.com/jwtk/jjwt).


## Staff provisioning and role-safe sign-in: 2026-11-09

Bootstrap creates only an administrator. Other personnel must be provisioned through the integrated User Accounts screen with their actual role and campus grants. Historical preview accounts are not seeded on another machine. Post-login return URLs are now checked against the signed-in profile before navigation, including permitted applicant-detail links. See [staff login fix](staff-login-fix.md) for the API, tests, role destinations and remaining account-management work.

## Sign-in brute-force protection (ICI2-123)

`POST /api/auth/login` is the only open staff endpoint, so it is throttled in two independent ways. Both count **failed** attempts only; a correct password never uses up allowance.

| Guard | Default | Where it lives |
|---|---|---|
| Per username: lock after repeated failures | 5 failures inside 15 minutes lock the name for 15 minutes | Database table `login_lockouts` (V31), so it survives restarts |
| Per client IP: cap failures across all usernames | 30 failures per 15 minutes | In memory, per server instance |

**Behaviour**
- The failure that reaches the limit still gets the normal generic `401 Invalid username or password.` The next attempt, even with the correct password, gets `429 Too Many Requests` with a `Retry-After` header (seconds) and the message "Too many failed sign-in attempts. Try again in about N minutes, or ask an administrator to unlock your account."
- The lock is checked before the password, so a blocked caller learns nothing about the credentials.
- Counters are kept per normalized username (trimmed, lower case) **including names that do not exist**, so a lock reveals nothing about which accounts exist.
- A successful sign-in clears the username counter. A lock expires by itself; the failure window also restarts after 15 quiet minutes.
- `audit_logs` records `LOCK` (when a name becomes locked, with the failure count, lock minutes and client IP, no actor) and `UNLOCK` (administrator as actor). Individual failed attempts are not audited, to keep the log readable.

**Administrator tools** (permission `users.manage`, limited to accounts in the administrator's campus scope)
- `GET /api/admin/accounts/locked`: accounts currently locked (username, full name, failure count, locked at, locked until).
- `POST /api/admin/accounts/{id}/unlock`: clears the lock and counter early. Returns `{id, unlocked}`.
- `POST /api/admin/accounts/{id}/reset-password` also clears any lock, so a staff member who forgot their password is not left locked out after the reset.
- There is no screen for this yet; the endpoints are ready for the User Accounts page.

**Configuration** (environment variables, defaults in `application.yml`)
`LOGIN_MAX_FAILURES=5`, `LOGIN_FAILURE_WINDOW_MINUTES=15`, `LOGIN_LOCK_MINUTES=15`, `LOGIN_IP_MAX_FAILURES=30`, `LOGIN_IP_WINDOW_MINUTES=15`, `LOGIN_TRUST_FORWARDED_FOR=false`.

**Production behind a reverse proxy.** The service listens on `127.0.0.1`, so behind Nginx every request comes from the proxy's address. With `LOGIN_TRUST_FORWARDED_FOR=false` all staff would share one per-IP bucket, and 30 failed sign-ins from anyone would block sign-in for everyone for 15 minutes. Set `LOGIN_TRUST_FORWARDED_FOR=true` and have Nginx **overwrite** the header (`proxy_set_header X-Forwarded-For $remote_addr;`, never `$proxy_add_x_forwarded_for`), exactly as described for the public form in `docs/public-apply-security.md`. Do not expose port 8081 directly.

**Known trade-offs**
- An attacker who knows a username can keep that account locked by repeating failures. The lock is short (15 minutes) and an administrator can clear it; the alternative is no protection against password guessing.
- The per-IP counter is in memory and per instance; a restart clears it. The per-username lock is in the database and does not reset.
