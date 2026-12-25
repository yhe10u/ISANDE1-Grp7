package ph.edu.ici.enrollment;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.validation.Validator;
import java.time.Instant;
import java.util.*;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import ph.edu.ici.auth.AccessPolicy;
import ph.edu.ici.auth.StaffIdentity;
import ph.edu.ici.notifications.NotificationService;
import ph.edu.ici.students.StudentInput.Guardian;

/**
 * Corrections to an application that was already sent. The registrar chooses what may change and hands over a one-time code;
 * the applicant opens the application with it and sends the corrected details, new files, or both.
 *
 * Lock order, shared with intake and duplicate review: advisory lock 142014, the application, then its correction.
 */
@Service
public class ApplicationCorrectionService {
    private static final Logger LOG = LoggerFactory.getLogger(ApplicationCorrectionService.class);
    private static final Set<String> UNREVIEWED = Set.of("submitted", "duplicate_flag", "under_review");
    private static final Set<String> ACCEPTED = Set.of("submitted", "verified");
    private static final Set<String> IDENTITY = Set.of("firstName", "middleName", "lastName", "extensionName", "birthDate", "lrn");
    /** One text for every reason, so it never tells whether an application or a code exists. */
    private static final String NOT_OPENED = "We could not open a correction with this number and code. Check both. A code stops working after you send "
        + "the correction, and after its end date. If it still does not work, ask the registrar's office for a new one.";
    private static final String MOVED_ON = "The registrar has moved this application forward. Ask the registrar's office.";

    /** A detail the applicant can correct: the group staff ask for, its name in the form, its label, and where it is stored. */
    private record Detail(String group, String name, String label, String column, String... profile) {}

    private static final List<Detail> DETAILS = List.of(
        new Detail("enrollment", "gradeLevel", "Grade level", null, "gradeLevel"),
        new Detail("enrollment", "programId", "Strand or program", "program_id"),
        new Detail("enrollment", "category", "Student type", "category"),
        new Detail("enrollment", "voucher", "Voucher type", "voucher_code"),
        new Detail("enrollment", "learningModalities", "Learning modalities", null, "learningModalities"),
        new Detail("enrollment", "learningModalityOther", "Other learning modality", null, "learningModalityOther"),
        new Detail("identity", "lrnStatus", "Has an LRN", null, "lrnStatus"),
        new Detail("identity", "lrn", "LRN", "lrn"),
        new Detail("identity", "psaBirthCertNo", "PSA birth certificate number", null, "psaBirthCertNo"),
        new Detail("identity", "lastName", "Last name", "last_name"),
        new Detail("identity", "firstName", "First name", "first_name"),
        new Detail("identity", "middleName", "Middle name", "middle_name"),
        new Detail("identity", "extensionName", "Extension name", null, "suffix"),
        new Detail("identity", "birthDate", "Birth date", "birth_date"),
        new Detail("identity", "sex", "Sex", null, "sex"),
        new Detail("contact", "phone", "Phone", "contact_phone"),
        new Detail("contact", "email", "Email", "email"),
        new Detail("background", "indigenousPeople", "Indigenous Peoples member", null, "indigenousPeople"),
        new Detail("background", "indigenousGroup", "Indigenous Peoples group", null, "indigenousGroup"),
        new Detail("background", "motherTongue", "Mother tongue", null, "motherTongue"),
        new Detail("background", "academicHonors", "Academic honors", null, "academicHonors"),
        new Detail("address", "streetAddress", "House number and street", null, "address", "street"),
        new Detail("address", "barangay", "Barangay", null, "address", "barangay"),
        new Detail("address", "cityMunicipality", "City or municipality", null, "address", "city"),
        new Detail("address", "province", "Province", null, "address", "province"),
        new Detail("school", "currentlyEnrolled", "Currently enrolled", null, "currentlyEnrolled"),
        new Detail("school", "previousSchool", "Current or previous school", "previous_school"),
        new Detail("school", "previousSchoolAddress", "School address", null, "previousSchoolAddress"),
        new Detail("school", "previousSchoolId", "School ID", null, "previousSchoolId"),
        new Detail("guardians", "guardians", "Parent or guardian", null, "guardians"),
        new Detail("guardians", "referredBy", "Referred by", null, "referredBy"));

