-- ICI2-114 (Post-defense revision A6): track voucher/subsidy certificate submission and verification
-- in the requirements checklist while keeping payment verification with Cashiering.

INSERT INTO requirement_types(code, name, mandatory)
VALUES ('VOUCHER', 'Voucher / Subsidy Certificate', false)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE application_requirements
    DROP CONSTRAINT IF EXISTS application_requirements_status_check;

ALTER TABLE application_requirements
    ADD CONSTRAINT application_requirements_status_check
    CHECK (status IN ('submitted', 'verified', 'missing', 'pending', 'invalid'));

CREATE OR REPLACE FUNCTION guard_enrollment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE section_capacity integer; occupied integer; application_student bigint;
BEGIN
 SELECT student_id INTO application_student FROM applications WHERE id = NEW.application_id FOR UPDATE;
 IF application_student IS DISTINCT FROM NEW.student_id THEN
   RAISE EXCEPTION 'Application must be linked to the enrollment student';
 END IF;
 IF NEW.section_id IS NOT NULL AND NEW.status IN ('provisional','enrolled') THEN
   SELECT capacity INTO section_capacity FROM sections WHERE id = NEW.section_id FOR UPDATE;
   SELECT count(*) INTO occupied FROM enrollments WHERE section_id = NEW.section_id
     AND status IN ('provisional','enrolled') AND id IS DISTINCT FROM NEW.id;
   IF occupied >= section_capacity THEN RAISE EXCEPTION 'Section capacity exceeded'; END IF;
 END IF;
 IF NEW.status = 'enrolled' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'enrolled') THEN
   IF NOT EXISTS (SELECT 1 FROM orientation_attendance WHERE application_id = NEW.application_id AND status = 'present') THEN
     RAISE EXCEPTION 'Enrollment requires recorded orientation attendance';
   END IF;
   IF EXISTS (SELECT 1 FROM requirement_types t LEFT JOIN application_requirements r
     ON r.requirement_code = t.code AND r.application_id = NEW.application_id
     WHERE t.mandatory AND (r.status IS NULL OR r.status NOT IN ('submitted', 'verified'))) THEN
     RAISE EXCEPTION 'Enrollment requires all mandatory credentials';
   END IF;
 END IF;
 RETURN NEW;
END $$;
