-- ICI2-119 (Post-defense revision B10): in-app notifications and email delivery records
-- for missing/invalid requirements, approvals, and grade submission deadlines.

CREATE TABLE notifications (
    id bigserial PRIMARY KEY,
    recipient_user_id bigint REFERENCES users(id) ON DELETE CASCADE,
    recipient_email varchar(254),
    campus_id bigint REFERENCES campuses(id),
    event_type varchar(40) NOT NULL CHECK (event_type IN ('missing_requirement', 'approval', 'grade_deadline')),
    title varchar(200) NOT NULL,
    message text NOT NULL,
    link varchar(300),
    reference_type varchar(60),
    reference_id varchar(100),
    read_at timestamptz,
    email_status varchar(20) NOT NULL DEFAULT 'skipped' CHECK (email_status IN ('sent', 'logged', 'failed', 'skipped')),
    email_error text,
    emailed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT current_timestamp,
    updated_at timestamptz NOT NULL DEFAULT current_timestamp,
    created_by bigint REFERENCES users(id),
    updated_by bigint REFERENCES users(id)
);

CREATE INDEX idx_notifications_recipient ON notifications(recipient_user_id, read_at, created_at DESC);
CREATE INDEX idx_notifications_event ON notifications(event_type, created_at DESC);

CREATE TRIGGER record_metadata BEFORE INSERT OR UPDATE ON notifications
    FOR EACH ROW EXECUTE FUNCTION maintain_record_metadata();
