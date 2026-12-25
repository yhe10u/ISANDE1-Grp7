package ph.edu.ici.enrollment;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import java.util.function.Supplier;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;
import ph.edu.ici.auth.AccessPolicy;
import ph.edu.ici.auth.StaffIdentity;
import static ph.edu.ici.enrollment.ReEnrollmentController.*;

/**
 * Moves returning students into a later term and handles their arrival. A move only holds a place: it creates a linked, pre-enlisted
 * application and a provisional enrollment. The first-week attendance gate in {@link EnrollmentService#confirm} still decides who is enrolled.
 * Lock order, shared with intake and duplicate review: advisory lock 142014, applications by id, students, enrollments, sections by id, classes.
 */
@Service
public class ReEnrollmentService {
    private static final int MAX_ROWS=5000;
    private static final Set<String> PLACEMENTS=Set.of("same_name","section","none");
    private final NamedParameterJdbcTemplate db;
    private final AccessPolicy accessPolicy;
    private final EnrollmentService enrollments;
    private final ObjectMapper json;
    private final TransactionTemplate tx;
    public ReEnrollmentService(NamedParameterJdbcTemplate db,AccessPolicy accessPolicy,EnrollmentService enrollments,ObjectMapper json,PlatformTransactionManager transactions){
        this.db=db;this.accessPolicy=accessPolicy;this.enrollments=enrollments;this.json=json;this.tx=new TransactionTemplate(transactions);
        // A recheck after waiting for a lock must see what the other registrar saved.
        tx.setIsolationLevel(TransactionTemplate.ISOLATION_READ_COMMITTED);
    }
    private List<Long> scope(){return accessPolicy.campuses("enrollment.manage");}
    private ResponseStatusException error(HttpStatus status,String text){return new ResponseStatusException(status,text);}
    private void actor(){
        long id=((StaffIdentity)SecurityContextHolder.getContext().getAuthentication().getPrincipal()).userId();
        db.queryForObject("SELECT set_config('app.actor_id',:actor,true)",Map.of("actor",Long.toString(id)),String.class);
    }
    private void serial(){db.queryForObject("SELECT pg_advisory_xact_lock(142014)",Map.of(),Object.class);}
    private static long number(Map<String,Object> row,String key){return ((Number)row.get(key)).longValue();}
    private static boolean yes(Map<String,Object> row,String key){return Boolean.TRUE.equals(row.get(key));}
    /** Lock timeout (55P03) or deadlock (40P01), however Spring classified it. */
    private static boolean lockFailure(Throwable e){
        for(Throwable t=e;t!=null;t=t.getCause())if(t instanceof PessimisticLockingFailureException||t instanceof java.sql.SQLException sql&&Set.of("55P03","40P01").contains(Objects.toString(sql.getSQLState(),"")))return true;
        return false;
    }
    private void campus(long id){if(!scope().contains(id))throw error(HttpStatus.NOT_FOUND,"Campus not found.");}

    /** The two terms. {@code between} names the terms that start after the old one and before the new one. */
    private record Terms(long campus,long source,long target,boolean newYear,String between){}
    private Terms terms(long campus,long source,long target){
        var rows=db.queryForList("""
            SELECT s.academic_year_id<>t.academic_year_id AS new_year,t.starts_on>s.starts_on AS later,t.ends_on<current_date AS ended,
              (SELECT string_agg(concat(y.label,', ',b.name),' or ' ORDER BY b.starts_on,b.id) FROM academic_terms b JOIN academic_years y ON y.id=b.academic_year_id
               WHERE b.starts_on>s.starts_on AND b.starts_on<t.starts_on) AS between_terms
            FROM academic_terms s CROSS JOIN academic_terms t WHERE s.id=:source AND t.id=:target
            """,Map.of("source",source,"target",target));
        if(rows.isEmpty())throw error(HttpStatus.BAD_REQUEST,"Choose an existing old term and new term.");
        var row=rows.getFirst();
        if(!yes(row,"later"))throw error(HttpStatus.BAD_REQUEST,"The new term must start after the old term.");
        if(yes(row,"ended"))throw error(HttpStatus.BAD_REQUEST,"The new term has already ended.");
        return new Terms(campus,source,target,yes(row,"new_year"),(String)row.get("between_terms"));
    }

    private record Reason(String code,String text){}
    /** One student of the old term with the decision about them. The new level is null when it is not known. */
    private record Candidate(Map<String,Object> row,String toLevel,String group,List<Reason> reasons){
        long enrollment(){return number(row,"id");}
    }

