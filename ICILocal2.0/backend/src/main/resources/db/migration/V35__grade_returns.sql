-- A Registrar sends the submitted grades of one class and grading period back to its teacher, with the reason.
-- The row stays open until the teacher submits again.
CREATE TABLE grade_returns (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 class_id bigint NOT NULL REFERENCES class_offerings(id) ON DELETE CASCADE,
 grading_period_id bigint NOT NULL REFERENCES grading_periods(id) ON DELETE CASCADE,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 2000),
 grade_count integer NOT NULL CHECK(grade_count > 0),
 returned_by bigint NOT NULL REFERENCES users(id),
 returned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 resubmitted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT current_timestamp,
 updated_at timestamptz NOT NULL DEFAULT current_timestamp,
 created_by bigint REFERENCES users(id),
 updated_by bigint REFERENCES users(id)
);
CREATE UNIQUE INDEX grade_returns_one_open ON grade_returns(class_id, grading_period_id) WHERE resubmitted_at IS NULL;
CREATE TRIGGER record_metadata BEFORE INSERT OR UPDATE ON grade_returns
 FOR EACH ROW EXECUTE FUNCTION maintain_record_metadata();
CREATE TRIGGER record_audit AFTER INSERT OR UPDATE OR DELETE ON grade_returns
 FOR EACH ROW EXECUTE FUNCTION audit_change();
