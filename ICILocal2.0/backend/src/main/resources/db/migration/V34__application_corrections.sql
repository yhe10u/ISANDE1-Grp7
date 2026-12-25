-- A registrar lets an applicant correct one application. Only a keyed hash of the one-time code is kept, and only while the code can be used.
CREATE TABLE application_corrections (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 application_id bigint NOT NULL REFERENCES applications(id),
 detail_groups jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(detail_groups)='array'),
 requirement_codes jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(requirement_codes)='array'),
 message text NOT NULL CHECK (char_length(btrim(message)) BETWEEN 1 AND 1000),
 status varchar(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open','submitted','cancelled')),
 token_hash varchar(64) UNIQUE,
 expires_at timestamptz NOT NULL,
 submitted_at timestamptz,
 version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
 created_at timestamptz NOT NULL DEFAULT current_timestamp,
 updated_at timestamptz NOT NULL DEFAULT current_timestamp,
 created_by bigint REFERENCES users(id),
 updated_by bigint REFERENCES users(id),
 CHECK (detail_groups <> '[]'::jsonb OR requirement_codes <> '[]'::jsonb),
 CHECK ((status='open') = (token_hash IS NOT NULL)),
 CHECK ((status='submitted') = (submitted_at IS NOT NULL))
);
CREATE UNIQUE INDEX application_corrections_one_open ON application_corrections(application_id) WHERE status='open';
CREATE TRIGGER record_metadata BEFORE INSERT OR UPDATE ON application_corrections FOR EACH ROW EXECUTE FUNCTION maintain_record_metadata();
-- The same record as audit_change, without the hash of the code.
CREATE FUNCTION audit_application_correction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE before_row jsonb; after_row jsonb;
BEGIN
 IF TG_OP <> 'INSERT' THEN before_row := to_jsonb(OLD) - 'token_hash'; END IF;
 IF TG_OP <> 'DELETE' THEN after_row := to_jsonb(NEW) - 'token_hash'; END IF;
 INSERT INTO audit_logs(table_name,record_id,operation,old_data,new_data,actor_id)
 VALUES(TG_TABLE_NAME,jsonb_build_object('id',coalesce(after_row,before_row)->'id')::text,TG_OP,before_row,after_row,nullif(current_setting('app.actor_id',true),'')::bigint);
 RETURN NULL;
END $$;
CREATE TRIGGER record_audit AFTER INSERT OR UPDATE OR DELETE ON application_corrections FOR EACH ROW EXECUTE FUNCTION audit_application_correction();
ALTER TABLE notifications DROP CONSTRAINT notifications_event_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_event_type_check CHECK (event_type IN ('missing_requirement','approval','grade_deadline','application_correction'));
