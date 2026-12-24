# Supabase-connected fast navigation — 10 November 2026

Supabase remains the only configured shared database. No offline/local database mode was added or selected. No backend/database changes, migrations, account resets, seed reruns, cloud service creation or business-data writes were performed for this change.

## Implementation

The enrollment queue and its statistics opt into memory-only display snapshots. Only `/api/enrollment/applications` list URLs and `/api/intake/statistics` are eligible. A snapshot may seed a revisit for at most 15 seconds after its last successful response; the map retains at most 20 parameter-specific entries. Every visit still issues a normal authenticated API read to refresh Supabase data. The queue labels the display while refreshing. A failed refresh has error/reload feedback; previously loaded rows may remain visible with an explicit notice. This is not a guarantee of 15-second maximum data age while a failed request remains mounted.

Snapshots clear on account/session changes and before/after writes. Generation checks prevent responses begun before a write/account change from restoring invalidated data. A denied current-session revalidation clears snapshots and removes the mounted resource's rows. A late denied response from an old session cannot clear a new session's snapshots. There is no storage persistence and no completed-result cache in the general API path; other requests remain live. Explicit reload bypasses the snapshot display.

Detail records, credential editors, permissions, staff accounts, section capacity and confirmation decisions do not opt into this display cache. Existing backend authorization, optimistic versions, locks, document/attendance gates and capacity checks remain authoritative. Server mutations are never retried automatically. Other teammates' changes become visible through revalidation; the cache does not provide offline synchronization or cross-tab push invalidation.

The preceding session fix is included: synchronous dispatch generation stamps make an old 401 unable to expire a newly signed-in account, while current-session 401 expiry still works. See ../2026-11-10-session-fix/ for its reproduction and targeted tests. The unrelated request-timeout audit finding remains open.

## Real connected browser speed

A fresh isolated Chromium context used the real local frontend, local backend and Sydney Supabase database. A short-lived audit token for the existing current registrar identity remained in process/browser memory only; normal server authentication/permissions were enabled. Every browser API mutation was blocked; none was attempted. No screenshots, credentials, tokens or returned student records were saved.

- Cold first queue load: **4238 ms**. Includes frontend load, session verification and API work.
- Five repeat visits after navigating to intake: **20.2–31.6 ms**, median **31.2 ms**.
- Repeat timing starts at the queue link click and ends at the first animation frame with cached rows in the DOM. It is a local render measurement, **not fresh Supabase response latency**.
- A normal queue revalidation GET completed on every revisit. All 14 observed API responses were HTTP 200; zero page errors and zero attempted API writes.

The distinction matters: repeat queue navigation now renders in tens of milliseconds, but fresh network/database reads remain slower. A hard browser reload clears this memory cache; a first visit or revisit after expiry still waits for fresh data. These five local navigation samples are not a production p95 or all-screen speed guarantee.

## Verification

96 frontend unit/component/API tests passed, including session switch/expiry, snapshot TTL and size bounds, sensitive-path exclusion, stale-generation prevention, write/account invalidation, denied revalidation removal and immediate snapshot replacement by fresh data. All 15 schema/archive checks and the production frontend build passed. No backend source changed, so the earlier 78-test backend run remains the relevant backend result; it was not rerun for this client-only patch. Final browser acceptance: **13 passed, 1 existing fixture-dependent legacy skip**; all browser mutations used a separate disposable database.

Changes and QA documents are local; no new push was made in this turn. Existing unrelated prototype work was left untouched.
