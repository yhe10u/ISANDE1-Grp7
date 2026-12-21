-- ICI2-123: failed staff sign-ins are counted per normalized username (also for names that do not exist, so a
-- lockout never reveals whether an account exists). Only lock and unlock events are written to audit_logs.
CREATE TABLE login_lockouts (
 username_key varchar(100) PRIMARY KEY CHECK (username_key = lower(btrim(username_key))),
 failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
 window_started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 last_failed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 locked_at timestamptz,
 locked_until timestamptz,
 created_at timestamptz NOT NULL DEFAULT current_timestamp,
 updated_at timestamptz NOT NULL DEFAULT current_timestamp,
 created_by bigint REFERENCES users(id),
 updated_by bigint REFERENCES users(id)
);
CREATE INDEX login_lockouts_locked ON login_lockouts(locked_until) WHERE locked_until IS NOT NULL;