    private final NamedParameterJdbcTemplate db;
    private final ObjectMapper json;
    private final Validator validator;
    private final AccessPolicy accessPolicy;
    private final CorrectionCodes codes;
    private final PublicEnrollmentService enrollment;
    private final DuplicateService duplicates;
    private final HardenedUploadValidator uploads;
    private final NotificationService notifications;
    private final TransactionTemplate transaction;

    public ApplicationCorrectionService(NamedParameterJdbcTemplate db, ObjectMapper json, Validator validator, AccessPolicy accessPolicy,
        CorrectionCodes codes, PublicEnrollmentService enrollment, DuplicateService duplicates, HardenedUploadValidator uploads,
        NotificationService notifications, PlatformTransactionManager transactions) {
        this.db = db;
        this.json = json;
        this.validator = validator;
        this.accessPolicy = accessPolicy;
        this.codes = codes;
        this.enrollment = enrollment;
        this.duplicates = duplicates;
        this.uploads = uploads;
        this.notifications = notifications;
        this.transaction = new TransactionTemplate(transactions);
    }

    private ResponseStatusException error(HttpStatus status, String message) {
        return new ResponseStatusException(status, message);
    }

    // ---- Staff ----

    @Transactional
    public Map<String, Object> create(long applicationId, ApplicationCorrectionController.CorrectionRequest input) {
        codes.requireSecret("A correction code cannot be made because the server setting JWT_SECRET is missing. Tell the system administrator.");
        var app = scoped(applicationId, true);
        if (number(app, "version") != input.version()) throw error(HttpStatus.CONFLICT, "Application changed. Reload before asking for a correction.");
        var groups = new LinkedHashSet<>(input.details());
        var requested = new LinkedHashSet<>(input.requirementCodes());
        if (groups.isEmpty() && requested.isEmpty()) throw error(HttpStatus.BAD_REQUEST, "Choose what should be corrected.");
        if (!groups.isEmpty() && app.get("student_id") != null)
            throw error(HttpStatus.CONFLICT, "This student already has a record. Correct it in Academic History, Details.");
        if (!stillOpen(app, groups, requested))
            throw error(HttpStatus.CONFLICT, "This application is already enrolled or closed. It can no longer be corrected here.");
        for (String code : requested) {
            var document = document(applicationId, code);
            if (document == null) throw error(HttpStatus.BAD_REQUEST, "Choose documents from the requirements list.");
            if (ACCEPTED.contains(document.get("status")))
                throw error(HttpStatus.CONFLICT, document.get("name") + " is already accepted. Mark it Invalid first.");
        }

        actor();
        // The new code replaces the old one, which is also the answer to a lost code.
        db.update("UPDATE application_corrections SET status='cancelled',token_hash=NULL,version=version+1 WHERE application_id=:id AND status='open'",
            Map.of("id", applicationId));
        String code = codes.create();
        var result = db.queryForMap("""
            INSERT INTO application_corrections(application_id,detail_groups,requirement_codes,message,token_hash,expires_at)
            VALUES(:id,CAST(:groups AS jsonb),CAST(:codes AS jsonb),:message,:hash,current_timestamp + interval '7 days')
            RETURNING id,expires_at AS "expiresAt"
            """, Map.of("id", applicationId, "groups", encode(groups), "codes", encode(requested), "message", input.message().trim(), "hash", codes.hash(code)));
        result.put("applicationNumber", app.get("application_number"));
        result.put("code", code);
        return result;
    }