    /**
     * The rules, used by both the preview and the move so that they cannot differ. Every query covers the whole set of students;
     * none runs per student. {@code filter} narrows the old term's enrollments, aliased {@code e}.
     */
    private List<Candidate> evaluate(Terms terms,String filter,Map<String,Object> filterParams){
        var params=new HashMap<String,Object>(filterParams);
        params.put("campus",terms.campus());params.put("source",terms.source());params.put("target",terms.target());params.put("limit",MAX_ROWS+1);
        String src="WITH src AS (SELECT e.* FROM enrollments e WHERE e.campus_id=:campus AND e.term_id=:source"+filter+")";
        var rows=db.queryForList(src+"""
            , open_case AS (
              SELECT matched_student_id AS student_id FROM duplicate_cases WHERE status='open' AND matched_student_id IS NOT NULL
              UNION SELECT a.student_id FROM duplicate_cases d JOIN applications a ON a.id=d.application_id WHERE d.status='open' AND a.student_id IS NOT NULL
              UNION SELECT a.student_id FROM duplicate_cases d JOIN applications a ON a.id=d.matched_application_id WHERE d.status='open' AND a.student_id IS NOT NULL
            ), target_application AS (
              SELECT student_id,bool_or(status IN ('pre_enlisted','enrolled')) AS live,bool_or(status IN ('submitted','under_review','duplicate_flag')) AS waiting,
                bool_or(status IN ('submitted','under_review','duplicate_flag') AND campus_id=:campus) AS waiting_here
              FROM applications WHERE term_id=:target AND student_id IS NOT NULL GROUP BY student_id
            ), newer AS (
              SELECT DISTINCT ON (n.student_id) n.student_id,n.campus_id,concat(y.label,', ',t.name) AS term
              FROM enrollments n JOIN academic_terms t ON t.id=n.term_id JOIN academic_years y ON y.id=t.academic_year_id
              WHERE t.starts_on>(SELECT starts_on FROM academic_terms WHERE id=:source) AND t.starts_on<(SELECT starts_on FROM academic_terms WHERE id=:target)
              ORDER BY n.student_id,t.starts_on DESC
            )
            SELECT e.id,e.version,e.status,e.student_id,e.program_id,p.code AS program,s.name AS section,
              coalesce(nullif(btrim(s.grade_level),''),nullif(btrim(a.profile->>'gradeLevel'),'')) AS level,
              st.student_number,st.first_name,st.last_name,st.birth_date,st.lrn,st.active,
              concat_ws(', ',concat_ws(' ',st.last_name,st.suffix),concat_ws(' ',st.first_name,st.middle_name)) AS name,
              w.status AS withdrawal,te.status AS target_status,te.campus_id AS target_campus,ts.name AS target_section,
              coalesce(ta.live,false) AS target_live,coalesce(ta.waiting,false) AS target_waiting,coalesce(ta.waiting_here,false) AS target_waiting_here,
              newer.term AS newer_term,newer.campus_id AS newer_campus,oc.student_id IS NOT NULL AS duplicate_open
            FROM src e JOIN students st ON st.id=e.student_id JOIN applications a ON a.id=e.application_id JOIN programs p ON p.id=e.program_id
            LEFT JOIN sections s ON s.id=e.section_id LEFT JOIN withdrawals w ON w.enrollment_id=e.id
            LEFT JOIN enrollments te ON te.student_id=e.student_id AND te.term_id=:target LEFT JOIN sections ts ON ts.id=te.section_id
            LEFT JOIN target_application ta ON ta.student_id=e.student_id
            LEFT JOIN newer ON newer.student_id=e.student_id LEFT JOIN open_case oc ON oc.student_id=e.student_id
            ORDER BY lower(st.last_name),lower(st.first_name),st.id LIMIT :limit
            """,params);
        if(rows.size()>MAX_ROWS)throw error(HttpStatus.PAYLOAD_TOO_LARGE,"More than 5,000 students match. Choose a program or section.");
        if(rows.isEmpty())return List.of();

        params.put("failing",failingMark(terms));
        // One row per class and grading period. Drafts belong to the teacher until submitted, so a draft counts as missing, like an empty grade.
        var grades=new HashMap<Long,Map<String,Object>>();
        for(var row:db.queryForList(src+"""
            SELECT m.enrollment_id,count(*) FILTER(WHERE g.id IS NULL) AS missing,count(*) FILTER(WHERE g.mark IN ('NG','DRP')) AS dropped,
              count(*) FILTER(WHERE g.value<CAST(:failing AS numeric)) AS low,count(ic.id) AS inc
            FROM class_memberships m JOIN src ON src.id=m.enrollment_id LEFT JOIN grading_periods gp ON gp.term_id=m.term_id
            LEFT JOIN grades g ON g.class_id=m.class_id AND g.enrollment_id=m.enrollment_id AND g.grading_period_id=gp.id AND g.state IN ('submitted','finalized')
            LEFT JOIN incomplete_cases ic ON ic.grade_id=g.id AND ic.status<>'resolved' GROUP BY m.enrollment_id
            """,params))grades.put(number(row,"enrollment_id"),row);

        var waiting=new HashMap<Object,List<Map<String,Object>>>();
        for(var row:db.queryForList("SELECT campus_id,first_name,last_name,birth_date,lrn FROM applications WHERE term_id=:target AND student_id IS NULL AND status IN ('submitted','under_review','duplicate_flag')",params)){
            waiting.computeIfAbsent(row.get("birth_date"),key->new ArrayList<>()).add(row);
            if(row.get("lrn")!=null)waiting.computeIfAbsent(row.get("lrn"),key->new ArrayList<>()).add(row);
        }
        return rows.stream().map(row->decide(terms,row,grades.get(number(row,"id")),waiting)).toList();
    }
    private Object failingMark(Terms terms){
        return db.queryForList("SELECT failing_below FROM guidance_policies WHERE campus_id=:campus AND term_id=:source",Map.of("campus",terms.campus(),"source",terms.source()))
            .stream().map(row->row.get("failing_below")).filter(Objects::nonNull).findFirst().orElse(null);
    }
    /** A waiting application of this student for the new term, linked or not. Null when there is none. */
    private static Reason applicationWaiting(Terms terms,Map<String,Object> row,Map<Object,List<Map<String,Object>>> waiting){
        var unlinked=new ArrayList<>(waiting.getOrDefault(row.get("birth_date"),List.of()).stream().filter(a->IdentityMatcher.matches(row,a)).toList());
        if(row.get("lrn")!=null)unlinked.addAll(waiting.getOrDefault(row.get("lrn"),List.of()));
        if(!yes(row,"target_waiting")&&unlinked.isEmpty())return null;
        boolean here=yes(row,"target_waiting_here")||unlinked.stream().anyMatch(a->number(a,"campus_id")==terms.campus());
        return new Reason("APPLICATION_WAITING",here?"An application for the new term is waiting. Decide on it first."
            :"An application for the new term is waiting, but not at this campus. Ask the other campuses to decide on it first.");
    }
    private static String count(long n,String one,String many){return n==1?"1 "+one:n+" "+many;}
    /** Only Grade 11 has a known next level. Grade 12 is finished and TESDA / TVET levels are not guessed. */
    private static String nextLevel(String level){return level!=null&&EnrollmentService.normalizeGrade(level).equals("11")?level.replace("11","12"):null;}

