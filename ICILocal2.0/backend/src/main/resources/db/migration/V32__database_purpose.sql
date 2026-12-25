-- What this database is for. The application fills the row once and never changes it; docs/real-and-demo.md says how to correct it.
CREATE TABLE database_purpose (
 only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
 purpose varchar(4) NOT NULL CHECK (purpose IN ('demo','real')),
 created_at timestamptz NOT NULL DEFAULT current_timestamp,
 updated_at timestamptz NOT NULL DEFAULT current_timestamp,
 created_by bigint REFERENCES users(id),
 updated_by bigint REFERENCES users(id)
);
CREATE TRIGGER record_metadata BEFORE INSERT OR UPDATE ON database_purpose FOR EACH ROW EXECUTE FUNCTION maintain_record_metadata();
CREATE TRIGGER record_audit AFTER INSERT OR UPDATE OR DELETE ON database_purpose FOR EACH ROW EXECUTE FUNCTION audit_change();
