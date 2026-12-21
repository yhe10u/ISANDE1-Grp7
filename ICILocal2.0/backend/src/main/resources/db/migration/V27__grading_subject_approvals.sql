CREATE TABLE grading_subject_approvals (
 class_id bigint NOT NULL REFERENCES class_offerings(id) ON DELETE CASCADE,
 grading_period_id bigint NOT NULL REFERENCES grading_periods(id) ON DELETE CASCADE,
 grade_revision text NOT NULL,
 approved_by bigint NOT NULL REFERENCES users(id),
 approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 created_at timestamptz NOT NULL DEFAULT current_timestamp,
 updated_at timestamptz NOT NULL DEFAULT current_timestamp,
 created_by bigint REFERENCES users(id),
 updated_by bigint REFERENCES users(id),
 PRIMARY KEY(class_id, grading_period_id)
);
CREATE TRIGGER record_metadata BEFORE INSERT OR UPDATE ON grading_subject_approvals
 FOR EACH ROW EXECUTE FUNCTION maintain_record_metadata();
CREATE TRIGGER record_audit AFTER INSERT OR UPDATE OR DELETE ON grading_subject_approvals
 FOR EACH ROW EXECUTE FUNCTION audit_change();