    private Candidate decide(Terms terms,Map<String,Object> row,Map<String,Object> grades,Map<Object,List<Map<String,Object>>> waiting){
        String level=(String)row.get("level"),toLevel=terms.newYear()?nextLevel(level):level;
        String held=(String)row.get("target_status");
        if(held!=null&&!"withdrawn".equals(held)||held==null&&yes(row,"target_live")){
            // The other record can be at a campus this user cannot see, so the text does not name it.
            boolean here=held!=null&&number(row,"target_campus")==terms.campus();
            String text=!here?"Already has a record for the new term.":"provisional".equals(held)?"Place already held.":"Already enrolled in the new term.";
            return new Candidate(row,toLevel,"done",List.of(new Reason("DONE",text)));
        }
        var cannot=new ArrayList<Reason>();
        if("withdrawn".equals(held))cannot.add(new Reason("WITHDREW_NEW","Already withdrew from the new term."));
        if("withdrawn".equals(row.get("status")))cannot.add(new Reason("WITHDREW_OLD","Withdrew in the old term."));
        else if(Set.of("pending","approved").contains(Objects.toString(row.get("withdrawal"),"")))cannot.add(new Reason("WITHDRAWAL_OPEN","Has a withdrawal waiting for clearance."));
        if("provisional".equals(row.get("status")))cannot.add(new Reason("NOT_CONFIRMED","Was never confirmed in the old term."));
        if(!yes(row,"active"))cannot.add(new Reason("ARCHIVED","The student record is archived."));
        var application=applicationWaiting(terms,row,waiting);if(application!=null)cannot.add(application);
        if(yes(row,"duplicate_open"))cannot.add(new Reason("DUPLICATE_OPEN","Has an open duplicate case."));
        if(row.get("newer_term")!=null)cannot.add(new Reason("NEWER_TERM",number(row,"newer_campus")==terms.campus()
            ?"Was already in "+row.get("newer_term")+". Choose that term as the old term.":"Has a newer record that is not at this campus."));
        if(terms.newYear()&&toLevel==null)cannot.add(level==null?new Reason("LEVEL_MISSING","The grade level is missing.")
            :EnrollmentService.normalizeGrade(level).equals("12")?new Reason("FINISHED","Finished Grade 12."):new Reason("NEXT_LEVEL_UNKNOWN","The next level after "+level+" is not known. Enroll by hand."));
        if(!cannot.isEmpty())return new Candidate(row,toLevel,"cannot",cannot);

        var check=new ArrayList<Reason>();var notes=new ArrayList<Reason>();var gradeReasons=terms.newYear()?check:notes;
        long inc=grades==null?0:number(grades,"inc"),low=grades==null?0:number(grades,"low");
        if(inc>0)gradeReasons.add(new Reason("OPEN_INC","Has "+count(inc,"open INC.","open INCs.")));
        if(low>0)gradeReasons.add(new Reason("LOW_GRADE","Has "+count(low,"grade","grades")+" below the failing mark."));
        if(terms.newYear()){
            if(grades==null)check.add(new Reason("NO_CLASSES","Was not in any class in the old term."));
            else{
                if(number(grades,"missing")>0)check.add(new Reason("NO_GRADE","Has "+count(number(grades,"missing"),"grade that is","grades that are")+" not submitted."));
                if(number(grades,"dropped")>0)check.add(new Reason("NO_MARK","Has "+count(number(grades,"dropped"),"grade","grades")+" marked NG or DRP."));
            }
        }
        if(terms.between()!=null)check.add(new Reason("SKIPPED_TERM","Was not in "+terms.between()+"."));
        return check.isEmpty()?new Candidate(row,toLevel,"ready",notes):new Candidate(row,toLevel,"check",check);
    }