    @Transactional
    public Map<String, Object> cancel(long applicationId, long id, int version) {
        scoped(applicationId, true);
        var rows = db.queryForList("SELECT status,version FROM application_corrections WHERE id=:id AND application_id=:application",
            Map.of("id", id, "application", applicationId));
        if (rows.isEmpty()) throw error(HttpStatus.NOT_FOUND, "Correction not found.");
        if (!"open".equals(rows.getFirst().get("status")) || number(rows.getFirst(), "version") != version)
            throw error(HttpStatus.CONFLICT, "This correction was already sent or cancelled. Reload the page.");
        actor();
        db.update("UPDATE application_corrections SET status='cancelled',token_hash=NULL,version=version+1 WHERE id=:id", Map.of("id", id));
        return items(applicationId);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String, Object> list(long applicationId) {
        scoped(applicationId, false);
        return items(applicationId);
    }

    /** What changed is read from the audit log: a correction writes its rows in one transaction, so they carry the time it was sent. */
    private Map<String, Object> items(long applicationId) {
        var documents = db.queryForList("""
            SELECT c.id AS correction,t.code,t.name,l.old_data->>'original_filename' AS "beforeFile",l.new_data->>'original_filename' AS "afterFile",
              l.old_data->>'status' AS "beforeStatus",l.new_data->>'status' AS "afterStatus",
              l.old_data->>'storage_key' IS DISTINCT FROM l.new_data->>'storage_key' AS "newFile"
            FROM application_corrections c
            JOIN audit_logs l ON l.table_name='application_requirements' AND l.occurred_at=c.submitted_at
              AND coalesce(l.new_data->>'application_id',l.old_data->>'application_id')=CAST(c.application_id AS text)
            JOIN requirement_types t ON t.code=l.new_data->>'requirement_code'
            WHERE c.application_id=:id ORDER BY l.id
            """, Map.of("id", applicationId)).stream().collect(Collectors.groupingBy(row -> row.remove("correction")));
        var programs = new HashMap<Object, String>();
        db.query("SELECT id,name FROM programs", Map.of(), rs -> { programs.put(rs.getLong("id"), rs.getString("name")); });
        var items = db.queryForList("""
            SELECT c.id,c.version,c.message,c.detail_groups::text AS details,c.requirement_codes::text AS "requirementCodes",
              CASE WHEN c.status='open' AND c.expires_at<=current_timestamp THEN 'expired' ELSE c.status END AS status,
              r.full_name AS "requestedBy",c.created_at AS "requestedAt",c.expires_at AS "expiresAt",c.submitted_at AS "submittedAt",
              CASE WHEN c.status='submitted' THEN s.full_name END AS "submittedBy",l.old_data::text AS before,l.new_data::text AS after
            FROM application_corrections c LEFT JOIN users r ON r.id=c.created_by LEFT JOIN users s ON s.id=c.updated_by
            LEFT JOIN audit_logs l ON l.table_name='applications' AND l.record_id=jsonb_build_object('id',c.application_id)::text AND l.occurred_at=c.submitted_at
            WHERE c.application_id=:id ORDER BY c.id DESC
            """, Map.of("id", applicationId));
        for (var item : items) {
            for (String key : List.of("details", "requirementCodes")) item.put(key, decode(item.get(key), new TypeReference<List<String>>() {}));
            Object before = item.remove("before"), after = item.remove("after");
            item.put("changes", before == null ? List.of() : changes(decode(before, MAP), decode(after, MAP), programs));
            item.put("documents", documents.getOrDefault(item.get("id"), List.of()));
        }
        return Map.of("items", items);
    }

    private List<Map<String, Object>> changes(Map<String, Object> before, Map<String, Object> after, Map<Object, String> programs) {
        var result = new ArrayList<Map<String, Object>>();
        for (var detail : DETAILS) {
            Object was = answer(before, detail), is = answer(after, detail);
            if (Objects.equals(was, is)) continue;
            if (!detail.name().equals("guardians")) {
                result.add(change(detail.label(), display(detail, was, programs), display(detail, is, programs)));
                continue;
            }
            var old = people(was);
            var now = people(is);
            for (int i = 0; i < Math.max(old.size(), now.size()); i++) {
                String previous = i < old.size() ? person(old.get(i)) : null, current = i < now.size() ? person(now.get(i)) : null;
                if (!Objects.equals(previous, current)) result.add(change(detail.label() + " " + (i + 1), previous, current));
            }
        }
        return result;
    }

    private Map<String, Object> change(String field, String before, String after) {
        var row = new LinkedHashMap<String, Object>();
        row.put("field", field);
        row.put("before", before);
        row.put("after", after);
        return row;
    }

    private String display(Detail detail, Object value, Map<Object, String> programs) {
        return switch (detail.name()) {
            case "programId" -> programs.get(value);
            case "indigenousPeople" -> Boolean.TRUE.equals(value) ? "Yes" : "No";
            case "learningModalities" -> String.join(", ", ((List<?>) value).stream().map(Object::toString).toList());
            case "category", "lrnStatus", "currentlyEnrolled" -> value == null ? null : value.toString().substring(0, 1).toUpperCase(Locale.ROOT) + value.toString().substring(1);
            default -> value == null ? null : value.toString();
        };
    }

    private String person(Map<String, Object> guardian) {
        return PERSON.stream().map(guardian::get).filter(Objects::nonNull).map(Object::toString).collect(Collectors.joining(", "));
    }

    // ---- Applicant ----

    /** Only the details that staff asked for are returned, and never the PSA number, notes, files on record or duplicate checks. */
    @Transactional(readOnly = true)
    public Map<String, Object> open(String applicationNumber, String code) {
        var found = find(applicationNumber, code);
        var groups = groups(found);
        var requested = requested(found);
        var app = db.queryForMap("SELECT * FROM applications WHERE id=:id", Map.of("id", found.get("application_id")));
        if (!stillOpen(app, groups, requested)) throw notOpened();
        // A document that staff accepted in the meantime is no longer needed.
        var documents = requested.isEmpty() ? List.of() : db.queryForList("""
            SELECT t.code,t.name FROM requirement_types t WHERE t.code IN (:codes) AND NOT EXISTS (SELECT 1 FROM application_requirements r
              WHERE r.application_id=:id AND r.requirement_code=t.code AND r.status IN ('submitted','verified'))
            ORDER BY t.mandatory DESC,t.code
            """, Map.of("codes", requested, "id", app.get("id")));
        if (groups.isEmpty() && documents.isEmpty()) throw notOpened();

        var result = new LinkedHashMap<String, Object>();
        result.put("applicationNumber", app.get("application_number"));
        result.put("message", found.get("message"));
        result.put("expiresAt", found.get("expires_at"));
        result.put("documents", documents);
        result.put("details", groups.isEmpty() ? null : details(app, groups));
        return result;
    }

    private Map<String, Object> details(Map<String, Object> app, Set<String> groups) {
        app = withProfile(app);
        var answers = new LinkedHashMap<String, Object>();
        for (var detail : DETAILS) if (groups.contains(detail.group())) answers.put(detail.name(), answer(app, detail));
        var result = new LinkedHashMap<String, Object>();
        result.put("groups", groups);
        result.put("answers", answers);
        if (groups.contains("identity")) result.put("psaNumberOnFile", answers.put("psaBirthCertNo", null) != null);
        if (groups.contains("enrollment")) {
            answers.put("campusId", app.get("campus_id"));
            answers.put("termId", app.get("term_id"));
            answers.put("track", PublicEnrollmentService.trackOf(enrollment.requireProgram(number(app, "program_id"))));
            result.putAll(db.queryForMap("""
                SELECT c.name AS campus,concat(y.label,' / ',t.name) AS term FROM campuses c, academic_terms t JOIN academic_years y ON y.id=t.academic_year_id
                WHERE c.id=:campus AND t.id=:term
                """, Map.of("campus", app.get("campus_id"), "term", app.get("term_id"))));
        }
        return result;
    }

    public Map<String, Object> submit(String applicationNumber, String code, PublicEnrollmentController.PortalSubmissionInput input,
        List<String> documentCodes, List<MultipartFile> files) {
        var found = find(applicationNumber, code);
        long applicationId = number(found, "application_id"), id = number(found, "id");
        var groups = input == null ? Set.<String>of() : groups(found);
        validate(input, groups);
        // Before the transaction, so that a slow file scan holds no lock.
        var sent = uploads.validateAll(documentCodes, files, requested(found));

        transaction.executeWithoutResult(status -> save(applicationId, id, codes.hash(code), groups, input, sent));

        // The correction is saved now. Neither a full disk nor a mail server that is down may undo it or report it as failed.
        for (var upload : sent) {
            try {
                uploads.persistPrivateCopyIfConfigured(upload);
            } catch (ResponseStatusException e) {
                LOG.warn("The private copy of a corrected document for application {} was not written: {}", applicationId, e.getReason());
            }
        }
        notifications.notifyApplicationCorrected(applicationId, id);
        return Map.of("applicationNumber", found.get("application_number"), "receivedAt", Instant.now().toString());
    }

    private void save(long applicationId, long id, String hash, Set<String> groups, PublicEnrollmentController.PortalSubmissionInput input,
        List<HardenedUploadValidator.ValidatedUpload> sent) {
        enrollment.setActorIfPresent();
        db.queryForObject("SELECT pg_advisory_xact_lock(142014)", Map.of(), Object.class);
        var app = withProfile(db.queryForMap("SELECT * FROM applications WHERE id=:id FOR UPDATE", Map.of("id", applicationId)));
        var rows = db.queryForList("SELECT * FROM application_corrections WHERE id=:id AND token_hash=:hash AND status='open' AND expires_at>current_timestamp FOR UPDATE",
            Map.of("id", id, "hash", hash));
        if (rows.isEmpty()) throw notOpened();
        if (!stillOpen(app, groups(rows.getFirst()), requested(rows.getFirst()))) throw error(HttpStatus.CONFLICT, MOVED_ON);
        for (var upload : sent) {
            var document = document(applicationId, upload.code());
            if (ACCEPTED.contains(document.get("status")))
                throw error(HttpStatus.CONFLICT, "The registrar already accepted your " + document.get("name")
                    + ", so it is no longer needed. Remove that file, and send only if there is something else to correct.");
        }

        var changed = input == null ? Set.<String>of() : apply(app, input, groups);
        if (changed.isEmpty() && sent.isEmpty()) throw error(HttpStatus.BAD_REQUEST, "Change something or attach a document first.");

        boolean identity = changed.stream().anyMatch(IDENTITY::contains);
        if (identity) {
            app.put("status", duplicates.rescanCorrected(app));
            checkAgain(applicationId, null, "Applicant details changed. Check this document again.");
        } else if (changed.contains("voucher")) {
            checkAgain(applicationId, "VOUCHER", "Voucher type changed. Check this document again.");
        }
        for (var upload : sent) replace(applicationId, upload);
        recordFiles(app, sent);

        app.put("profile", encode(app.get("profile")));
        // One update for everything, so that the audit log holds the whole correction in one row.
        db.update("""
            UPDATE applications SET program_id=:program_id,category=:category,voucher_code=:voucher_code,lrn=:lrn,first_name=:first_name,middle_name=:middle_name,
              last_name=:last_name,birth_date=:birth_date,contact_phone=:contact_phone,email=:email,previous_school=:previous_school,status=:status,
              profile=CAST(:profile AS jsonb),version=version+1
            WHERE id=:id
            """, app);
        db.update("UPDATE application_corrections SET status='submitted',submitted_at=current_timestamp,token_hash=NULL,version=version+1 WHERE id=:id", Map.of("id", id));
    }

    /** Puts the corrected answers into the application row and returns the names of the details that really changed. */
    private Set<String> apply(Map<String, Object> app, PublicEnrollmentController.PortalSubmissionInput input, Set<String> groups) {
        var changed = new HashSet<String>();
        Map<String, Object> sent = json.convertValue(input, MAP);
        if (groups.contains("enrollment")) {
            if (number(app, "campus_id") != input.campusId() || number(app, "term_id") != input.termId())
                throw error(HttpStatus.BAD_REQUEST, "Campus and term cannot be changed here. Ask the registrar's office.");
            sent.put("voucher", enrollment.requireVoucher(input.voucher()));
        }
        Object oldCity = profile(app, "address", "city");
        for (var detail : DETAILS) {
            if (!groups.contains(detail.group())) continue;
            Object before = answer(app, detail);
            Object after = detail.name().equals("guardians") ? mergeGuardians(people(before), input.guardians()) : clean(detail.name(), sent.get(detail.name()));
            // The number on file is not shown to the applicant, so an empty box means keep it.
            if (Objects.equals(before, after) || after == null && detail.name().equals("psaBirthCertNo")) continue;
            changed.add(detail.name());
            if (detail.name().equals("birthDate")) after = java.sql.Date.valueOf(after.toString());
            if (detail.column() != null) app.put(detail.column(), after);
            else put(app, after, detail.profile());
        }
        if (groups.contains("enrollment")) {
            String track = enrollment.requireTrack(enrollment.requireProgram(input.programId()), input.track());
            if (changed.contains("programId")) put(app, track, "track");
        }
        // The portal fills the district from the city. Staff can type another one for section placement, and that one stays.
        Object district = clean("district", profile(app, "district"));
        if (changed.contains("cityMunicipality") && (district == null || district.equals(oldCity))) put(app, profile(app, "address", "city"), "district");
        return changed;
    }

    /** The people on file stay in their order. Only what the applicant changed about a person is replaced; new people go to the end. */
    private List<Map<String, Object>> mergeGuardians(List<Map<String, Object>> stored, List<Guardian> sent) {
        if (sent.size() < stored.size()) throw error(HttpStatus.BAD_REQUEST, "A person on file cannot be removed here. Ask the registrar's office.");
        var result = new ArrayList<Map<String, Object>>();
        for (int i = 0; i < sent.size(); i++) {
            Map<String, Object> typed = json.convertValue(sent.get(i), MAP);
            var person = new LinkedHashMap<String, Object>(i < stored.size() ? stored.get(i) : Map.of("primaryContact", i == 0));
            for (String key : PERSON) {
                Object value = clean(key, typed.get(key));
                if (!Objects.equals(value, clean(key, person.get(key)))) person.put(key, value);
            }
            result.add(person);
        }
        return result;
    }

    private void validate(PublicEnrollmentController.PortalSubmissionInput input, Set<String> groups) {
        if (groups.isEmpty()) return;
        var names = DETAILS.stream().filter(detail -> groups.contains(detail.group())).map(Detail::name).collect(Collectors.toSet());
        if (groups.contains("enrollment")) names.addAll(List.of("campusId", "termId", "track"));
        // Details that staff did not ask for are not sent, so their rules do not apply.
        validator.validate(input).stream().filter(v -> names.contains(v.getPropertyPath().iterator().next().getName()))
            .map(v -> v.getPropertyPath() + ": " + v.getMessage()).sorted().findFirst()
            .ifPresent(message -> { throw error(HttpStatus.BAD_REQUEST, message); });
    }

    /** Accepted documents were checked against the old details. The staff note is kept. */
    private void checkAgain(long applicationId, String code, String note) {
        var params = new HashMap<String, Object>(Map.of("id", applicationId, "note", note, "room", 2000 - note.length()));
        params.put("code", code);
        db.update("""
            UPDATE application_requirements SET status='pending',verified_by=NULL,verified_at=NULL,version=version+1,
              notes=left(coalesce(notes||chr(10),''),:room)||:note
            WHERE application_id=:id AND status IN ('submitted','verified') AND (CAST(:code AS text) IS NULL OR requirement_code=:code)
            """, params);
    }

    private void replace(long applicationId, HardenedUploadValidator.ValidatedUpload upload) {
        String note = "New file sent by the applicant.";
        Map<String, Object> params = Map.of("id", applicationId, "code", upload.code(), "key", upload.storageKey(), "filename", upload.originalFilename(),
            "note", note, "room", 2000 - note.length(), "content", upload.content());
        db.update("""
            INSERT INTO application_requirements AS r(application_id,requirement_code,status,storage_key,original_filename,notes,version)
            VALUES(:id,:code,'pending',:key,:filename,:note,1)
            ON CONFLICT(application_id,requirement_code) DO UPDATE SET status='pending',storage_key=:key,original_filename=:filename,
              verified_by=NULL,verified_at=NULL,version=r.version+1,notes=left(coalesce(r.notes||chr(10),''),:room)||:note
            """, params);
        db.update("""
            INSERT INTO portal_requirement_attachments(application_id,requirement_code,content) VALUES(:id,:code,:content)
            ON CONFLICT(application_id,requirement_code) DO UPDATE SET content=:content,created_by=NULL,created_at=current_timestamp
            """, params);
    }

    private void recordFiles(Map<String, Object> app, List<HardenedUploadValidator.ValidatedUpload> sent) {
        if (sent.isEmpty()) return;
        var files = new ArrayList<Object>(profile(app, "uploadedDocuments") instanceof List<?> stored ? stored : List.of());
        for (var upload : sent) {
            files.removeIf(file -> file instanceof Map<?, ?> entry && upload.code().equals(entry.get("code")));
            files.add(PublicEnrollmentService.uploadedDocument(upload, Instant.now()));
        }
        put(app, files, "uploadedDocuments");
    }

    /** One query for every number and code, right or wrong, and nothing is written when it finds nothing. */
    private Map<String, Object> find(String applicationNumber, String code) {
        codes.requireSecret("Corrections are not available right now. Ask the registrar's office.");
        var rows = db.queryForList("""
            SELECT c.*,a.application_number FROM application_corrections c JOIN applications a ON a.id=c.application_id
            WHERE c.token_hash=:hash AND lower(a.application_number)=lower(:number) AND c.status='open' AND c.expires_at>current_timestamp
            """, Map.of("hash", codes.hash(code), "number", applicationNumber == null ? "" : applicationNumber.trim()));
        if (rows.isEmpty()) throw notOpened();
        return rows.getFirst();
    }

    private ResponseStatusException notOpened() {
        return error(HttpStatus.NOT_FOUND, NOT_OPENED);
    }

    // ---- Shared ----

    /** Details until a student record exists, documents until enrollment is confirmed. */
    private boolean stillOpen(Map<String, Object> app, Set<String> groups, Set<String> requested) {
        boolean unreviewed = UNREVIEWED.contains(app.get("status"));
        return (groups.isEmpty() || unreviewed && app.get("student_id") == null)
            && (requested.isEmpty() || unreviewed || "pre_enlisted".equals(app.get("status")));
    }

    private Map<String, Object> scoped(long id, boolean lock) {
        var rows = db.queryForList("SELECT * FROM applications WHERE id=:id AND campus_id IN (:scope)" + (lock ? " FOR UPDATE" : ""),
            Map.of("id", id, "scope", accessPolicy.campuses("enrollment.manage")));
        if (rows.isEmpty()) throw error(HttpStatus.NOT_FOUND, "Application not found.");
        return rows.getFirst();
    }

    private void actor() {
        var staff = (StaffIdentity) SecurityContextHolder.getContext().getAuthentication().getPrincipal();
        db.queryForObject("SELECT set_config('app.actor_id',:actor,true)", Map.of("actor", Long.toString(staff.userId())), String.class);
    }

    private Map<String, Object> document(long applicationId, String code) {
        var rows = db.queryForList("""
            SELECT t.name,coalesce(r.status,'pending') AS status FROM requirement_types t
            LEFT JOIN application_requirements r ON r.requirement_code=t.code AND r.application_id=:id WHERE t.code=:code
            """, Map.of("id", applicationId, "code", code));
        return rows.isEmpty() ? null : rows.getFirst();
    }

    private Set<String> groups(Map<String, Object> correction) {
        return decode(correction.get("detail_groups"), new TypeReference<LinkedHashSet<String>>() {});
    }

    private Set<String> requested(Map<String, Object> correction) {
        return decode(correction.get("requirement_codes"), new TypeReference<LinkedHashSet<String>>() {});
    }

    private static final TypeReference<Map<String, Object>> MAP = new TypeReference<>() {};
    private static final List<String> PERSON = List.of("fullName", "relationship", "phone", "address");

    private Map<String, Object> withProfile(Map<String, Object> app) {
        app.put("profile", decode(app.get("profile"), MAP));
        return app;
    }

    /** The stored answer in the form the applicant sees, for a table row or its copy in the audit log. */
    private Object answer(Map<String, Object> app, Detail detail) {
        Object value = clean(detail.name(), detail.column() != null ? app.get(detail.column()) : profile(app, detail.profile()));
        // Staff intake does not ask this question. The LRN answers it.
        return value == null && detail.name().equals("lrnStatus") ? app.get("lrn") == null ? "no" : "yes" : value;
    }

    /** Values that mean the same come out the same: blank and missing, 11 and Grade 11, no voucher and REGULAR. */
    private Object clean(String name, Object value) {
        if (name.equals("guardians")) return value == null ? List.of() : value;
        if (name.equals("learningModalities")) return value instanceof List<?> list ? list : List.of();
        if (name.equals("indigenousPeople")) return Boolean.TRUE.equals(value);
        if (name.equals("programId")) return ((Number) value).longValue();
        String text = value == null || value.toString().isBlank() ? null : value.toString().trim();
        if (name.equals("voucher")) return text == null ? "REGULAR" : text;
        if (name.equals("gradeLevel") && text != null) return text.replaceFirst("(?i)^(?:grade\\s+)?(\\d+)$", "Grade $1");
        return text;
    }

    private Object profile(Map<String, Object> app, String... path) {
        Object value = app.get("profile");
        for (String key : path) value = value instanceof Map<?, ?> map ? map.get(key) : null;
        return value;
    }

    @SuppressWarnings("unchecked")
    private void put(Map<String, Object> app, Object value, String... path) {
        var target = (Map<String, Object>) app.get("profile");
        for (int i = 0; i < path.length - 1; i++) target = (Map<String, Object>) target.computeIfAbsent(path[i], key -> new LinkedHashMap<String, Object>());
        target.put(path[path.length - 1], value);
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> people(Object guardians) {
        return (List<Map<String, Object>>) guardians;
    }

    private long number(Map<String, Object> row, String key) {
        return ((Number) row.get(key)).longValue();
    }

    private String encode(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (Exception e) {
            throw new IllegalStateException("Correction data could not be written", e);
        }
    }

    private <T> T decode(Object value, TypeReference<T> type) {
        try {
            return json.readValue(value.toString(), type);
        } catch (Exception e) {
            throw new IllegalStateException("Stored correction data could not be read", e);
        }
    }
}
