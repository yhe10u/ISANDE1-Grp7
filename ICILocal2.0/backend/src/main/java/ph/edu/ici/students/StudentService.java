package ph.edu.ici.students;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import ph.edu.ici.auth.StaffIdentity;
import ph.edu.ici.auth.AccessPolicy;
import ph.edu.ici.enrollment.IdentityMatcher;

@Service
public class StudentService {
    private final NamedParameterJdbcTemplate db;
    private final AccessPolicy accessPolicy;
    private final ObjectMapper json;
    public StudentService(NamedParameterJdbcTemplate db,ObjectMapper json,AccessPolicy accessPolicy){this.accessPolicy=accessPolicy;this.db=db;this.json=json;}
    private StaffIdentity identity(){return (StaffIdentity)SecurityContextHolder.getContext().getAuthentication().getPrincipal();}
    private List<Long> campuses(){return accessPolicy.campuses("enrollment.manage");}
    private void campus(long id){if(!campuses().contains(id))throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Your account cannot manage students at this campus.");}
    private ResponseStatusException invalid(String message){return new ResponseStatusException(HttpStatus.BAD_REQUEST,message);}
    private String text(String value){return value==null||value.isBlank()?null:value.trim();}
    private String encode(Object value){try{return json.writeValueAsString(value);}catch(JsonProcessingException e){throw invalid("Invalid address.");}}
    private Map<String,Object> fields(StudentInput input){
        Map<String,Object> p=new HashMap<>();
        p.put("campus",input.campusId());p.put("program",input.programId());p.put("voucher",input.voucherCode());p.put("track",input.track());
        p.put("lrn",input.lrn());p.put("first",input.firstName().trim());p.put("middle",text(input.middleName()));p.put("last",input.lastName().trim());p.put("suffix",text(input.suffix()));
        p.put("birth",input.birthDate());p.put("sex",text(input.sex()));p.put("phone",text(input.phone()));p.put("email",text(input.email()));p.put("address",encode(input.address()));
        p.put("school",text(input.previousSchoolName()));p.put("schoolId",text(input.previousSchoolId()));p.put("schoolAddress",text(input.previousSchoolAddress()));p.put("income",text(input.householdIncomeBracket()));p.put("active",input.active());
        return p;
    }
    private void validate(StudentInput input){
        campus(input.campusId());
        if(input.guardians().stream().filter(StudentInput.Guardian::primaryContact).count()>1)throw invalid("Choose at most one primary guardian.");
        if(!Boolean.TRUE.equals(db.queryForObject("SELECT EXISTS(SELECT 1 FROM campuses WHERE id=:id AND active)",Map.of("id",input.campusId()),Boolean.class)))throw invalid("Select an active campus.");
        var programs=db.queryForList("SELECT code,category FROM programs WHERE id=:id",Map.of("id",input.programId()));
        if(programs.isEmpty())throw invalid("Select an existing program.");
        var program=programs.getFirst();String code=(String)program.get("code");
        String expected=trackFor((String)program.get("category"),code);
        if(!expected.equals(input.track()))throw invalid("Track must match the selected program.");
    }
    /** Track implied by a program; shared with the legacy import so both derive it identically. */
    public static String trackFor(String category,String programCode){return "TVET".equals(category)?"TVET":programCode.startsWith("TVL_")?"TVL":"ACADEMIC";}
    private void actor(){db.queryForObject("SELECT set_config('app.actor_id',:actor,true)",Map.of("actor",Long.toString(identity().userId())),String.class);}
    private Map<String,Object> decode(Map<String,Object> row){
        try{row.put("address",json.readValue(row.get("address").toString(),Map.class));}catch(Exception e){throw new IllegalStateException("Stored address is invalid",e);}
        return row;
    }
    public Map<String,Object> get(long id){
        List<Long> scope=campuses();if(scope.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Student not found.");
        var rows=db.queryForList("SELECT * FROM students WHERE id=:id AND campus_id IN (:campuses)",Map.of("id",id,"campuses",scope));
        if(rows.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Student not found.");
        Map<String,Object> row=decode(rows.getFirst());
        var latestVoucher=db.queryForList("""
            SELECT a.voucher_code, ar.status AS voucher_status
            FROM applications a
            LEFT JOIN application_requirements ar ON ar.application_id=a.id AND ar.requirement_code='VOUCHER'
            WHERE a.student_id=:id
            ORDER BY a.status IN ('rejected','withdrawn'),
              EXISTS(SELECT 1 FROM enrollments e WHERE e.application_id=a.id AND e.status='provisional'), -- a held place is not the current term yet
              a.submitted_at DESC NULLS LAST, a.id DESC LIMIT 1
            """,Map.of("id",id));
        String voucherCode=(String)row.get("voucher_code");
        String recordedStatus=latestVoucher.isEmpty()?null:(String)latestVoucher.getFirst().get("voucher_status");
        if(voucherCode==null&&!latestVoucher.isEmpty())voucherCode=(String)latestVoucher.getFirst().get("voucher_code");
        String voucherStatus=recordedStatus!=null?recordedStatus:(voucherCode!=null&&Set.of("QVR","ESC","ALS").contains(voucherCode)?"pending":"not_applicable");
        row.put("voucher_status",voucherStatus);
        row.put("guardians",db.queryForList("SELECT id,full_name,relationship,phone,address,is_primary FROM guardians WHERE student_id=:id ORDER BY is_primary DESC,id",Map.of("id",id)));return row;
    }
    public Map<String,Object> list(String search,Long campusId,Long programId,String voucher,Boolean active,int page,int size){
        if(page<0||size<1||size>100||page>1000000||search.length()>150)throw invalid("Use a nonnegative page, a size of 1 to 100 and a search of at most 150 characters.");
        if(campusId!=null)campus(campusId);
        List<Long> scope=campusId==null?campuses():List.of(campusId);
        if(scope.isEmpty())return Map.of("items",List.of(),"total",0,"page",page,"size",size);
        Map<String,Object> p=new HashMap<>();p.put("campuses",scope);p.put("limit",size);p.put("offset",(long)page*size);
        String where=" WHERE campus_id IN (:campuses)";
        if(!search.isBlank()){
            String q=search.trim().replace("!","!!").replace("%","!%").replace("_","!_");p.put("query","%"+q+"%");
            where+=" AND (concat_ws(' ',first_name,middle_name,last_name) ILIKE :query ESCAPE '!' OR lrn LIKE :query ESCAPE '!' OR student_number ILIKE :query ESCAPE '!')";
        }
        if(programId!=null){where+=" AND program_id=:program";p.put("program",programId);}
        if(voucher!=null){if(!List.of("QVR","ESC","ALS","REGULAR").contains(voucher))throw invalid("Invalid voucher filter.");where+=" AND voucher_code=:voucher";p.put("voucher",voucher);}
        if(active!=null){where+=" AND active=:active";p.put("active",active);}
        long total=db.queryForObject("SELECT count(*) FROM students"+where,p,Long.class);
        var rows=db.queryForList("SELECT id,student_number,lrn,first_name,middle_name,last_name,campus_id,program_id,voucher_code,active,version FROM students"+where+" ORDER BY last_name,first_name,id LIMIT :limit OFFSET :offset",p);
        return Map.of("items",rows,"total",total,"page",page,"size",size);
    }
    @Transactional public Map<String,Object> create(StudentInput input){return create(input,"STU-"+UUID.randomUUID());}
    /** Creates a student with a caller-supplied student number (legacy imports keep the legacy number). */
    @Transactional public Map<String,Object> create(StudentInput input,String studentNumber){
        validate(input);actor();var p=fields(input);p.put("number",studentNumber);
        long id=db.queryForObject("INSERT INTO students(student_number,campus_id,program_id,voucher_code,track,lrn,first_name,middle_name,last_name,suffix,birth_date,sex,phone,email,address,previous_school_name,previous_school_id,previous_school_address,household_income_bracket,active) VALUES (:number,:campus,:program,:voucher,:track,:lrn,:first,:middle,:last,:suffix,:birth,:sex,:phone,:email,CAST(:address AS jsonb),:school,:schoolId,:schoolAddress,:income,:active) RETURNING id",p,Long.class);
        guardians(id,input.guardians());return get(id);
    }
    @Transactional public Map<String,Object> update(long id,StudentInput input){
        var existing=get(id);validate(input);
        if(((Number)existing.get("campus_id")).longValue()!=input.campusId())throw new ResponseStatusException(HttpStatus.CONFLICT,"Use the transfer workflow to change a student's campus.");
        if(input.version()==null)throw invalid("Record version is required for updates.");
        if(((Number)existing.get("version")).intValue()!=input.version())throw stale();
        if(!Objects.equals(existing.get("active"),input.active()))throw invalid("Archive or restore the student with a reason instead.");
        actor();var p=fields(input);p.put("id",id);p.put("version",input.version());
        var identity=new HashMap<String,Object>();identity.put("first_name",p.get("first"));identity.put("middle_name",p.get("middle"));identity.put("last_name",p.get("last"));identity.put("suffix",p.get("suffix"));identity.put("birth_date",p.get("birth"));identity.put("sex",p.get("sex"));identity.put("lrn",p.get("lrn"));
        if(IDENTITY.stream().anyMatch(field->differs(existing.get(field),identity.get(field))))throw invalid("Use the details correction and give a reason to change a name, birth date, sex or LRN.");
        int count=db.update("UPDATE students SET program_id=:program,voucher_code=:voucher,track=:track,lrn=:lrn,first_name=:first,middle_name=:middle,last_name=:last,suffix=:suffix,birth_date=:birth,sex=:sex,phone=:phone,email=:email,address=CAST(:address AS jsonb),previous_school_name=:school,previous_school_id=:schoolId,previous_school_address=:schoolAddress,household_income_bracket=:income,active=:active,correction_reason=NULL,version=version+1 WHERE id=:id AND version=:version",p);
        if(count==0)throw stale();
        if(guardiansDiffer(existing,input.guardians()))replaceGuardians(id,input.guardians());
        return get(id);
    }
    private void guardians(long id,List<StudentInput.Guardian> guardians){
        for(var guardian:guardians){Map<String,Object> p=new HashMap<>();p.put("id",id);p.put("name",guardian.fullName().trim());p.put("relationship",guardian.relationship().trim());p.put("phone",text(guardian.phone()));p.put("address",text(guardian.address()));p.put("primary",guardian.primaryContact());
            db.update("INSERT INTO guardians(student_id,full_name,relationship,phone,address,is_primary) VALUES (:id,:name,:relationship,:phone,:address,:primary)",p);}
    }
    /**
     * Archives a student who left or graduated, or brings the record back. Nothing is deleted: grades and documents stay available.
     * A student who still holds a place, or whose application is still open, in a term that has not ended cannot be archived.
     */
    @Transactional public Map<String,Object> standing(long id,boolean active,StudentController.StandingInput input){
        get(id);   // 404 outside the caller's campuses, before any lock
        actor();lock(id);
        var student=get(id);
        if(((Number)student.get("version")).intValue()!=input.version())throw stale();
        if(Boolean.valueOf(active).equals(student.get("active")))throw new ResponseStatusException(HttpStatus.CONFLICT,active?"This student is already active.":"This student is already archived.");
        if(!active)notInUse(id);
        db.update("UPDATE students SET active=:active,correction_reason=:reason,version=version+1 WHERE id=:id",Map.of("active",active,"reason",input.reason().trim(),"id",id));
        return get(id);
    }
    private void notInUse(long id){
        String open=" JOIN academic_terms t ON t.id=x.term_id JOIN academic_years y ON y.id=t.academic_year_id WHERE x.student_id=:id AND t.ends_on>=(now() AT TIME ZONE 'Asia/Manila')::date AND ";
        for(var place:db.queryForList("SELECT x.status,y.label||', '||t.name AS term FROM enrollments x"+open+"x.status IN ('provisional','enrolled') ORDER BY t.starts_on,x.id LIMIT 1",Map.of("id",id)))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"enrolled".equals(place.get("status"))
                ?"This student is enrolled in "+place.get("term")+". Complete a withdrawal first, or archive the record after the term ends."
                :"This student holds a place in "+place.get("term")+". Give back the place first.");
        for(var application:db.queryForList("SELECT x.application_number,y.label||', '||t.name AS term FROM applications x"+open+"x.status IN ('submitted','duplicate_flag','under_review','pre_enlisted') ORDER BY t.starts_on,x.id LIMIT 1",Map.of("id",id)))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Application "+application.get("application_number")+" for "+application.get("term")+" is still open. Close it first, or archive the record after the term ends.");
    }
    /** Lock order shared with intake, linking and confirmation: advisory lock 142014, applications by id, then students. */
    private void lock(long id){
        db.queryForObject("SELECT pg_advisory_xact_lock(142014)",Map.of(),Object.class);
        db.queryForList("SELECT id FROM applications WHERE student_id=:id ORDER BY id FOR UPDATE",Map.of("id",id));
        db.queryForList("SELECT id FROM students WHERE id=:id FOR UPDATE",Map.of("id",id));
    }

    // ---- Corrections -------------------------------------------------------------------------------------------
    /** These print on Form 137 and the TOR or identify the learner, so changing one needs a written reason. */
    private static final List<String> IDENTITY=List.of("first_name","middle_name","last_name","suffix","birth_date","sex","lrn");
    /** The part of the identity that applications hold in their own columns. */
    private static final List<String> APPLICATION_IDENTITY=List.of("first_name","middle_name","last_name","birth_date","lrn");
    /** Shown with old and new value in the change history. Any other changed column is only named. */
    private static final List<String> SHOWN=List.of("active","first_name","middle_name","last_name","suffix","birth_date","sex","lrn","phone","email","address","previous_school_name","previous_school_id","previous_school_address");
    private static final Set<String> BOOKKEEPING=Set.of("version","correction_reason","created_at","created_by","updated_at","updated_by");
    private static final List<String> ADDRESS=List.of("street","barangay","city","province","postalCode");

    private ResponseStatusException stale(){return new ResponseStatusException(HttpStatus.CONFLICT,"This student changed in another session. Reload before saving.");}
    /** Blank and null are the same, and dates compare by their ISO text. */
    private boolean differs(Object left,Object right){return !Objects.equals(text(Objects.toString(left,null)),text(Objects.toString(right,null)));}
    private String addressText(Object address){
        if(!(address instanceof Map<?,?> parts))return null;
        return text(ADDRESS.stream().map(part->text(Objects.toString(parts.get(part),null))).filter(Objects::nonNull).collect(Collectors.joining(", ")));
    }
    private Map<String,Object> addressParts(StudentInput.Address value){
        var parts=new LinkedHashMap<String,Object>();parts.put("street",text(value.street()));parts.put("barangay",text(value.barangay()));parts.put("city",text(value.city()));parts.put("province",text(value.province()));parts.put("postalCode",text(value.postalCode()));return parts;
    }
    private boolean complete(Map<String,Object> address){return List.of("street","barangay","city","province").stream().allMatch(part->address.get(part)!=null);}
    private boolean guardiansDiffer(Map<String,Object> student,List<StudentInput.Guardian> input){
        @SuppressWarnings("unchecked") var stored=((List<Map<String,Object>>)student.get("guardians")).stream()
            .map(g->Arrays.asList(text((String)g.get("full_name")),text((String)g.get("relationship")),text((String)g.get("phone")),text((String)g.get("address")),g.get("is_primary"))).toList();
        var given=input.stream().sorted(Comparator.comparing(StudentInput.Guardian::primaryContact).reversed())   // stored order: primary first
            .map(g->Arrays.<Object>asList(text(g.fullName()),text(g.relationship()),text(g.phone()),text(g.address()),g.primaryContact())).toList();
        return !stored.equals(given);
    }
    private void replaceGuardians(long id,List<StudentInput.Guardian> input){db.update("DELETE FROM guardians WHERE student_id=:id",Map.of("id",id));guardians(id,input);}

    /** Corrects one student's personal details and carries the correction to that student's own applications. */
    @Transactional public Map<String,Object> correctDetails(long id,StudentDetailsInput input){
        get(id);   // 404 outside the caller's campuses, before any lock
        if(input.guardians().stream().filter(StudentInput.Guardian::primaryContact).count()>1)throw invalid("Choose at most one primary guardian.");
        actor();lock(id);
        var before=get(id);
        if(((Number)before.get("version")).intValue()!=input.version())throw stale();

        var after=new LinkedHashMap<String,Object>();
        after.put("first_name",text(input.firstName()));after.put("middle_name",text(input.middleName()));after.put("last_name",text(input.lastName()));after.put("suffix",text(input.suffix()));
        after.put("birth_date",input.birthDate());after.put("sex",text(input.sex()));after.put("lrn",input.lrn());after.put("phone",text(input.phone()));after.put("email",text(input.email()));
        after.put("previous_school_name",text(input.previousSchoolName()));after.put("previous_school_id",text(input.previousSchoolId()));after.put("previous_school_address",text(input.previousSchoolAddress()));
        var changed=after.keySet().stream().filter(field->differs(before.get(field),after.get(field))).collect(Collectors.toCollection(LinkedHashSet::new));
        var address=addressParts(input.address());
        boolean addressChanged=ADDRESS.stream().anyMatch(part->differs(before.get("address") instanceof Map<?,?> old?old.get(part):null,address.get(part)));
        boolean guardiansChanged=guardiansDiffer(before,input.guardians());
        // Only when asked, because the application may hold the right value where the student record has none.
        boolean correctApplications=Boolean.TRUE.equals(input.correctApplications())&&!applicationsWithOtherDetails(id,after).isEmpty();
        if(changed.isEmpty()&&!addressChanged&&!guardiansChanged&&!correctApplications)return Map.of("student",before,"similarStudents",List.of(),"similarElsewhere",0);

        String reason=text(input.reason()),suffix=(String)after.get("suffix"),first=(String)after.get("first_name"),last=(String)after.get("last_name");
        if(reason==null&&(correctApplications||IDENTITY.stream().anyMatch(changed::contains)))throw invalid("Give a reason for changing the name, birth date, sex or LRN.");
        if(changed.contains("suffix")&&suffix!=null&&StudentSuffix.clean(suffix,first,last)==null
            ||(changed.contains("first_name")||changed.contains("last_name"))&&StudentSuffix.repeats(suffix,first,last))
            throw invalid("Use Jr., Sr. or II to VIII as the suffix. Leave it blank if the name already ends with it.");
        if(changed.contains("sex")&&after.get("sex")!=null&&!List.of("Male","Female","Prefer not to say").contains(after.get("sex")))throw invalid("Choose Male or Female.");
        if(addressChanged&&addressText(address)!=null&&!complete(address))throw invalid("Enter the street, barangay, city and province, or leave the whole address blank.");
        if(changed.contains("lrn")&&after.get("lrn")!=null)lrnIsFree(id,input.lrn());

        var p=new HashMap<String,Object>(after);p.put("id",id);p.put("version",input.version());p.put("reason",reason);p.put("address",encode(address));
        var sets=changed.stream().map(field->field+"=:"+field).collect(Collectors.toCollection(ArrayList::new));
        if(addressChanged)sets.add("address=CAST(:address AS jsonb)");
        sets.add("correction_reason=:reason");sets.add("version=version+1");
        if(db.update("UPDATE students SET "+String.join(",",sets)+" WHERE id=:id AND version=:version",p)==0)throw stale();
        if(guardiansChanged)replaceGuardians(id,input.guardians());
        var carried=new LinkedHashSet<>(changed);if(correctApplications)carried.addAll(APPLICATION_IDENTITY);
        carryToApplications(before,carried,p,correctApplications?newestApplication(id):null);

        var student=get(id);var similar=new ArrayList<Map<String,Object>>();int elsewhere=0;
        if(changed.contains("first_name")||changed.contains("last_name")||changed.contains("birth_date")){
            for(var other:db.queryForList("SELECT id,campus_id,student_number,first_name,last_name,birth_date,concat_ws(' ',first_name,middle_name,last_name,suffix) AS name FROM students WHERE birth_date=:birth_date AND id<>:id ORDER BY id",p)){
                if(!IdentityMatcher.sameNameDob(student,other))continue;
                if(inScope(other))similar.add(Map.of("id",other.get("id"),"studentNumber",other.get("student_number"),"name",other.get("name")));else elsewhere++;
            }
        }
        return Map.of("student",student,"similarStudents",similar,"similarElsewhere",elsewhere);
    }
    private boolean inScope(Map<String,Object> student){return student.get("campus_id")!=null&&campuses().contains(((Number)student.get("campus_id")).longValue());}
    private void lrnIsFree(long id,String lrn){
        var owners=db.queryForList("SELECT campus_id,student_number,concat_ws(' ',first_name,middle_name,last_name,suffix) AS name FROM students WHERE lrn=:lrn AND id<>:id",Map.of("lrn",lrn,"id",id));
        if(owners.isEmpty())return;
        var owner=owners.getFirst();
        throw new ResponseStatusException(HttpStatus.CONFLICT,"Another student record"+(inScope(owner)?", "+owner.get("name")+" ("+owner.get("student_number")+"),":"")+" already has this LRN. Check both records before changing it.");
    }
    /** The application that staff contact the family with. Older ones keep the phone and email of their time. */
    private Object newestApplication(long id){
        return db.queryForList("SELECT id FROM applications WHERE student_id=:id AND status NOT IN ('rejected','withdrawn') ORDER BY submitted_at DESC NULLS LAST,id DESC LIMIT 1",Map.of("id",id))
            .stream().map(row->row.get("id")).findFirst().orElse(null);
    }
    /** Two filled-in contacts that are not the same. 0917 and +63 917 are one number, and capital letters do not matter in an email. */
    private boolean otherContact(Object left,Object right){
        String a=text(Objects.toString(left,null)),b=text(Objects.toString(right,null));
        return a!=null&&b!=null&&!contactKey(a).equals(contactKey(b));
    }
    private String contactKey(String value){
        if(value.contains("@"))return value.toLowerCase(Locale.ROOT);
        String digits=value.replaceAll("[^0-9]","");return digits.length()>10?digits.substring(digits.length()-10):digits;
    }
    /** The student's own applications that hold another name, birth date or LRN, with the values they hold. The newest one is also compared by phone and email. */
    private List<Map<String,Object>> applicationsWithOtherDetails(long id,Map<String,Object> student){
        var result=new ArrayList<Map<String,Object>>();Object newest=newestApplication(id);
        for(var application:db.queryForList("SELECT id,application_number,first_name,middle_name,last_name,birth_date,lrn,contact_phone AS phone,email FROM applications WHERE student_id=:id AND status<>'rejected' ORDER BY id",Map.of("id",id))){
            var fields=new ArrayList<Map<String,Object>>();
            for(String field:APPLICATION_IDENTITY)if(differs(student.get(field),application.get(field))){var other=new LinkedHashMap<String,Object>();other.put("field",field);other.put("value",application.get(field));fields.add(other);}
            if(application.get("id").equals(newest))for(String field:List.of("phone","email"))if(otherContact(student.get(field),application.get(field)))fields.add(Map.of("field",field,"value",application.get(field)));
            if(!fields.isEmpty())result.add(Map.of("id",application.get("id"),"applicationNumber",application.get("application_number"),"fields",fields));
        }
        return result;
    }
    /**
     * Lists, search and duplicate checks read applications, so a corrected name, birth date or LRN is copied there. A phone or
     * email is copied only where the application still holds the old one, because the application may have a newer contact.
     * {@code match} is the application that staff chose to match to the student record: it also gets the phone and email on record.
     */
    private void carryToApplications(Map<String,Object> before,Set<String> changed,Map<String,Object> p,Object match){
        var sets=new ArrayList<String>();var differs=new ArrayList<String>();
        for(String field:APPLICATION_IDENTITY)if(changed.contains(field)){
            String value="CAST(:"+field+" AS "+("birth_date".equals(field)?"date":"text")+")";
            sets.add(field+"="+value);differs.add(field+" IS DISTINCT FROM "+value);
        }
        for(var contact:List.of(Map.entry("phone","contact_phone"),Map.entry("email","email"))){
            String field=contact.getKey(),column=contact.getValue(),value="CAST(:"+field+" AS text)";var where=new ArrayList<String>();
            if(changed.contains(field)){where.add("nullif(btrim("+column+"),'') IS NOT DISTINCT FROM CAST(:old_"+field+" AS text)");p.put("old_"+field,text((String)before.get(field)));}
            if(match!=null&&p.get(field)!=null){where.add("id=:match");p.put("match",match);}
            if(where.isEmpty())continue;
            String applies="("+String.join(" OR ",where)+")";
            sets.add(column+"=CASE WHEN "+applies+" THEN "+value+" ELSE "+column+" END");differs.add("("+applies+" AND "+column+" IS DISTINCT FROM "+value+")");
        }
        if(!sets.isEmpty())db.update("UPDATE applications SET "+String.join(",",sets)+",version=version+1 WHERE student_id=:id AND status<>'rejected' AND ("+String.join(" OR ",differs)+")",p);
    }
    /**
     * Fills a blank address, and blank previous school details when the school is the same, from an accepted application. Never
     * overwrites, and never fills the suffix or LRN of an existing student, which need a person's decision. The caller holds the locks.
     */
    @Transactional public void fillBlanks(long id,StudentInput.Address given,String school,String schoolId,String schoolAddress,String applicationNumber){
        var student=get(id);var address=addressParts(given);var sets=new ArrayList<String>();var p=new HashMap<String,Object>();
        if(addressText(student.get("address"))==null&&complete(address)){sets.add("address=CAST(:address AS jsonb)");p.put("address",encode(address));}
        if(text(school)!=null&&school.trim().equalsIgnoreCase(text((String)student.get("previous_school_name")))){
            if(text((String)student.get("previous_school_id"))==null&&text(schoolId)!=null){sets.add("previous_school_id=:schoolId");p.put("schoolId",text(schoolId));}
            if(text((String)student.get("previous_school_address"))==null&&text(schoolAddress)!=null){sets.add("previous_school_address=:schoolAddress");p.put("schoolAddress",text(schoolAddress));}
        }
        if(sets.isEmpty())return;
        actor();p.put("id",id);p.put("reason","Filled from application "+applicationNumber);
        db.update("UPDATE students SET "+String.join(",",sets)+",correction_reason=:reason,version=version+1 WHERE id=:id",p);
    }
    /** What changed, by whom and why, plus issued documents and applications that show other identity details. */
    @Transactional(readOnly=true) public Map<String,Object> changes(long id){
        var student=get(id);
        var rows=db.queryForList("""
            SELECT l.occurred_at,u.full_name AS actor,l.old_data::text AS old_data,l.new_data::text AS new_data,
              -- Guardians and applications are saved in the same transaction, so their audit rows carry the same staff member and time.
              EXISTS(SELECT 1 FROM audit_logs g WHERE g.actor_id=l.actor_id AND g.occurred_at=l.occurred_at AND g.table_name='guardians'
                     AND coalesce(g.new_data,g.old_data)->>'student_id'=:student) AS guardians,
              EXISTS(SELECT 1 FROM audit_logs a WHERE a.actor_id=l.actor_id AND a.occurred_at=l.occurred_at AND a.table_name='applications' AND a.operation='UPDATE'
                     AND a.new_data->>'student_id'=:student
                     AND ROW(a.old_data->>'first_name',a.old_data->>'middle_name',a.old_data->>'last_name',a.old_data->>'birth_date',a.old_data->>'lrn',a.old_data->>'contact_phone',a.old_data->>'email')
                         IS DISTINCT FROM ROW(a.new_data->>'first_name',a.new_data->>'middle_name',a.new_data->>'last_name',a.new_data->>'birth_date',a.new_data->>'lrn',a.new_data->>'contact_phone',a.new_data->>'email')) AS applications
            FROM audit_logs l LEFT JOIN users u ON u.id=l.actor_id
            WHERE l.table_name='students' AND l.operation='UPDATE' AND l.record_id=jsonb_build_object('id',CAST(:id AS bigint))::text
            ORDER BY l.occurred_at DESC,l.id DESC LIMIT 50
            """,Map.of("id",id,"student",Long.toString(id)));
        var items=new ArrayList<Map<String,Object>>();
        for(var row:rows){
            var before=object(row.get("old_data"));var after=object(row.get("new_data"));var fields=new ArrayList<Map<String,Object>>();
            for(String field:SHOWN){
                Object from="address".equals(field)?addressText(before.get(field)):before.get(field),to="address".equals(field)?addressText(after.get(field)):after.get(field);
                if(differs(from,to)){var change=new LinkedHashMap<String,Object>();change.put("field",field);change.put("from",from);change.put("to",to);fields.add(change);}
            }
            for(String field:after.keySet())if(!SHOWN.contains(field)&&!BOOKKEEPING.contains(field)&&differs(before.get(field),after.get(field)))fields.add(Map.of("field",field));
            boolean guardians=Boolean.TRUE.equals(row.get("guardians")),applications=Boolean.TRUE.equals(row.get("applications"));
            if(fields.isEmpty()&&!guardians&&!applications)continue;
            var item=new LinkedHashMap<String,Object>();item.put("occurredAt",row.get("occurred_at"));item.put("actor",row.get("actor"));item.put("reason",after.get("correction_reason"));item.put("fields",fields);item.put("guardiansChanged",guardians);item.put("applicationsCorrected",applications);items.add(item);
        }
        var documentCampuses=accessPolicy.campuses("documents.manage");
        var documents=documentCampuses.isEmpty()?List.of():db.queryForList("""
            SELECT d.id,d.document_type AS "documentType",d.generated_at AS "generatedAt"
            FROM official_document_generations d JOIN students s ON s.id=d.student_id CROSS JOIN LATERAL (SELECT d.snapshot->'student' AS printed) x
            WHERE d.student_id=:id AND d.campus_id IN (:campuses) AND (
              nullif(btrim(x.printed->>'first_name'),'') IS DISTINCT FROM nullif(btrim(s.first_name),'')
              OR nullif(btrim(x.printed->>'middle_name'),'') IS DISTINCT FROM nullif(btrim(s.middle_name),'')
              OR nullif(btrim(x.printed->>'last_name'),'') IS DISTINCT FROM nullif(btrim(s.last_name),'')
              OR nullif(btrim(x.printed->>'suffix'),'') IS DISTINCT FROM nullif(btrim(s.suffix),'')
              OR nullif(btrim(x.printed->>'sex'),'') IS DISTINCT FROM nullif(btrim(s.sex),'')
              OR nullif(btrim(x.printed->>'lrn'),'') IS DISTINCT FROM s.lrn
              OR CAST(x.printed->>'birth_date' AS date) IS DISTINCT FROM s.birth_date)
            ORDER BY d.generated_at DESC,d.id
            """,Map.of("id",id,"campuses",documentCampuses));
        return Map.of("items",items,"documentsWithOldDetails",documents,"applicationsWithOtherDetails",applicationsWithOtherDetails(id,student));
    }
    @SuppressWarnings("unchecked") private Map<String,Object> object(Object value){try{return json.readValue(value.toString(),Map.class);}catch(JsonProcessingException e){throw new IllegalStateException("Stored history is invalid",e);}}

    public Map<String,Object> referenceData(){
        var scope=campuses();return Map.of("campuses",scope.isEmpty()?List.of():db.queryForList("SELECT id,code,name FROM campuses WHERE active AND id IN (:ids) ORDER BY name",Map.of("ids",scope)),
            "programs",db.queryForList("SELECT id,code,name,category FROM programs ORDER BY code",Map.of()),"vouchers",db.queryForList("SELECT code,name FROM vouchers ORDER BY code",Map.of()));
    }
}