    private Map<Long,Map<String,Object>> targetSections(Terms terms){
        var result=new LinkedHashMap<Long,Map<String,Object>>();
        for(var row:db.queryForList("""
            SELECT s.id,s.name,s.program_id,s.grade_level,s.capacity-coalesce(o.taken,0) AS free,EXISTS(SELECT 1 FROM class_offerings co WHERE co.section_id=s.id) AS "hasClasses"
            FROM sections s LEFT JOIN (SELECT section_id,count(*) AS taken FROM enrollments WHERE term_id=:target AND status IN ('provisional','enrolled') GROUP BY section_id) o ON o.section_id=s.id
            WHERE s.campus_id=:campus AND s.term_id=:target ORDER BY s.name,s.id
            """,Map.of("campus",terms.campus(),"target",terms.target())))result.put(number(row,"id"),row);
        return result;
    }
    private static boolean fits(Map<String,Object> section,Candidate student){
        return section!=null&&student.toLevel()!=null&&number(section,"program_id")==number(student.row(),"program_id")
            &&EnrollmentService.normalizeGrade((String)section.get("grade_level")).equals(EnrollmentService.normalizeGrade(student.toLevel()));
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> preview(long campus,long source,long target,Long program,Long section,String placement,Long targetSection){
        campus(campus);var terms=terms(campus,source,target);
        if(!PLACEMENTS.contains(placement))throw error(HttpStatus.BAD_REQUEST,"Choose how to place the students.");
        // Section names carry the grade level, so the same name is the wrong section in a new school year.
        if("same_name".equals(placement)&&terms.newYear())throw error(HttpStatus.BAD_REQUEST,"Choose the new section yourself for a new school year.");
        var sections=targetSections(terms);
        if("section".equals(placement)&&!sections.containsKey(targetSection))throw error(HttpStatus.BAD_REQUEST,"Choose a section of the new term.");
        String filter="";var params=new HashMap<String,Object>();
        if(program!=null){filter+=" AND e.program_id=:program";params.put("program",program);}
        if(section!=null){filter+=" AND e.section_id=:section";params.put("section",section);}
        var byName=new HashMap<String,Map<String,Object>>();for(var row:sections.values())byName.put((String)row.get("name"),row);
        var counts=new LinkedHashMap<String,Integer>();for(String group:List.of("ready","check","cannot","done"))counts.put(group,0);
        var items=new ArrayList<Map<String,Object>>();var used=new TreeSet<Long>();
        for(var student:evaluate(terms,filter,params)){
            var row=student.row();counts.merge(student.group(),1,Integer::sum);
            var reasons=new ArrayList<>(student.reasons());Map<String,Object> to=null;String toName=null;
            if("done".equals(student.group())){if(row.get("target_campus")!=null&&number(row,"target_campus")==campus)toName=(String)row.get("target_section");}
            else if(!"cannot".equals(student.group())){
                to="section".equals(placement)?sections.get(targetSection):"same_name".equals(placement)?byName.get(row.get("section")):null;
                if(!"none".equals(placement)&&!fits(to,student)){
                    to=null;
                    reasons.add(new Reason("NO_SECTION",student.toLevel()==null?"The grade level is missing, so no section can be given."
                        :"section".equals(placement)?"The chosen section is for another program or grade level.":"No matching section with the same name in the new term."));
                }
                if(to!=null){toName=(String)to.get("name");used.add(number(to,"id"));}
            }
            var item=new LinkedHashMap<String,Object>();item.put("enrollmentId",student.enrollment());item.put("version",row.get("version"));
            item.put("studentNumber",row.get("student_number"));item.put("name",row.get("name"));item.put("program",row.get("program"));
            item.put("fromSection",row.get("section"));item.put("fromLevel",row.get("level"));item.put("toLevel",student.toLevel());
            item.put("toSectionId",to==null?null:number(to,"id"));item.put("toSection",toName);item.put("group",student.group());item.put("reasons",reasons);
            items.add(item);
        }
        var result=new LinkedHashMap<String,Object>();result.put("change",terms.newYear()?"new_year":"same_year");result.put("failingMarkSet",failingMark(terms)!=null);
        // A new applicant has a student record before an enrollment, so a live application means the student is already being enrolled.
        result.put("neverEnrolled",db.queryForObject("""
            SELECT count(*) FROM students st WHERE st.campus_id=:campus AND st.active AND NOT EXISTS(SELECT 1 FROM enrollments e WHERE e.student_id=st.id)
              AND NOT EXISTS(SELECT 1 FROM applications a WHERE a.student_id=st.id AND a.status NOT IN ('rejected','withdrawn'))
            """,Map.of("campus",campus),Long.class));
        result.put("counts",counts);
        result.put("sections",used.stream().map(sections::get).map(row->Map.of("id",row.get("id"),"name",row.get("name"),"free",row.get("free"),"hasClasses",row.get("hasClasses"))).toList());
        result.put("items",items);return result;
    }

    /** One group is saved as a whole or not at all. Sending it again is safe: students already moved are reported as already done. */
    public Map<String,Object> move(MoveInput input){
        campus(input.campusId());
        distinct(input.students().stream().map(Pick::enrollmentId).toList());
        try{return tx.execute(status->moveLocked(input));}
        catch(DataAccessException e){
            if(lockFailure(e))throw error(HttpStatus.CONFLICT,"Someone else is saving enrollment records. No one in this group was moved. Try again.");
            throw e;
        }
    }
    private void distinct(List<Long> ids){if(new HashSet<>(ids).size()!=ids.size())throw error(HttpStatus.BAD_REQUEST,"Choose each student only once.");}
    private Map<String,Object> moveLocked(MoveInput input){
        db.getJdbcOperations().execute("SET LOCAL lock_timeout='5s'");
        actor();serial();
        var terms=terms(input.campusId(),input.sourceTermId(),input.targetTermId());
        var picks=new HashMap<Long,Pick>();for(var pick:input.students())picks.put(pick.enrollmentId(),pick);
        var ids=Map.of("ids",picks.keySet(),"campus",terms.campus(),"source",terms.source());
        String old=" FROM enrollments e WHERE e.id IN (:ids) AND e.campus_id=:campus AND e.term_id=:source)";
        // A withdrawal, a section change and a document check of the old term all lock the old application, so they wait for this move.
        db.queryForList("SELECT id FROM applications WHERE id IN (SELECT e.application_id"+old+" ORDER BY id FOR UPDATE",ids);
        db.queryForList("SELECT id FROM students WHERE id IN (SELECT e.student_id"+old+" ORDER BY id FOR UPDATE",ids);
        var wanted=input.students().stream().map(Pick::sectionId).filter(Objects::nonNull).distinct().toList();
        if(!wanted.isEmpty())db.queryForList("SELECT id FROM sections WHERE id IN (:ids) AND campus_id=:campus ORDER BY id FOR UPDATE",Map.of("ids",wanted,"campus",terms.campus()));

        var sections=targetSections(terms);var free=new HashMap<Long,Long>();for(var row:sections.values())free.put(number(row,"id"),number(row,"free"));
        var results=new LinkedHashMap<Long,Map<String,Object>>();var moving=new LinkedHashMap<Long,Map<String,Object>>();
        for(var student:evaluate(terms," AND e.id IN (:ids)",Map.of("ids",picks.keySet()))){
            long id=student.enrollment();var pick=picks.get(id);
            if("done".equals(student.group())){results.put(id,result(id,"already_done",null));continue;}
            String refusal=refusal(student,pick,sections);
            if(refusal!=null){results.put(id,result(id,"skipped",refusal));continue;}
            Long section=pick.sectionId();if(section!=null&&free.merge(section,-1L,Long::sum)<0)section=null;
            var entry=new LinkedHashMap<String,Object>();entry.put("enrollment",id);entry.put("level",student.toLevel());entry.put("section",section);moving.put(number(student.row(),"student_id"),entry);
            var result=result(id,section==null?"moved_without_section":"moved",null);result.put("section",section==null?null:sections.get(section).get("name"));results.put(id,result);
        }
        if(!moving.isEmpty())save(terms,moving,results);
        for(long id:picks.keySet())results.computeIfAbsent(id,key->result(key,"skipped","This student is not in the old term. Show the students again."));
        long moved=moving.size();
        return Map.of("moved",moved,"skipped",results.values().stream().filter(row->"skipped".equals(row.get("result"))).count(),"results",List.copyOf(results.values()));
    }
    private static Map<String,Object> result(long enrollment,String result,String reason){
        var row=new LinkedHashMap<String,Object>();row.put("enrollmentId",enrollment);row.put("result",result);row.put("applicationId",null);row.put("section",null);row.put("reason",reason);return row;
    }
    private static String refusal(Candidate student,Pick pick,Map<Long,Map<String,Object>> sections){
        String reasons=String.join(" ",student.reasons().stream().map(Reason::text).toList());
        if("cannot".equals(student.group()))return reasons;
        if(number(student.row(),"version")!=pick.version())return "The old record changed. Show the students again.";
        var accepted=pick.accepted()==null?List.<String>of():pick.accepted();
        if("check".equals(student.group())&&!student.reasons().stream().allMatch(reason->accepted.contains(reason.code())))return "Check first: "+reasons;
        if(pick.sectionId()!=null&&!fits(sections.get(pick.sectionId()),student))return "The new section does not match the program or grade level of this student.";
        return null;
    }
    private String encode(Object value){try{return json.writeValueAsString(value);}catch(Exception e){throw new IllegalStateException(e);}}

    /**
     * Three statements, not one: the enrollment trigger has to see the new applications.
     * Identity, address and guardians come from the student record. Phone, email and voucher come from the old application, where staff keep them current.
     */
    private void save(Terms terms,Map<Long,Map<String,Object>> moving,Map<Long,Map<String,Object>> results){
        String picked="WITH picked AS (SELECT * FROM jsonb_to_recordset(CAST(:picked AS jsonb)) AS x(enrollment bigint,application bigint,level text,section bigint)) ";
        var params=new HashMap<String,Object>(Map.of("target",terms.target(),"sameYear",!terms.newYear(),"picked",encode(moving.values())));
        for(var row:db.queryForList(picked+"""
            , guardian AS (
              SELECT g.student_id,jsonb_agg(jsonb_build_object('fullName',g.full_name,'relationship',g.relationship,'phone',g.phone,'address',g.address,'primaryContact',g.is_primary) ORDER BY g.is_primary DESC,g.id) AS list
              FROM guardians g WHERE g.student_id IN (SELECT e.student_id FROM picked JOIN enrollments e ON e.id=picked.enrollment) GROUP BY g.student_id
            )
            INSERT INTO applications(application_number,campus_id,term_id,program_id,student_id,category,status,first_name,middle_name,last_name,birth_date,lrn,contact_phone,email,previous_school,voucher_code,profile)
            SELECT 'APP-'||gen_random_uuid(),e.campus_id,:target,e.program_id,e.student_id,'continuing','pre_enlisted',st.first_name,st.middle_name,st.last_name,st.birth_date,st.lrn,
              coalesce(nullif(btrim(a.contact_phone),''),st.phone),coalesce(nullif(btrim(a.email),''),st.email),a.previous_school,coalesce(a.voucher_code,st.voucher_code),
              (a.profile-'uploadedDocuments'-'submissionChannel')
                ||jsonb_build_object('gradeLevel',picked.level,'guardians',coalesce(guardian.list,a.profile->'guardians','[]'),
                    'reenrolledFrom',jsonb_build_object('enrollmentId',e.id,'termId',e.term_id))
                ||CASE WHEN btrim(coalesce(st.sex,''))='' THEN '{}' ELSE jsonb_build_object('sex',st.sex) END
                ||CASE WHEN btrim(coalesce(st.suffix,''))='' THEN '{}' ELSE jsonb_build_object('suffix',st.suffix) END
                ||CASE WHEN EXISTS(SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(st.address)='object' THEN st.address ELSE '{}' END) v WHERE btrim(coalesce(v.value,''))<>'')
                    THEN jsonb_build_object('address',st.address) ELSE '{}' END
            FROM picked JOIN enrollments e ON e.id=picked.enrollment JOIN applications a ON a.id=e.application_id JOIN students st ON st.id=e.student_id
            LEFT JOIN guardian ON guardian.student_id=e.student_id
            RETURNING id,student_id
            """,params)){
            var entry=moving.get(number(row,"student_id"));entry.put("application",row.get("id"));
            results.get((Long)entry.get("enrollment")).put("applicationId",row.get("id"));
        }
        params.put("picked",encode(moving.values()));
        // The files stay with the old application. The note says which one.
        db.update(picked+"""
            INSERT INTO application_requirements(application_id,requirement_code,status,notes,version,verified_by,verified_at)
            SELECT picked.application,r.requirement_code,r.status,left(concat_ws(' ','Carried over from '||a.application_number||'.',r.notes),2000),1,r.verified_by,r.verified_at
            FROM picked JOIN enrollments e ON e.id=picked.enrollment JOIN applications a ON a.id=e.application_id JOIN application_requirements r ON r.application_id=a.id
            WHERE :sameYear OR r.requirement_code<>'VOUCHER'
            """,params);
        db.update(picked+"""
            INSERT INTO enrollments(student_id,application_id,campus_id,term_id,program_id,section_id,status)
            SELECT a.student_id,a.id,a.campus_id,a.term_id,a.program_id,picked.section,'provisional' FROM picked JOIN applications a ON a.id=picked.application ORDER BY a.id
            """,params);
    }

    /** Each student is saved alone, so this method must not be transactional: one refusal would undo everyone. */
    public Map<String,Object> confirmArrivals(ConfirmInput input){
        distinct(input.students().stream().map(Arrival::applicationId).toList());
        var results=new ArrayList<Map<String,Object>>();
        for(var student:input.students())results.add(alone(student.applicationId(),()->{
            var app=lockApplication(student.applicationId());
            if("enrolled".equals(app.get("status")))return "already_done";
            if(!yes(enrollments.window(number(app,"campus_id"),number(app,"term_id")),"configured"))throw error(HttpStatus.CONFLICT,"Set the first-week dates first.");
            var marks=db.queryForList("SELECT status,version FROM orientation_attendance WHERE application_id=:id AND attendance_date=:date",Map.of("id",student.applicationId(),"date",input.date()));
            String mark=marks.isEmpty()?null:(String)marks.getFirst().get("status");
            if("absent".equals(mark)||"excused".equals(mark))throw error(HttpStatus.CONFLICT,"Marked "+mark+" on this date.");
            // One Present mark inside the approved dates is enough. Another one would claim a day nobody recorded.
            if(!enrollments.present(app))enrollments.attendance(student.applicationId(),input.date(),new EnrollmentController.AttendanceInput("present",marks.isEmpty()?0:((Number)marks.getFirst().get("version")).intValue()));
            enrollments.confirm(student.applicationId(),student.version());
            return "confirmed";
        }));
        return Map.of("results",results);
    }

    /** Gives back a held place. Audit triggers keep the removed rows, and the student can be moved again. */
    public Map<String,Object> release(ReleaseInput input){
        distinct(input.students().stream().map(HeldPlace::applicationId).toList());
        var results=new ArrayList<Map<String,Object>>();
        for(var student:input.students())results.add(alone(student.applicationId(),()->{releaseOne(student,input.reason().trim());return "released";}));
        return Map.of("results",results);
    }
    private Map<String,Object> alone(long application,Supplier<String> work){
        String result="skipped",reason=null;
        try{result=tx.execute(status->{db.getJdbcOperations().execute("SET LOCAL lock_timeout='5s'");return work.get();});}
        catch(ResponseStatusException e){reason=e.getReason();}
        catch(DataIntegrityViolationException e){reason="This record changed or is used elsewhere. Reload the list.";}
        catch(DataAccessException e){if(!lockFailure(e))throw e;reason="Someone else is saving this record. Try again.";}
        var row=new LinkedHashMap<String,Object>();row.put("applicationId",application);row.put("result",result);row.put("reason",reason);return row;
    }
    private Map<String,Object> lockApplication(long id){
        var rows=db.queryForList("SELECT id,campus_id,term_id,status,version FROM applications WHERE id=:id AND campus_id IN (:scope) FOR UPDATE",Map.of("id",id,"scope",scope()));
        if(rows.isEmpty())throw error(HttpStatus.NOT_FOUND,"Application not found.");return rows.getFirst();
    }
    private ResponseStatusException refuse(String text){return error(HttpStatus.CONFLICT,text);}
    private void releaseOne(HeldPlace place,String reason){
        serial();var app=lockApplication(place.applicationId());
        var rows=db.queryForList("SELECT id,section_id,status,version FROM enrollments WHERE application_id=:id FOR UPDATE",Map.of("id",place.applicationId()));
        if(rows.isEmpty())throw refuse("No place is held for this student.");
        var held=rows.getFirst();
        if(!"provisional".equals(held.get("status")))throw refuse("This student is already confirmed. Use a withdrawal request instead.");
        if(number(app,"version")!=place.version()||number(held,"version")!=place.enrollmentVersion())throw refuse("This record changed. Reload the list.");
        // The locked enrollment stops new roster places, so the sections and classes found here are all of them.
        var p=new HashMap<String,Object>();p.put("id",held.get("id"));p.put("application",place.applicationId());p.put("home",held.get("section_id"));p.put("reason",reason);
        db.queryForList("SELECT id FROM sections WHERE id=CAST(:home AS bigint) OR id IN (SELECT section_id FROM class_memberships WHERE enrollment_id=:id) ORDER BY id FOR UPDATE",p);
        db.queryForList("SELECT id FROM class_offerings WHERE id IN (SELECT class_id FROM class_memberships WHERE enrollment_id=:id) ORDER BY id FOR UPDATE",p);
        var uses=db.queryForMap("""
            SELECT EXISTS(SELECT 1 FROM withdrawals WHERE enrollment_id=:id) AS withdrawal,
              EXISTS(SELECT 1 FROM student_special_orders WHERE enrollment_id=:id) AS special_order,
              EXISTS(SELECT 1 FROM orientation_attendance WHERE application_id=:application AND status='present')
                OR EXISTS(SELECT 1 FROM daily_academic_attendance WHERE enrollment_id=:id AND status='present') AS present,
              EXISTS(SELECT 1 FROM grades WHERE enrollment_id=:id AND state<>'draft') AS graded,EXISTS(SELECT 1 FROM grades WHERE enrollment_id=:id AND state='draft') AS drafts,
              EXISTS(SELECT 1 FROM guidance_cases WHERE enrollment_id=:id) OR EXISTS(SELECT 1 FROM student_notes WHERE enrollment_id=:id) AS noted,
              EXISTS(SELECT 1 FROM class_memberships m JOIN section_grading_windows w ON w.section_id=m.section_id WHERE m.enrollment_id=:id AND w.finalized_at IS NOT NULL) AS finalized
            """,p);
        if(yes(uses,"withdrawal"))throw refuse("This student has a withdrawal request for this term.");
        if(yes(uses,"special_order"))throw refuse("This student has a special order for this term. The place cannot be given back.");
        if(yes(uses,"present"))throw refuse("This student was marked present in this term. Use a withdrawal request instead.");
        if(yes(uses,"graded"))throw refuse("This student has submitted grades for this term. The place cannot be given back.");
        if(yes(uses,"finalized"))throw refuse("This section has finalized grades. Class membership changes require a reviewed academic amendment.");
        if(yes(uses,"drafts"))throw refuse("Remove this student's draft grades from the class roster first.");
        if(yes(uses,"noted"))throw refuse("Another office has a record about this student for this term. The place cannot be given back.");
        actor();
        for(String table:List.of("class_memberships","class_membership_exclusions","daily_academic_attendance"))db.update("DELETE FROM "+table+" WHERE enrollment_id=:id",p);
        db.update("DELETE FROM enrollments WHERE id=:id",p);
        db.update("UPDATE applications SET status='withdrawn',profile=profile||jsonb_build_object('releaseReason',CAST(:reason AS text)),version=version+1 WHERE id=:application",p);
    }
}
