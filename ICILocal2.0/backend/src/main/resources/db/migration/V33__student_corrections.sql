-- The reason travels with the row, so the existing audit trigger records it (same pattern as users.access_change_reason).
ALTER TABLE students ADD COLUMN correction_reason text
 CHECK(correction_reason IS NULL OR length(btrim(correction_reason)) BETWEEN 1 AND 2000);

-- Accepting an application did not copy these values to the student. Fill a blank only, and only when every
-- application that gave a value agrees.
WITH submitted AS (
 SELECT a.student_id,a.submitted_at,a.id,
  a.profile->'suffix' IS NOT NULL AS suffix_asked,
  nullif(btrim(a.profile->>'suffix'),'') AS suffix,
  CASE WHEN nullif(btrim(a.profile->'address'->>'street'),'') IS NOT NULL
        AND nullif(btrim(a.profile->'address'->>'barangay'),'') IS NOT NULL
        AND nullif(btrim(a.profile->'address'->>'city'),'') IS NOT NULL
        AND nullif(btrim(a.profile->'address'->>'province'),'') IS NOT NULL
   THEN jsonb_build_object('street',btrim(a.profile->'address'->>'street'),'barangay',btrim(a.profile->'address'->>'barangay'),
        'city',btrim(a.profile->'address'->>'city'),'province',btrim(a.profile->'address'->>'province'),'postalCode',NULL) END AS address,
  CASE WHEN lower(btrim(a.previous_school))=lower(btrim(s.previous_school_name)) AND length(btrim(a.profile->>'previousSchoolId'))<=50
   THEN nullif(btrim(a.profile->>'previousSchoolId'),'') END AS school_id,
  CASE WHEN lower(btrim(a.previous_school))=lower(btrim(s.previous_school_name))
   THEN nullif(btrim(a.profile->>'previousSchoolAddress'),'') END AS school_address
 FROM applications a JOIN students s ON s.id=a.student_id
 WHERE a.status<>'rejected'
), agreed AS (
 SELECT student_id,
  CASE WHEN count(DISTINCT coalesce(lower(rtrim(suffix,'.')),'')) FILTER(WHERE suffix_asked)=1
   THEN (array_agg(suffix ORDER BY submitted_at DESC,id DESC) FILTER(WHERE suffix ~* '^(jr|sr|ii|iii|iv|v|vi|vii|viii)\.?$'))[1] END AS suffix,
  CASE WHEN count(DISTINCT lower(address::text))=1
   THEN (array_agg(address ORDER BY submitted_at DESC,id DESC) FILTER(WHERE address IS NOT NULL))[1] END AS address,
  CASE WHEN count(DISTINCT lower(school_id))=1 THEN max(school_id) END AS school_id,
  CASE WHEN count(DISTINCT lower(school_address))=1 THEN max(school_address) END AS school_address
 FROM submitted GROUP BY student_id
), fill AS (
 SELECT s.id,
  -- A suffix that is already part of the recorded name would print twice.
  CASE WHEN nullif(btrim(s.suffix),'') IS NULL
    AND lower(rtrim(g.suffix,'.')) <> ALL(string_to_array(lower(translate(s.first_name||' '||s.last_name,',.',' ')),' '))
   THEN g.suffix END AS suffix,
  CASE WHEN jsonb_typeof(s.address) IN ('object','null') AND NOT EXISTS(
     SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(s.address)='object' THEN s.address ELSE '{}'::jsonb END) part
     WHERE nullif(btrim(part.value),'') IS NOT NULL)
   THEN g.address END AS address,
  CASE WHEN nullif(btrim(s.previous_school_id),'') IS NULL THEN g.school_id END AS school_id,
  CASE WHEN nullif(btrim(s.previous_school_address),'') IS NULL THEN g.school_address END AS school_address
 FROM students s JOIN agreed g ON g.student_id=s.id
)
UPDATE students s SET
 suffix=coalesce(f.suffix,s.suffix),address=coalesce(f.address,s.address),
 previous_school_id=coalesce(f.school_id,s.previous_school_id),
 previous_school_address=coalesce(f.school_address,s.previous_school_address),
 correction_reason='Filled from the application on file (system update)',version=s.version+1
FROM fill f WHERE f.id=s.id AND num_nonnulls(f.suffix,f.address,f.school_id,f.school_address)>0;
