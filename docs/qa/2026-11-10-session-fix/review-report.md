# Session-generation fix — 10 November 2026

A delayed 401 from an older account could invoke the latest account's global expiry callback. The API client now stamps each authenticated request with an authentication generation, synchronously at dispatch. A response can expire only its still-current generation. Reconfiguring the same token also starts a new generation; signed-out/anonymous responses cannot expire a later account. Login rejections and forbidden responses retain their prior behavior. Current-session 401 handling remains enabled.

No backend authentication, revocation, permissions or account data was changed. This does not claim that all stale UI success-response races are solved, and it does not reduce database round-trip latency. No request timeout or record-cache policy was introduced as part of this isolated fix.

Validation: 88 frontend unit/component/API tests passed, including five new real-Axios-adapter tests covering old-account 401 after switching, same-token reconfiguration, current-session expiry, login/403 handling and anonymous/signed-out requests. The original independent synthetic reproduction now reports newSessionIncorrectlyExpired=false. Production frontend build passed. Both targeted browser auth/setup tests passed (12 seconds), and the subsequent full browser acceptance suite passed 13 tests with one existing fixture-dependent skip. Browser write tests use disposable PostgreSQL only.

Changes are local and have not been pushed automatically. Refresh the local Vite frontend to ensure the new client module is loaded. Speed requirements remain a separate active discussion: fresh shared database reads still pay the remote database path; cached rendering and fresh read latency must be measured separately.
