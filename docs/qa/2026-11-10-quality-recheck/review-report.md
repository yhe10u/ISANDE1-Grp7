# Quality and speed recheck — 10 November 2026

## Verdict

Published commit `7109d2a0aa5e462555302c3645034ce361c7df06` matches freshly fetched GitHub main; no collaborator changes arrived. Existing automated functional checks pass. One new, confirmed session race remains; the test suite does not yet cover it. Normal fresh reads still take seconds over the laptop-to-Sydney database path. This audit made no production-code changes and did not modify shared business records.

## Findings

### P2 — an old unauthorized response can expire a new session (confirmed)

`ICILocal2.0/frontend/src/api/client.js:8–19`: configureApiAuth replaces a global onUnauthorized callback. The response interceptor invokes the latest callback on any non-login 401, without checking which authentication generation/token sent that request. Reproduction: dispatch an old-session request using a synthetic Axios adapter, replace the session, then reject the old request with 401. The **new-session callback fired once**, while the old callback did not fire. No network or real tokens were used. In the app, a slow old request completing after an account switch can unexpectedly sign the new user out.

Recommended fix: stamp requests with the session generation at dispatch; only invoke expiry if that generation is still current. Invalidate/abort old authenticated requests on a session change where possible. Cover delayed 401 after sign-out/sign-in, same-token refresh and normal current-session expiry. Keep real current-session revocation working; do not ignore every 401.

### P2 — stalled requests have no configured client deadline (confirmed configuration; conditional failure)

`ICILocal2.0/frontend/src/api/client.js:3`: the actual Axios instance has timeout **0**. Cancellation now handles unmounted resources, but a request left mounted has no app-configured deadline. If transport never finishes, a loading or busy state may remain until the browser/network fails or navigation cancels it. This is not evidence that normal measured requests hung.

Recommended fix: set a configurable timeout appropriate to current WAN latency, provide clear retry/reload feedback and preserve entered forms. Treat timed-out writes as an uncertain result: refetch/check state before retrying; never blindly replay identity/enrollment/account writes. A timeout bounds failure waiting, not normal successful-query latency.

### P3 — browser acceptance is not a CI gate

`.github/workflows/verify.yml` runs backend verify, frontend unit/component tests, schema/archive tests and production build. It does **not** run Playwright acceptance. The local browser suite passes when supplied a disposable backend; automated browser coverage could catch regressions in integrated role routing, dialogs and multi-tab workflows before main changes. One legacy test still depends on a separately supplied pre-enlisted application fixture; complete workflow coverage exists in the other acceptance cases.

No ESLint, Checkstyle/SpotBugs or coverage threshold is configured in the inspected package/pom/workflow. This is a quality-gate gap, not proof that the code violates a particular lint rule or has inadequate measured coverage. npm advisory results do not cover Java/Maven vulnerabilities; a dedicated JVM dependency advisory scan was not performed.

## Verified checks

- 78 backend tests, zero failures/errors/skips; Maven verify/package passed with disposable PostgreSQL.
- 83 frontend unit/component/API tests passed.
- 15 schema/archive checks passed.
- Production frontend build passed: JavaScript 430.89 kB, gzip 132.93 kB. This is an artifact size, not a measured download/render duration.
- npm audit (including dev dependencies): zero known advisories returned at audit time. This is not proof that no vulnerabilities exist.
- GitHub backend and frontend CI succeeded for the audited commit: https://github.com/Eniloan4002/ISANDE1-Grp7/actions/runs/42782210656
- Browser acceptance: **13 passed, 1 existing fixture-dependent skip** (54.3 seconds). Mutations are confined to a separate embedded PostgreSQL backend on port 8083; shared Supabase data is never used for browser write tests.
- Mocked browser request-shape probe: cold development queue sends four GETs, starts queue/statistics alongside catalogs, typing Carlo sends one search, no page errors. This confirms the previous refactor still behaves as intended; it is not a real-network browser latency result.

## Fresh speed measurements

Actual running backend on `127.0.0.1:8081`, current published performance build, persistent Sydney Supabase session pooler, real current registrar/admin scopes. Ten sequential GETs per endpoint, then twelve mixed GETs with three active workers. Every one of the **42** requests returned HTTP 200. No business writes, migrations, logout/revocation or account creation were performed by the speed probe. Audit JWTs stayed in process memory.

| Endpoint | Samples | Median ms | Slowest ms | HTTP 200 |
| --- | ---: | ---: | ---: | ---: |
| `/enrollment/applications?termId=1` | 10 | 1864 | 2210 | 10/10 |
| `/intake/applications/1` | 10 | 2386 | 2849 | 10/10 |
| `/admin/accounts` | 10 | 1572 | 1576 | 10/10 |

Mixed concurrency-three batch: **12 requests**, median **1979 ms**, slowest **2918 ms**, batch wall **9140 ms**, zero HTTP errors. Per-request durations exclude waiting in the client executor before a worker starts; batch wall includes the whole batch. These are three concurrent API workers, not three fully rendered browser sessions. Endpoint mix means this aggregate median must not be compared directly to one endpoint's sequential median.

These short samples are diagnostics, not stable production p95/availability targets. The endpoint sample maxima would also be the nearest-rank p95 with n=10, so they are labeled slowest instead of presenting a misleading precision claim. Local quality/browser tests ran during the broader audit; this was not a dedicated isolated performance lab. Response timings include HTTP/backend/database work, exclude browser rendering and initial external-user network distance. No database pool-wait instrumentation was available, and no write throughput or high-concurrency saturation test was run on shared data.

## Remaining speed work

Current repeated WAN exchanges still dominate; the earlier SQL plan audit found sub-2 ms engine execution for the tiny demo queue. Single-digit end-to-end milliseconds are not a demonstrated or realistic promise on this path. Preserve current auth/revocation/permission checks while optimizing.

Next code experiments: compact requirements/contact read instead of full intake workflow; reduce remaining applicant detail exchanges; fetch only needed academic setup catalogs; profile duplicate detail and candidate-loop queries with representative disposable data. Measure queue window-count plans at realistic scale before claiming the tiny-demo improvement generalizes. Do not remove duplicate advisory locks or increase every teammate's three-connection pool without concurrency/correctness evidence. Record-cache changes need explicit stale-state handling and mutation/account invalidation.

## Scope and artifacts

Reviewed current auth/session/request lifecycle, shared-read cancellation/cache generation, scoped data composition, pagination/query budget, dependency checks, deployment/CI gates and the ICI2-13–19 acceptance paths. This is not a certification of every source line, a penetration test, Java vulnerability scan, accessibility conformance audit or production-scale load test. Existing prototype working-tree edits are excluded; no audit code changes or fixes were pushed automatically.

Evidence: speed-results.json, npm-audit.json, session-race-reproduction.json, browser-request-shape.json and source-sha256.json. The session reproduction script uses an isolated fake Axios adapter and synthetic tokens; it neither changes production code nor bypasses server authentication.
