package ph.edu.ici;

import java.sql.Connection;
import java.sql.DriverManager;
import java.time.LocalDate;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.*;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import ph.edu.ici.auth.*;
import ph.edu.ici.enrollment.*;
import static org.assertj.core.api.Assertions.*;

/** Bulk re-enrollment: who can move, what a move writes, and what happens on arrival. */
@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT)
class ReEnrollmentTest {
    @DynamicPropertySource static void properties(DynamicPropertyRegistry r){
        r.add("spring.datasource.url",()->PostgresSupport.DATABASE.getJdbcUrl("postgres","postgres"));
        r.add("spring.datasource.username",()->"postgres");r.add("spring.datasource.password",()->"");
        r.add("ici.auth.secret",()->PostgresSupport.SECRET);r.add("ici.bootstrap.enabled",()->false);
    }
    @Autowired TestRestTemplate rest;@Autowired JdbcTemplate db;@Autowired PasswordEncoder encoder;
    @Autowired AccessPolicy policy;@Autowired EnrollmentService enrollments;@Autowired PlatformTransactionManager transactions;@Autowired com.fasterxml.jackson.databind.ObjectMapper json;
    static final String PREVIEW="/api/enrollment/re-enrollment/preview",MOVE="/api/enrollment/re-enrollment",CONFIRM="/api/enrollment/arrivals/confirm",RELEASE="/api/enrollment/arrivals/release";
    /** Terms are shared by the whole school, so each test gets its own years, far from the terms of other tests. */
    static final AtomicInteger years=new AtomicInteger(2200),births=new AtomicInteger();
    static final LocalDate DAY=LocalDate.now().minusDays(1);
    long campus,other,stem,abm,first,second,next,actor,teacher;String token;

    record Held(long student,long application,long enrollment){}

    @BeforeEach void fixture(){
        campus=db.queryForObject("SELECT id FROM campuses WHERE code='ILIGAN'",Long.class);other=db.queryForObject("SELECT id FROM campuses WHERE code='BUGO'",Long.class);
        stem=db.queryForObject("SELECT id FROM programs WHERE code='STEM'",Long.class);abm=db.queryForObject("SELECT id FROM programs WHERE code='ABM'",Long.class);
        int y=years.getAndAdd(3);long one=year(y),two=year(y+1);
        first=term(one,"S1","First semester",y+"-06-01",y+"-10-31");second=term(one,"S2","Second semester",y+"-11-01",(y+1)+"-03-31");next=term(two,"S1","First semester",(y+1)+"-06-01",(y+1)+"-10-31");
        actor=staff("ROLE_REGISTRAR");teacher=staff("ROLE_TEACHER");token=login(actor);
    }
    long year(int y){return db.queryForObject("INSERT INTO academic_years(label,starts_on,ends_on) VALUES (?,CAST(? AS date),CAST(? AS date)) RETURNING id",Long.class,y+"-"+(y+1),y+"-06-01",(y+1)+"-05-31");}
    long term(long year,String code,String name,String from,String to){return db.queryForObject("INSERT INTO academic_terms(academic_year_id,code,name,starts_on,ends_on) VALUES (?,?,?,CAST(? AS date),CAST(? AS date)) RETURNING id",Long.class,year,code,name,from,to);}
    long staff(String role){
        String name="reenroll-"+UUID.randomUUID();long id=db.queryForObject("INSERT INTO users(username,email,full_name,password_hash) VALUES (?,?,'Synthetic Staff',?) RETURNING id",Long.class,name,name+"@example.invalid",encoder.encode("Test-password-123!"));
        db.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) VALUES (?,?,?)",id,role,campus);return id;
    }
    String login(long id){return (String)rest.postForObject("/api/auth/login",Map.of("username",db.queryForObject("SELECT username FROM users WHERE id=?",String.class,id),"password","Test-password-123!"),Map.class).get("accessToken");}
    long section(long term,long program,String name,String level,int capacity){return db.queryForObject("INSERT INTO sections(campus_id,term_id,program_id,name,grade_level,capacity) VALUES (?,?,?,?,?,?) RETURNING id",Long.class,campus,term,program,name,level,capacity);}
    /** A confirmed student of a term, with checked documents. */
    Held enrolled(String last,long term,Long section,String profile){
        long student=db.queryForObject("INSERT INTO students(student_number,first_name,last_name,birth_date,campus_id,program_id) VALUES (?,'Synthetic',?,?,?,?) RETURNING id",Long.class,"RE-"+UUID.randomUUID().toString().substring(0,30),last,LocalDate.of(1900,1,1).plusDays(births.incrementAndGet()),campus,stem);
        return enrolledIn(student,term,section,profile);
    }
    Held enrolledIn(long student,long term,Long section,String profile){
        long program=section==null?stem:db.queryForObject("SELECT program_id FROM sections WHERE id=?",Long.class,section);
        long app=db.queryForObject("INSERT INTO applications(application_number,campus_id,term_id,program_id,student_id,category,first_name,last_name,birth_date,status,profile,contact_phone,email,voucher_code) SELECT ?,?,?,?,id,'new',first_name,last_name,birth_date,'enrolled',CAST(? AS jsonb),'0917-000-0001','family@example.invalid','QVR' FROM students WHERE id=? RETURNING id",
            Long.class,"APP-"+UUID.randomUUID(),campus,term,program,profile,student);
        db.update("INSERT INTO application_requirements(application_id,requirement_code,status,notes,version,verified_by,verified_at) SELECT ?,code,CASE code WHEN 'VOUCHER' THEN 'verified' ELSE 'submitted' END,'Seen on paper',1,?,'2025-01-02 03:04:05+00' FROM requirement_types",app,actor);
        db.update("INSERT INTO orientation_attendance(application_id,attendance_date,status) VALUES (?,?,'present')",app,DAY);
        long enrollment=db.queryForObject("INSERT INTO enrollments(student_id,application_id,campus_id,term_id,program_id,section_id,status,attendance_verified_at,attendance_verified_by,confirmed_at,confirmed_by) VALUES (?,?,?,?,?,?,'enrolled',now(),?,now(),?) RETURNING id",Long.class,student,app,campus,term,program,section,actor,actor);
        return new Held(student,app,enrollment);
    }
    Held enrolled(String last,long term,Long section){return enrolled(last,term,section,"{\"gradeLevel\":\"11\"}");}
    long classOf(long section){
        String code="RE"+UUID.randomUUID().toString().substring(0,12);long subject=db.queryForObject("INSERT INTO subjects(code,name) VALUES (?,?) RETURNING id",Long.class,code,code);
        return db.queryForObject("INSERT INTO class_offerings(section_id,term_id,subject_id,teacher_id) SELECT id,term_id,?,? FROM sections WHERE id=? RETURNING id",Long.class,subject,teacher,section);
    }
    void join(long clazz,long enrollment){db.update("INSERT INTO class_memberships(class_id,enrollment_id,section_id,term_id) SELECT id,?,section_id,term_id FROM class_offerings WHERE id=?",enrollment,clazz);}
    long period(long term,int sequence){
        var rows=db.queryForList("SELECT id FROM grading_periods WHERE term_id=? AND sequence=?",Long.class,term,sequence);
        return rows.isEmpty()?db.queryForObject("INSERT INTO grading_periods(term_id,code,sequence) VALUES (?,?,?) RETURNING id",Long.class,term,"Q"+sequence,sequence):rows.getFirst();
    }
    void grade(long clazz,long enrollment,int sequence,Integer value,String mark,String state){
        long term=db.queryForObject("SELECT term_id FROM class_offerings WHERE id=?",Long.class,clazz);
        db.update("INSERT INTO grades(class_id,enrollment_id,term_id,grading_period_id,value,mark,state) VALUES (?,?,?,?,?,?,?)",clazz,enrollment,term,period(term,sequence),value,mark,state);
    }
    /** In one class with one passing grade, so nothing needs a check before a new school year. */
    Held passed(String last,long section,long clazz){var held=enrolled(last,second,section);join(clazz,held.enrollment());grade(clazz,held.enrollment(),1,88,null,"finalized");return held;}

    ResponseEntity<Map> call(HttpMethod method,String path,Object body,String bearer){var h=new HttpHeaders();h.setBearerAuth(bearer);h.setContentType(MediaType.APPLICATION_JSON);return rest.exchange(path,method,new HttpEntity<>(body,h),Map.class);}
    ResponseEntity<Map> previewCall(long source,long target,String more){return call(HttpMethod.GET,PREVIEW+"?campusId="+campus+"&sourceTermId="+source+"&targetTermId="+target+more,null,token);}
    Map preview(long source,long target,String more){var r=previewCall(source,target,more);assertThat(r.getStatusCode()).as(String.valueOf(r.getBody())).isEqualTo(HttpStatus.OK);return r.getBody();}
    Map item(Map preview,Held held){return ((List<Map>)preview.get("items")).stream().filter(row->((Number)row.get("enrollmentId")).longValue()==held.enrollment()).findFirst().orElseThrow();}
    List<String> codes(Map item){return ((List<Map>)item.get("reasons")).stream().map(row->(String)row.get("code")).toList();}
    Map<String,Object> pick(long enrollment,int version,Long section,String... accepted){var m=new HashMap<String,Object>();m.put("enrollmentId",enrollment);m.put("version",version);m.put("sectionId",section);m.put("accepted",List.of(accepted));return m;}
    ResponseEntity<Map> moveCall(long source,long target,List<Map<String,Object>> students){return call(HttpMethod.POST,MOVE,Map.of("campusId",campus,"sourceTermId",source,"targetTermId",target,"students",students),token);}
    Map move(long source,long target,List<Map<String,Object>> students){var r=moveCall(source,target,students);assertThat(r.getStatusCode()).as(String.valueOf(r.getBody())).isEqualTo(HttpStatus.OK);return r.getBody();}
    Map moveOne(long source,long target,Held held,Long section,String... accepted){return ((List<Map>)move(source,target,List.of(pick(held.enrollment(),0,section,accepted))).get("results")).getFirst();}
    long id(Object value){return ((Number)value).longValue();}
    int countIn(long term){return db.queryForObject("SELECT count(*) FROM enrollments WHERE term_id=?",Integer.class,term);}
    void window(long term){db.update("INSERT INTO enrollment_attendance_windows(campus_id,term_id,starts_on,ends_on,approval_note) VALUES (?,?,?,?,'Synthetic dates')",campus,term,DAY.minusDays(3),DAY);}
    Map arrive(LocalDate date,Object... applications){
        var r=call(HttpMethod.POST,CONFIRM,Map.of("date",date.toString(),"students",Arrays.stream(applications).map(a->Map.of("applicationId",a,"version",0)).toList()),token);
        assertThat(r.getStatusCode()).as(String.valueOf(r.getBody())).isEqualTo(HttpStatus.OK);return r.getBody();
    }
    Map release(Object application,int version,int enrollmentVersion){
        var r=call(HttpMethod.POST,RELEASE,Map.of("reason","Did not come back","students",List.of(Map.of("applicationId",application,"version",version,"enrollmentVersion",enrollmentVersion))),token);
        assertThat(r.getStatusCode()).as(String.valueOf(r.getBody())).isEqualTo(HttpStatus.OK);return ((List<Map>)r.getBody().get("results")).getFirst();
    }
    List<Map> results(Map body){return (List<Map>)body.get("results");}

    @Test void previewPutsEveryStudentInOneGroupWithAReason(){
        long old=section(second,stem,"RE 11-A","Grade 11",50),clazz=classOf(old),to=section(next,stem,"RE 12-A","12",50);
        db.update("INSERT INTO guidance_policies(campus_id,term_id,failing_below,reason) VALUES (?,?,75,'Synthetic')",campus,second);
        var ready=passed("Aready",old,clazz);
        var inc=enrolled("Binc",second,old);join(clazz,inc.enrollment());grade(clazz,inc.enrollment(),1,null,"INC","submitted");
        var low=enrolled("Clow",second,old);join(clazz,low.enrollment());grade(clazz,low.enrollment(),1,74,null,"submitted");
        var missing=enrolled("Dmissing",second,old);join(clazz,missing.enrollment());
        var dropped=enrolled("Edropped",second,old);join(clazz,dropped.enrollment());grade(clazz,dropped.enrollment(),1,null,"DRP","finalized");
        var withdrawn=passed("Fwithdrawn",old,clazz);db.update("UPDATE enrollments SET status='withdrawn' WHERE id=?",withdrawn.enrollment());
        var leaving=passed("Gleaving",old,clazz);db.update("INSERT INTO withdrawals(enrollment_id,reason) VALUES (?,'Synthetic')",leaving.enrollment());
        var stays=passed("Hstays",old,clazz);db.update("INSERT INTO withdrawals(enrollment_id,reason,status) VALUES (?,'Synthetic','rejected')",stays.enrollment());
        var archived=passed("Iarchived",old,clazz);db.update("UPDATE students SET active=false WHERE id=?",archived.student());
        var grade12=enrolled("Kfinished",second,null,"{\"gradeLevel\":\"Grade 12\"}");
        var tesda=enrolled("Ltesda",second,null,"{\"gradeLevel\":\"TESDA / TVET\"}");
        var blank=enrolled("Mblank",second,null,"{}");
        var duplicate=passed("Nduplicate",old,clazz);db.update("INSERT INTO duplicate_cases(application_id,matched_student_id) VALUES (?,?)",duplicate.application(),duplicate.student());
        var done=passed("Odone",old,clazz);enrolledIn(done.student(),next,to,"{\"gradeLevel\":\"12\"}");
        var provisional=passed("Pprovisional",old,clazz);db.update("UPDATE enrollments SET status='provisional' WHERE id=?",provisional.enrollment());

        long auditBefore=db.queryForObject("SELECT count(*) FROM audit_logs",Long.class);
        Map body=preview(second,next,"&placement=section&targetSectionId="+to);
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs",Long.class)).as("a preview writes nothing").isEqualTo(auditBefore);

        assertThat(body).containsEntry("change","new_year").containsEntry("failingMarkSet",true);
        assertThat(item(body,ready)).containsEntry("group","ready").containsEntry("fromLevel","Grade 11").containsEntry("toLevel","Grade 12").containsEntry("toSection","RE 12-A").containsEntry("reasons",List.of());
        assertThat(item(body,stays)).as("a rejected withdrawal does not block").containsEntry("group","ready");
        for(var entry:Map.of(inc,"OPEN_INC",low,"LOW_GRADE",missing,"NO_GRADE",dropped,"NO_MARK").entrySet()){
            assertThat(item(body,entry.getKey())).containsEntry("group","check");assertThat(codes(item(body,entry.getKey()))).containsExactly(entry.getValue());
        }
        for(var entry:Map.of(withdrawn,"WITHDREW_OLD",leaving,"WITHDRAWAL_OPEN",archived,"ARCHIVED",grade12,"FINISHED",tesda,"NEXT_LEVEL_UNKNOWN",blank,"LEVEL_MISSING",duplicate,"DUPLICATE_OPEN",provisional,"NOT_CONFIRMED").entrySet()){
            assertThat(item(body,entry.getKey())).as(entry.getValue()).containsEntry("group","cannot");assertThat(codes(item(body,entry.getKey()))).containsExactly(entry.getValue());
        }
        assertThat(item(body,done)).containsEntry("group","done").containsEntry("toSection","RE 12-A");
        assertThat((Map)body.get("counts")).isEqualTo(Map.of("ready",2,"check",4,"cannot",8,"done",1));
        assertThat((List<Map>)body.get("sections")).singleElement().satisfies(row->assertThat(row).containsEntry("name","RE 12-A").containsEntry("free",49));
    }
    @Test void sameYearMoveKeepsTheLevelAndTreatsGradesAsANote(){
        long old=section(first,stem,"RE STEM A","11",9),clazz=classOf(old),same=section(second,stem,"RE STEM A","Grade 11",9);
        var inc=enrolled("Inc",first,old);join(clazz,inc.enrollment());grade(clazz,inc.enrollment(),1,null,"INC","finalized");
        var twelve=enrolled("Twelve",first,null,"{\"gradeLevel\":\"12\"}");
        var blank=enrolled("Ublank",first,null,"{}");
        Map body=preview(first,second,"&placement=same_name");
        assertThat(body).containsEntry("change","same_year").containsEntry("failingMarkSet",false);
        assertThat(item(body,inc)).containsEntry("group","ready").containsEntry("toLevel","11").containsEntry("toSection","RE STEM A");
        assertThat(codes(item(body,inc))).containsExactly("OPEN_INC");
        assertThat(item(body,twelve)).as("Grade 12 goes on to the second semester").containsEntry("group","ready").containsEntry("toLevel","12").containsEntry("toSectionId",null);
        assertThat(item(body,blank)).containsEntry("group","ready").containsEntry("toSectionId",null);

        Map moved=moveOne(first,second,inc,same);
        assertThat(moved).containsEntry("result","moved").containsEntry("section","RE STEM A");
        assertThat(db.queryForObject("SELECT status FROM application_requirements WHERE application_id=? AND requirement_code='VOUCHER'",String.class,moved.get("applicationId"))).as("one certificate covers the school year").isEqualTo("verified");
        assertThat(moveOne(first,second,blank,null)).containsEntry("result","moved_without_section");
        assertThat(moveOne(first,second,twelve,same)).as("a Grade 11 section").containsEntry("result","skipped");
    }
    @Test void draftGradesAreNeverRevealed(){
        long old=section(second,stem,"RE Draft","11",9),clazz=classOf(old);
        db.update("INSERT INTO guidance_policies(campus_id,term_id,failing_below,reason) VALUES (?,?,75,'Synthetic')",campus,second);
        var student=passed("Draft",old,clazz);grade(clazz,student.enrollment(),2,40,null,"draft");grade(clazz,student.enrollment(),3,null,"INC","draft");
        var empty=passed("Empty",old,clazz);
        Map body=preview(second,next,"");
        assertThat(codes(item(body,student))).as("only that the grades are not in yet").containsExactly("NO_GRADE");
        assertThat(item(body,student).get("reasons")).as("a draft looks like an empty grade").isEqualTo(item(body,empty).get("reasons"));
    }
    @Test void aMissingGradeInAnyGradingPeriodIsCheckedFirst(){
        long old=section(second,stem,"RE Periods","11",9),clazz=classOf(old),clazz2=classOf(old);period(second,2);
        var early=passed("Early",old,clazz);join(clazz2,early.enrollment());grade(clazz2,early.enrollment(),1,85,null,"submitted");
        var almost=passed("Almost",old,clazz);grade(clazz,almost.enrollment(),2,87,null,"draft");
        var complete=passed("Complete",old,clazz);grade(clazz,complete.enrollment(),2,90,null,"submitted");
        Map body=preview(second,next,"");
        assertThat(item(body,early)).containsEntry("group","check").containsEntry("reasons",List.of(Map.of("code","NO_GRADE","text","Has 2 grades that are not submitted.")));
        assertThat(item(body,almost)).containsEntry("group","check").containsEntry("reasons",List.of(Map.of("code","NO_GRADE","text","Has 1 grade that is not submitted.")));
        assertThat(item(body,complete)).containsEntry("group","ready").containsEntry("reasons",List.of());
        assertThat(moveOne(second,next,early,null)).as("the move follows the same rule").containsEntry("result","skipped");
        assertThat(moveOne(second,next,early,null,"NO_GRADE")).containsEntry("result","moved_without_section");
    }
    @Test void onlyRecordsWithNothingInProgressAreCountedAsNeverEnrolled(){
        long before=id(preview(first,second,"").get("neverEnrolled"));
        long student=db.queryForObject("INSERT INTO students(student_number,first_name,last_name,birth_date,campus_id,program_id) VALUES (?,'Synthetic','Imported','2001-01-01',?,?) RETURNING id",Long.class,"RE-"+UUID.randomUUID().toString().substring(0,30),campus,stem);
        assertThat(id(preview(first,second,"").get("neverEnrolled"))).as("an imported record").isEqualTo(before+1);
        long app=db.queryForObject("INSERT INTO applications(application_number,campus_id,term_id,program_id,student_id,category,first_name,last_name,birth_date,status) VALUES (?,?,?,?,?,'new','Synthetic','Imported','2001-01-01','pre_enlisted') RETURNING id",Long.class,"APP-"+UUID.randomUUID(),campus,second,stem,student);
        assertThat(id(preview(first,second,"").get("neverEnrolled"))).as("already being enrolled").isEqualTo(before);
        db.update("UPDATE applications SET status='rejected' WHERE id=?",app);
        assertThat(id(preview(first,second,"").get("neverEnrolled"))).isEqualTo(before+1);
    }
    @Test void termsBetweenTheOldAndTheNewOneAreNoticed(){
        long old=section(first,stem,"RE Early","11",9),clazz=classOf(old);
        var skipped=enrolled("Skipped",first,old);var newer=enrolled("Newer",first,old);enrolledIn(newer.student(),second,null,"{\"gradeLevel\":\"11\"}");
        for(var held:List.of(skipped,newer)){join(clazz,held.enrollment());grade(clazz,held.enrollment(),1,90,null,"finalized");}
        Map body=preview(first,next,"");
        assertThat(item(body,skipped)).containsEntry("group","check");assertThat(codes(item(body,skipped))).containsExactly("SKIPPED_TERM");
        assertThat(item(body,newer)).containsEntry("group","cannot");assertThat(codes(item(body,newer))).containsExactly("NEWER_TERM");
        assertThat(((List<Map>)item(body,newer).get("reasons")).getFirst().get("text").toString()).contains("Second semester").contains("as the old term");
    }
    @Test void aWaitingApplicationForTheSamePersonStopsTheMove(){
        long old=section(first,stem,"RE Waiting","11",9);
        var byLrn=enrolled("Lrnmatch",first,old);String lrn=String.format("%012d",900000000000L+births.incrementAndGet());db.update("UPDATE students SET lrn=? WHERE id=?",lrn,byLrn.student());
        var byName=enrolled("Namematch",first,old);var clear=enrolled("Clear",first,old);
        Map before=preview(first,second,"");assertThat(item(before,byLrn)).containsEntry("group","ready");
        String insert="INSERT INTO applications(application_number,campus_id,term_id,program_id,category,first_name,last_name,birth_date,lrn,status) VALUES (?,?,?,?,'returnee',?,?,?,?,'submitted')";
        db.update(insert,"APP-"+UUID.randomUUID(),other,second,stem,"Someone","Typed",LocalDate.of(2001,1,1),lrn);
        db.update(insert,"APP-"+UUID.randomUUID(),campus,second,stem,"Synthetic","Namematsh",db.queryForObject("SELECT birth_date FROM students WHERE id=?",LocalDate.class,byName.student()),null);
        Map after=preview(first,second,"");
        for(var held:List.of(byLrn,byName)){
            assertThat(codes(item(after,held))).containsExactly("APPLICATION_WAITING");
            assertThat(moveOne(first,second,held,null)).as("the move checks again").containsEntry("result","skipped");
        }
        assertThat(item(after,clear)).containsEntry("group","ready");assertThat(countIn(second)).isZero();
        db.update("UPDATE applications SET status='rejected' WHERE term_id=?",second);
        assertThat(moveOne(first,second,byName,null)).containsEntry("result","moved_without_section");
    }
    @Test void aWaitingApplicationSaysWhetherItIsAtThisCampus(){
        String here="An application for the new term is waiting. Decide on it first.",away="An application for the new term is waiting, but not at this campus. Ask the other campuses to decide on it first.";
        String unlinked="INSERT INTO applications(application_number,campus_id,term_id,program_id,category,first_name,last_name,birth_date,status) SELECT ?,?,?,?,'returnee',first_name,last_name,birth_date,'submitted' FROM students WHERE id=?";
        String linked="INSERT INTO applications(application_number,campus_id,term_id,program_id,student_id,category,first_name,last_name,birth_date,status) SELECT ?,?,?,?,id,'returnee',first_name,last_name,birth_date,'under_review' FROM students WHERE id=?";
        var expected=new LinkedHashMap<Held,String>();
        for(String insert:List.of(unlinked,linked)){
            var near=enrolled("Near",first,null);db.update(insert,"APP-"+UUID.randomUUID(),campus,second,stem,near.student());expected.put(near,here);
            var far=enrolled("Far",first,null);db.update(insert,"APP-"+UUID.randomUUID(),other,second,stem,far.student());expected.put(far,away);
            var both=enrolled("Both",first,null);for(long place:List.of(other,campus))db.update(insert,"APP-"+UUID.randomUUID(),place,second,stem,both.student());expected.put(both,here);
        }
        Map body=preview(first,second,"");
        for(var entry:expected.entrySet())assertThat(item(body,entry.getKey())).containsEntry("group","cannot").containsEntry("reasons",List.of(Map.of("code","APPLICATION_WAITING","text",entry.getValue())));
    }
    @Test void aRecordAtAnotherCampusIsNotNamed(){
        var student=enrolled("Elsewhere",first,null);
        long app=db.queryForObject("INSERT INTO applications(application_number,campus_id,term_id,program_id,student_id,category,first_name,last_name,birth_date,status) VALUES (?,?,?,?,?,'transferee','Synthetic','Elsewhere','2001-01-01','pre_enlisted') RETURNING id",Long.class,"APP-"+UUID.randomUUID(),other,second,stem,student.student());
        db.update("INSERT INTO enrollments(student_id,application_id,campus_id,term_id,program_id) VALUES (?,?,?,?,?)",student.student(),app,other,second,stem);
        Map row=item(preview(first,second,""),student);
        assertThat(row).containsEntry("group","done").containsEntry("reasons",List.of(Map.of("code","DONE","text","Already has a record for the new term.")));
    }
    @Test void aMoveHoldsAPlaceWithCurrentDetailsAndCheckedDocuments(){
        long old=section(second,stem,"RE 11-B","Grade 11",9),clazz=classOf(old),to=section(next,stem,"RE 12-B","12",9);
        var student=passed("Oldname",old,clazz);
        db.update("""
            UPDATE applications SET previous_school='Old School',profile='{"gradeLevel":"Grade 11","track":"ACADEMIC","district":"Tibanga","sex":"Male","suffix":"Sr.","address":{"city":"Old"},"submissionChannel":"student_portal",
              "uploadedDocuments":[{"code":"PSA"}],"guardians":[{"fullName":"Wrong Guardian","relationship":"mother","phone":"1","primaryContact":true}]}' WHERE id=?""",student.application());
        db.update("UPDATE students SET last_name='Corrected',sex='Female',suffix='Jr.',phone='0000',email='stale@example.invalid',address='{\"city\":\"New City\",\"street\":null}',voucher_code='REGULAR' WHERE id=?",student.student());
        db.update("INSERT INTO guardians(student_id,full_name,relationship,phone,is_primary) VALUES (?,'Other Contact','aunt','0919',false),(?,'Right Guardian','mother','0918',true)",student.student(),student.student());
        Map moved=moveOne(second,next,student,to);
        assertThat(moved).containsEntry("result","moved").containsEntry("section","RE 12-B");
        long app=id(moved.get("applicationId"));
        var row=db.queryForMap("SELECT *,profile::text AS text FROM applications WHERE id=?",app);
        assertThat(row).containsEntry("status","pre_enlisted").containsEntry("category","continuing").containsEntry("student_id",student.student()).containsEntry("term_id",next).containsEntry("program_id",stem)
            .containsEntry("last_name","Corrected").containsEntry("contact_phone","0917-000-0001").containsEntry("email","family@example.invalid").containsEntry("voucher_code","QVR").containsEntry("previous_school","Old School").containsEntry("created_by",actor);
        Map profile;try{profile=json.readValue((String)row.get("text"),Map.class);}catch(Exception e){throw new AssertionError(e);}
        assertThat(profile).containsEntry("gradeLevel","Grade 12").containsEntry("district","Tibanga").containsEntry("sex","Female").containsEntry("suffix","Jr.").doesNotContainKeys("uploadedDocuments","submissionChannel");
        assertThat((Map)profile.get("address")).containsEntry("city","New City");
        assertThat((Map)profile.get("reenrolledFrom")).isEqualTo(Map.of("enrollmentId",(int)student.enrollment(),"termId",(int)second));
        assertThat((List<Map>)profile.get("guardians")).extracting(g->g.get("fullName")).as("the corrected guardians, main contact first").containsExactly("Right Guardian","Other Contact");
        var documents=db.queryForList("SELECT * FROM application_requirements WHERE application_id=?",app);
        assertThat(documents).hasSize(4).allSatisfy(d->{
            assertThat(d).containsEntry("status","submitted").containsEntry("verified_by",actor);assertThat(d.get("requirement_code")).as("a new year needs a new certificate").isNotEqualTo("VOUCHER");
            assertThat(((java.sql.Timestamp)d.get("verified_at")).toInstant()).isEqualTo(java.time.Instant.parse("2025-01-02T03:04:05Z"));
            assertThat(d.get("notes").toString()).startsWith("Carried over from APP-").endsWith("Seen on paper");
        });
        var enrollment=db.queryForMap("SELECT * FROM enrollments WHERE application_id=?",app);
        assertThat(enrollment).containsEntry("status","provisional").containsEntry("section_id",to).containsEntry("confirmed_at",null);
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE actor_id=? AND operation='INSERT' AND table_name IN ('applications','enrollments','application_requirements') AND (new_data->>'id'=? OR new_data->>'application_id'=?)",Integer.class,actor,Long.toString(app),Long.toString(app))).isEqualTo(6);
        assertThat(db.queryForObject("SELECT status FROM enrollments WHERE id=?",String.class,student.enrollment())).as("the old term is not changed").isEqualTo("enrolled");
    }
    @Test void aPlaceHeldForANewYearDoesNotHideThisYearsVoucherCertificate(){
        long old=section(second,stem,"RE 11-V","Grade 11",9),clazz=classOf(old);var student=passed("Voucherholder",old,clazz);
        Map moved=moveOne(second,next,student,null);assertThat(moved).containsEntry("result","moved_without_section");
        String number=db.queryForObject("SELECT application_number FROM applications WHERE id=?",String.class,student.application());
        assertThat((Map)call(HttpMethod.GET,"/api/academic/history/students/"+student.student(),null,token).getBody().get("credentials"))
            .containsEntry("applicationNumber",number).containsEntry("voucherStatus","verified");
        assertThat(call(HttpMethod.GET,"/api/students/"+student.student(),null,token).getBody()).containsEntry("voucher_status","verified");
        window(next);assertThat(results(arrive(DAY,moved.get("applicationId"))).getFirst()).containsEntry("result","confirmed");
        assertThat(call(HttpMethod.GET,"/api/students/"+student.student(),null,token).getBody()).as("the new year needs a new certificate").containsEntry("voucher_status","pending");
    }
    @Test void guardiansOfTheOldApplicationAreKeptWhenTheStudentRecordHasNone(){
        var student=enrolled("Nocontacts",first,null,"{\"gradeLevel\":\"11\",\"guardians\":[{\"fullName\":\"Only Contact\"}]}");
        Map moved=moveOne(first,second,student,null);
        assertThat(db.queryForObject("SELECT profile->'guardians'->0->>'fullName' FROM applications WHERE id=?",String.class,moved.get("applicationId"))).isEqualTo("Only Contact");
    }
    @Test void sendingTheSameListAgainChangesNothing(){
        var one=enrolled("One",first,null);var two=enrolled("Two",first,null);
        var list=List.of(pick(one.enrollment(),0,null),pick(two.enrollment(),0,null));
        assertThat(move(first,second,list)).containsEntry("moved",2);
        Map again=move(first,second,list);
        assertThat(again).containsEntry("moved",0).containsEntry("skipped",0);assertThat(results(again)).allSatisfy(row->assertThat(row).containsEntry("result","already_done"));
        assertThat(countIn(second)).isEqualTo(2);assertThat(db.queryForObject("SELECT count(*) FROM applications WHERE term_id=?",Integer.class,second)).isEqualTo(2);
    }
    @Test void twoRegistrarsMovingTheSameStudentsCreateEachOnce() throws Exception {
        long to=section(second,stem,"RE Shared","11",12);var list=new ArrayList<Map<String,Object>>();
        for(int i=0;i<20;i++)list.add(pick(enrolled("Shared"+(char)('a'+i),first,null).enrollment(),0,to));
        var reversed=new ArrayList<>(list);Collections.reverse(reversed);
        var bodies=together(()->moveCall(first,second,list),()->moveCall(first,second,reversed));
        assertThat(bodies).allSatisfy(r->assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK));
        assertThat(bodies.stream().mapToInt(r->((Number)r.getBody().get("moved")).intValue()).sum()).isEqualTo(20);
        assertThat(countIn(second)).isEqualTo(20);assertThat(db.queryForObject("SELECT count(*) FROM applications WHERE term_id=?",Integer.class,second)).isEqualTo(20);
        assertThat(db.queryForObject("SELECT count(*) FROM enrollments WHERE section_id=?",Integer.class,to)).as("never more than the seats").isEqualTo(12);
    }
    /** Without a section there is no section lock to hide behind: only the shared lock and the student rows keep the two apart. */
    @Test void twoRegistrarsMovingTheSameStudentsWithoutASectionCreateEachOnce() throws Exception {
        for(int round=0;round<3;round++){
            var list=new ArrayList<Map<String,Object>>();for(int i=0;i<30;i++)list.add(pick(enrolled("Unplaced"+(char)('a'+i),first,null).enrollment(),0,null));
            var bodies=together(()->moveCall(first,second,list),()->moveCall(first,second,list));
            assertThat(bodies).allSatisfy(r->assertThat(r.getStatusCode()).as(String.valueOf(r.getBody())).isEqualTo(HttpStatus.OK));
            assertThat(bodies.stream().mapToInt(r->((Number)r.getBody().get("moved")).intValue()).sum()).isEqualTo(30);
            assertThat(countIn(second)).isEqualTo(30*(round+1));
        }
    }
    @Test void twoRegistrarsMovingDifferentStudentsDoNotOverfillASection() throws Exception {
        long to=section(second,stem,"RE Last seats","11",5);
        var a=new ArrayList<Map<String,Object>>();var b=new ArrayList<Map<String,Object>>();
        for(int i=0;i<4;i++){a.add(pick(enrolled("Left"+i,first,null).enrollment(),0,to));b.add(pick(enrolled("Right"+i,first,null).enrollment(),0,to));}
        var bodies=together(()->moveCall(first,second,a),()->moveCall(first,second,b));
        assertThat(bodies).allSatisfy(r->assertThat(r.getBody()).containsEntry("moved",4));
        assertThat(db.queryForObject("SELECT count(*) FROM enrollments WHERE section_id=?",Integer.class,to)).isEqualTo(5);assertThat(countIn(second)).isEqualTo(8);
    }
    @Test void aMoveAndAnIntakeReviewLeaveOneLiveApplication() throws Exception {
        for(int round=0;round<4;round++){
            var student=enrolled("Raced"+round,first,null);
            long app=db.queryForObject("INSERT INTO applications(application_number,campus_id,term_id,program_id,student_id,category,first_name,last_name,birth_date,status,profile) SELECT ?,?,?,?,id,'returnee',first_name,last_name,birth_date,'submitted','{\"gradeLevel\":\"11\",\"track\":\"ACADEMIC\"}' FROM students WHERE id=? RETURNING id",Long.class,"APP-"+UUID.randomUUID(),campus,second,stem,student.student());
            var answers=together(()->moveCall(first,second,List.of(pick(student.enrollment(),0,null))),()->call(HttpMethod.POST,"/api/intake/applications/"+app+"/review",Map.of("version",0),token));
            assertThat(answers.getFirst().getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(answers.getLast().getStatusCode()).as(String.valueOf(answers.getLast().getBody())).isEqualTo(HttpStatus.OK);
            assertThat(db.queryForObject("SELECT count(*) FROM applications WHERE student_id=? AND term_id=? AND status IN ('pre_enlisted','enrolled')",Integer.class,student.student(),second)).isEqualTo(1);
        }
    }
    List<ResponseEntity<Map>> together(Callable<ResponseEntity<Map>> one,Callable<ResponseEntity<Map>> two) throws Exception {
        var start=new CountDownLatch(1);
        try(var executor=Executors.newFixedThreadPool(2)){
            var a=executor.submit(()->{start.await();return one.call();});var b=executor.submit(()->{start.await();return two.call();});start.countDown();
            return List.of(a.get(30,TimeUnit.SECONDS),b.get(30,TimeUnit.SECONDS));
        }
    }
    @Test void seatsGoByLastNameAndTheRestMoveWithoutASection(){
        long to=section(second,stem,"RE Two seats","11",2);
        var c=enrolled("Cruz",first,null);var a=enrolled("Abad",first,null);var b=enrolled("Bello",first,null);
        Map body=move(first,second,List.of(pick(c.enrollment(),0,to),pick(a.enrollment(),0,to),pick(b.enrollment(),0,to)));
        assertThat(body).containsEntry("moved",3);
        assertThat(results(body)).extracting(row->id(row.get("enrollmentId")),row->row.get("result")).containsExactly(tuple(a.enrollment(),"moved"),tuple(b.enrollment(),"moved"),tuple(c.enrollment(),"moved_without_section"));
    }
    @Test void whatChangedAfterThePreviewSkipsOnlyThatStudent(){
        long old=section(second,stem,"RE 11-C","11",20),clazz=classOf(old),to=section(next,stem,"RE 12-C","Grade 12",20);
        long wrongTerm=section(first,stem,"RE Wrong term","12",5),wrongProgram=section(next,abm,"RE Wrong program","12",5),wrongLevel=section(next,stem,"RE Wrong level","11",5);
        var good=passed("Agood",old,clazz);var stale=passed("Bstale",old,clazz);var inc=enrolled("Cinc",second,old);join(clazz,inc.enrollment());grade(clazz,inc.enrollment(),1,null,"INC","submitted");
        var known=enrolled("Dknown",second,old);join(clazz,known.enrollment());grade(clazz,known.enrollment(),1,null,"INC","submitted");
        var t=passed("Eterm",old,clazz);var p=passed("Fprogram",old,clazz);var l=passed("Glevel",old,clazz);
        db.update("UPDATE enrollments SET version=1 WHERE id=?",stale.enrollment());
        Map body=move(second,next,List.of(pick(good.enrollment(),0,to),pick(stale.enrollment(),0,to),pick(inc.enrollment(),0,to),pick(known.enrollment(),0,to,"OPEN_INC"),
            pick(t.enrollment(),0,wrongTerm),pick(p.enrollment(),0,wrongProgram),pick(l.enrollment(),0,wrongLevel),pick(Long.MAX_VALUE,0,null)));
        assertThat(body).containsEntry("moved",2).containsEntry("skipped",6);
        assertThat(results(body)).filteredOn(row->"moved".equals(row.get("result"))).extracting(row->id(row.get("enrollmentId"))).containsExactly(good.enrollment(),known.enrollment());
        assertThat(results(body)).filteredOn(row->"skipped".equals(row.get("result"))).allSatisfy(row->assertThat(row.get("reason").toString()).isNotBlank());
        assertThat(countIn(next)).isEqualTo(2);
    }
    @Test void wrongRequestsAndOtherAccountsAreRefused(){
        var student=enrolled("Scope",first,null);var one=pick(student.enrollment(),0,null);
        long elsewhere=db.queryForObject("INSERT INTO sections(campus_id,term_id,program_id,name,grade_level,capacity) VALUES (?,?,?,'RE Elsewhere','11',5) RETURNING id",Long.class,other,second,stem);
        assertThat(call(HttpMethod.GET,PREVIEW+"?campusId="+other+"&sourceTermId="+first+"&targetTermId="+second,null,token).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(call(HttpMethod.POST,MOVE,Map.of("campusId",other,"sourceTermId",first,"targetTermId",second,"students",List.of(one)),token).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(previewCall(second,first,"").getStatusCode()).as("backwards").isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(previewCall(first,first,"").getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(previewCall(second,next,"&placement=same_name").getStatusCode()).as("names carry the grade level").isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(previewCall(first,second,"&placement=section&targetSectionId="+elsewhere).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        long pastYear=db.queryForObject("INSERT INTO academic_years(label,starts_on,ends_on) VALUES (?,'1990-06-01','1992-05-31') RETURNING id",Long.class,"P"+UUID.randomUUID().toString().substring(0,12));
        long past=term(pastYear,"A","Past A","1990-06-01","1990-10-31"),ended=term(pastYear,"B","Past B","1991-06-01","1991-10-31");
        assertThat(previewCall(past,ended,"").getBody().get("detail").toString()).isEqualTo("The new term has already ended.");
        assertThat(moveCall(second,first,List.of(one)).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(moveCall(first,second,List.of(one,one)).getStatusCode()).as("the same student twice").isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(moveCall(first,second,List.of()).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        var many=new ArrayList<Map<String,Object>>();for(long i=1;i<=101;i++)many.add(pick(i,0,null));
        assertThat(moveCall(first,second,many).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        String teacherToken=login(teacher);
        assertThat(call(HttpMethod.GET,PREVIEW+"?campusId="+campus+"&sourceTermId="+first+"&targetTermId="+second,null,teacherToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(call(HttpMethod.POST,MOVE,Map.of("campusId",campus,"sourceTermId",first,"targetTermId",second,"students",List.of(one)),teacherToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(call(HttpMethod.POST,CONFIRM,Map.of("date",DAY.toString(),"students",List.of(Map.of("applicationId",1,"version",0))),teacherToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(call(HttpMethod.POST,RELEASE,Map.of("reason","No","students",List.of(Map.of("applicationId",1,"version",0,"enrollmentVersion",0))),teacherToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(countIn(second)).isZero();
    }
    @Test void aBusyRecordAnswersWithAPlainMessageAndSavesNothing() throws Exception {
        var student=enrolled("Busy",first,null);
        try(Connection held=DriverManager.getConnection(PostgresSupport.DATABASE.getJdbcUrl("postgres","postgres"),"postgres","")){
            held.setAutoCommit(false);try(var lock=held.createStatement()){lock.execute("SELECT pg_advisory_xact_lock(142014)");}
            var answer=moveCall(first,second,List.of(pick(student.enrollment(),0,null)));
            assertThat(answer.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);assertThat(answer.getBody().get("detail").toString()).contains("No one in this group was moved");
            held.rollback();
        }
        assertThat(countIn(second)).isZero();
        assertThat(moveOne(first,second,student,null)).as("the same request works afterwards").containsEntry("result","moved_without_section");
    }

    @Test void oneRefusedArrivalDoesNotStopTheOthers(){
        long to=section(second,stem,"RE Arrivals","11",9);var ids=new ArrayList<Long>();
        for(String name:List.of("Uno","Dos","Tres"))ids.add(id(moveOne(first,second,enrolled(name,first,null),to).get("applicationId")));
        assertThat(results(arrive(DAY,ids.toArray()))).as("no approved dates yet").allSatisfy(row->assertThat(row).containsEntry("result","skipped").containsEntry("reason","Set the first-week dates first."));
        window(second);
        db.update("UPDATE application_requirements SET status='missing' WHERE application_id=? AND requirement_code='PSA'",ids.get(1));
        var rows=results(arrive(DAY,ids.toArray()));
        assertThat(rows).extracting(row->row.get("result")).containsExactly("confirmed","skipped","confirmed");
        assertThat(rows.get(1).get("reason").toString()).contains("mandatory credential");
        assertThat(db.queryForList("SELECT status FROM enrollments WHERE term_id=? AND section_id=? ORDER BY application_id",String.class,second,to)).containsExactly("enrolled","provisional","enrolled");
        assertThat(db.queryForObject("SELECT count(*) FROM orientation_attendance WHERE application_id=?",Integer.class,ids.get(1))).as("the refused student keeps no mark").isZero();
        assertThat(db.queryForObject("SELECT recorded_by FROM orientation_attendance WHERE application_id=? AND status='present'",Long.class,ids.getFirst())).isEqualTo(actor);
        assertThat(results(arrive(DAY,ids.getFirst())).getFirst()).as("sent twice").containsEntry("result","already_done");
        assertThat(db.queryForObject("SELECT count(*) FROM orientation_attendance WHERE application_id=?",Integer.class,ids.getFirst())).isEqualTo(1);
    }
    @Test void arrivalsKeepAnAbsentMarkAndTheApprovedDates(){
        window(second);var student=enrolled("Absent",first,null);long app=id(moveOne(first,second,student,null).get("applicationId"));
        db.update("INSERT INTO orientation_attendance(application_id,attendance_date,status) VALUES (?,?,'absent')",app,DAY);
        assertThat(results(arrive(DAY,app)).getFirst()).containsEntry("result","skipped").containsEntry("reason","Marked absent on this date.");
        assertThat(db.queryForObject("SELECT status FROM orientation_attendance WHERE application_id=?",String.class,app)).isEqualTo("absent");
        assertThat(results(arrive(DAY.minusDays(30),app)).getFirst().get("reason").toString()).contains("outside the approved");
        assertThat(results(arrive(LocalDate.now().plusDays(2),app)).getFirst()).containsEntry("result","skipped");
        assertThat(results(arrive(DAY.minusDays(1),app)).getFirst()).containsEntry("result","confirmed");
        long foreign=db.queryForObject("INSERT INTO applications(application_number,campus_id,term_id,program_id,category,first_name,last_name,birth_date,status) VALUES (?,?,?,?,'new','A','B','2001-01-01','pre_enlisted') RETURNING id",Long.class,"APP-"+UUID.randomUUID(),other,second,stem);
        assertThat(results(arrive(DAY,foreign)).getFirst()).containsEntry("result","skipped").containsEntry("reason","Application not found.");
    }
    @Test void aStudentAlreadyMarkedPresentIsConfirmedWithoutASecondMark(){
        window(second);var student=enrolled("Seen",first,null);long app=id(moveOne(first,second,student,null).get("applicationId"));
        db.update("INSERT INTO orientation_attendance(application_id,attendance_date,status) VALUES (?,?,'present')",app,DAY.minusDays(2));
        var early=enrolled("Tooearly",first,null);long tooEarly=id(moveOne(first,second,early,null).get("applicationId"));
        db.update("INSERT INTO orientation_attendance(application_id,attendance_date,status) VALUES (?,?,'present')",tooEarly,DAY.minusDays(20));
        assertThat(results(arrive(DAY,app,tooEarly))).allSatisfy(row->assertThat(row).containsEntry("result","confirmed"));
        assertThat(db.queryForList("SELECT attendance_date FROM orientation_attendance WHERE application_id=?",LocalDate.class,app)).containsExactly(DAY.minusDays(2));
        assertThat(db.queryForObject("SELECT count(*) FROM orientation_attendance WHERE application_id=? AND attendance_date=?",Integer.class,tooEarly,DAY)).as("a mark outside the approved dates does not count").isEqualTo(1);
    }
    @Test void givingBackAPlaceFreesTheSeatAndTheStudentCanMoveAgain(){
        long to=section(second,stem,"RE One seat","11",1),electives=section(second,stem,"RE Electives","11",9),home=classOf(to),elective=classOf(electives);
        var student=enrolled("Noshow",first,null);var waiting=enrolled("Zwaiting",first,null);
        long app=id(moveOne(first,second,student,to).get("applicationId")),held=db.queryForObject("SELECT id FROM enrollments WHERE application_id=?",Long.class,app);
        assertThat(moveOne(first,second,waiting,to)).containsEntry("result","moved_without_section");
        join(elective,held);db.update("INSERT INTO class_membership_exclusions(class_id,enrollment_id) VALUES (?,?)",home,held);
        db.update("INSERT INTO school_calendar_days(campus_id,term_id,school_date,is_school_day,reason) SELECT ?,id,starts_on,true,'Synthetic' FROM academic_terms WHERE id=?",campus,second);
        db.update("INSERT INTO daily_academic_attendance(enrollment_id,attendance_date,status) SELECT ?,starts_on,'absent' FROM academic_terms WHERE id=?",held,second);
        assertThat(release(app,0,9)).as("another registrar changed it").containsEntry("result","skipped");

        db.update("UPDATE application_requirements SET status='missing' WHERE application_id=? AND requirement_code='VOUCHER'",app);
        assertThat(release(app,0,0)).containsEntry("result","released");
        assertThat(db.queryForObject("SELECT count(*) FROM enrollments WHERE id=?",Integer.class,held)).isZero();
        assertThat(db.queryForObject("SELECT count(*) FROM class_memberships WHERE enrollment_id=?",Integer.class,held)).isZero();
        assertThat(db.queryForMap("SELECT status,profile->>'releaseReason' AS reason,version FROM applications WHERE id=?",app)).isEqualTo(Map.of("status","withdrawn","reason","Did not come back","version",1));
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='enrollments' AND operation='DELETE' AND actor_id=? AND old_data->>'id'=?",Integer.class,actor,Long.toString(held))).isEqualTo(1);
        // The student page and Academic History go back to the last live application, not the one that was given back.
        assertThat(call(HttpMethod.GET,"/api/students/"+student.student(),null,token).getBody()).containsEntry("voucher_status","verified");
        String old=db.queryForObject("SELECT application_number FROM applications WHERE id=?",String.class,student.application());
        assertThat((Map)call(HttpMethod.GET,"/api/academic/history/students/"+student.student(),null,token).getBody().get("credentials")).containsEntry("applicationNumber",old);

        assertThat(item(preview(first,second,""),student)).containsEntry("group","ready");
        assertThat(moveOne(first,second,student,to)).containsEntry("result","moved");
    }
    @Test void aPlaceInUseIsNotGivenBack(){
        long to=section(second,stem,"RE In use","11",20),electives=section(second,stem,"RE In use electives","11",9),clazz=classOf(to),elective=classOf(electives);
        var texts=new LinkedHashMap<String,java.util.function.Consumer<long[]>>();
        texts.put("special order",row->db.update("INSERT INTO student_special_orders(enrollment_id,number,issued_on,issuing_authority,updated_by,created_by) VALUES (?,'SO-1','2026-01-01','Synthetic',?,?)",row[1],actor,actor));
        texts.put("submitted grades",row->{join(clazz,row[1]);grade(clazz,row[1],1,80,null,"submitted");});
        texts.put("draft grades from the class roster first",row->{join(clazz,row[1]);grade(clazz,row[1],1,null,null,"draft");});
        texts.put("marked present",row->db.update("INSERT INTO orientation_attendance(application_id,attendance_date,status) VALUES (?,?,'present')",row[0],DAY));
        texts.put("withdrawal request",row->db.update("INSERT INTO withdrawals(enrollment_id,reason) VALUES (?,'Synthetic')",row[1]));
        texts.put("Another office",row->db.update("INSERT INTO guidance_cases(enrollment_id,reason) VALUES (?,'Synthetic')",row[1]));
        texts.put("already confirmed",row->{db.update("INSERT INTO orientation_attendance(application_id,attendance_date,status) VALUES (?,?,'present')",row[0],DAY);
            db.update("UPDATE enrollments SET status='enrolled',attendance_verified_at=now(),attendance_verified_by=?,confirmed_at=now(),confirmed_by=? WHERE id=?",actor,actor,row[1]);});
        // Last: this finalizes a section the student only visits for one class.
        texts.put("finalized grades",row->{join(elective,row[1]);db.update("INSERT INTO section_grading_windows(section_id,grading_period_id,term_id,finalized_at,finalized_by,locked_at,locked_by,reason) VALUES (?,?,?,now(),?,now(),?,'Synthetic')",electives,period(second,1),second,actor,actor);});
        for(var entry:texts.entrySet()){
            long app=id(moveOne(first,second,enrolled("Used",first,null),to).get("applicationId")),held=db.queryForObject("SELECT id FROM enrollments WHERE application_id=?",Long.class,app);
            entry.getValue().accept(new long[]{app,held});
            Map row=release(app,0,0);
            assertThat(row).as(entry.getKey()).containsEntry("result","skipped");assertThat(row.get("reason").toString()).contains(entry.getKey());
            assertThat(db.queryForObject("SELECT count(*) FROM enrollments WHERE id=?",Integer.class,held)).isEqualTo(1);
        }
    }
    @Test void aHeldPlaceDoesNotBlockADocumentForTheOldTerm(){
        long old=section(first,stem,"RE Document","11",9),clazz=classOf(old);var student=enrolled("Document",first,old);join(clazz,student.enrollment());grade(clazz,student.enrollment(),1,90,null,"finalized");
        moveOne(first,second,student,null);
        long policyId=db.queryForObject("""
            INSERT INTO official_document_policies(campus_id,program_id,document_type,institution_name,institution_address,signatories,template_reference,so_required,so_max_length,approval_reference,approved_by,approved_at,created_by,updated_by)
            VALUES (?,?,'FORM137','Synthetic','Synthetic','Synthetic','Synthetic',false,20,'Synthetic',?,now(),?,?) ON CONFLICT(campus_id,program_id,document_type) DO UPDATE SET updated_at=now() RETURNING id
            """,Long.class,campus,stem,actor,actor,actor);
        int version=db.queryForObject("SELECT version FROM official_document_policies WHERE id=?",Integer.class,policyId);
        var body=call(HttpMethod.POST,"/api/official-documents/verify",Map.of("studentId",student.student(),"policyId",policyId,"policyVersion",version,"enrollmentIds",List.of(student.enrollment())),token);
        assertThat(body.getStatusCode()).as(String.valueOf(body.getBody())).isEqualTo(HttpStatus.OK);
        assertThat((List<String>)body.getBody().get("reasons")).noneMatch(reason->reason.startsWith("ENROLLMENT_NOT_CONFIRMED")||reason.startsWith("WITHDRAWAL"));
    }

    @Test void previewQueriesDoNotGrowWithTheNumberOfStudents(){
        var user=new StaffIdentity(actor,"registrar","Registrar",List.of(),UUID.randomUUID(),java.time.Instant.now(),false);
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(user,null,List.of()));
        try{
            enrolled("Few",first,null);int few=previewStatements();
            for(int i=0;i<30;i++)enrolled("Many"+i,first,null);
            assertThat(previewStatements()).isEqualTo(few);
        }finally{SecurityContextHolder.clearContext();}
    }
    int previewStatements(){
        var spy=Mockito.spy(new NamedParameterJdbcTemplate(db));
        new ReEnrollmentService(spy,policy,enrollments,json,transactions).preview(campus,first,second,null,null,"same_name",null);
        return Mockito.mockingDetails(spy).getInvocations().size();
    }

    /** Quick in the suite. For a measurement run with -Dici.reenrollment.students=4000. */
    @Test void aWholeCampusCanBePreviewedAndMoved(){
        int students=Integer.getInteger("ici.reenrollment.students",150);
        String key="L"+UUID.randomUUID().toString().substring(0,8);
        long old=section(second,stem,key+" 11","11",10000),clazz=classOf(old),clazz2=classOf(old),to=section(next,stem,key+" 12","12",10000);long grading=period(second,1);
        db.update("INSERT INTO students(student_number,first_name,last_name,birth_date,campus_id,program_id) SELECT ?||n,'Synthetic'||n,'Person'||lpad(n::text,5,'0'),DATE '1800-01-01'+n,?,? FROM generate_series(1,?) n",key,campus,stem,students);
        db.update("INSERT INTO guardians(student_id,full_name,relationship,is_primary) SELECT id,'Synthetic Guardian','mother',true FROM students WHERE student_number LIKE ?",key+"%");
        db.update("INSERT INTO applications(application_number,campus_id,term_id,program_id,student_id,category,first_name,last_name,birth_date,status,profile) SELECT 'APP-'||student_number,?,?,?,id,'new',first_name,last_name,birth_date,'enrolled','{\"gradeLevel\":\"11\"}' FROM students WHERE student_number LIKE ?",campus,second,stem,key+"%");
        db.update("INSERT INTO application_requirements(application_id,requirement_code,status) SELECT a.id,t.code,'submitted' FROM applications a CROSS JOIN requirement_types t WHERE a.application_number LIKE ?","APP-"+key+"%");
        db.update("INSERT INTO orientation_attendance(application_id,attendance_date,status) SELECT id,?,'present' FROM applications WHERE application_number LIKE ?",DAY,"APP-"+key+"%");
        db.update("INSERT INTO enrollments(student_id,application_id,campus_id,term_id,program_id,status,attendance_verified_at,attendance_verified_by,confirmed_at,confirmed_by) SELECT student_id,id,campus_id,term_id,program_id,'enrolled',now(),?,now(),? FROM applications WHERE application_number LIKE ?",actor,actor,"APP-"+key+"%");
        // Placed after the insert: the seat check counts per row and would make the synthetic data slow, not the feature.
        db.execute((org.springframework.jdbc.core.ConnectionCallback<Void>)c->{try(var s=c.createStatement()){s.execute("SET session_replication_role=replica");s.execute("UPDATE enrollments SET section_id="+old+" WHERE term_id="+second);s.execute("SET session_replication_role=DEFAULT");}return null;});
        for(long id:List.of(clazz,clazz2)){
            db.update("INSERT INTO class_memberships(class_id,enrollment_id,section_id,term_id) SELECT ?,id,?,? FROM enrollments WHERE term_id=?",id,old,second,second);
            db.update("INSERT INTO grades(class_id,enrollment_id,term_id,grading_period_id,value,state) SELECT ?,id,?,?,85,'finalized' FROM enrollments WHERE term_id=?",id,second,grading,second);
        }
        long start=System.nanoTime();Map body=preview(second,next,"&placement=section&targetSectionId="+to);long previewMs=(System.nanoTime()-start)/1_000_000;
        assertThat((Map)body.get("counts")).isEqualTo(Map.of("ready",students,"check",0,"cannot",0,"done",0));
        var picks=((List<Map>)body.get("items")).stream().map(row->pick(id(row.get("enrollmentId")),((Number)row.get("version")).intValue(),to)).toList();
        var times=new ArrayList<Long>();
        for(int from=0;from<picks.size();from+=100){
            var group=picks.subList(from,Math.min(from+100,picks.size()));start=System.nanoTime();
            assertThat(move(second,next,group)).containsEntry("moved",group.size());times.add((System.nanoTime()-start)/1_000_000);
        }
        start=System.nanoTime();assertThat((Map)preview(second,next,"").get("counts")).containsEntry("done",students);long againMs=(System.nanoTime()-start)/1_000_000;
        assertThat(countIn(next)).isEqualTo(students);
        window(next);var arrivals=db.queryForList("SELECT id FROM applications WHERE term_id=? ORDER BY id LIMIT 25",Long.class,next);
        start=System.nanoTime();assertThat(results(arrive(DAY,arrivals.toArray()))).allSatisfy(row->assertThat(row).containsEntry("result","confirmed"));long arriveMs=(System.nanoTime()-start)/1_000_000;
        System.out.printf("Re-enrollment of %d students: preview %d ms, moves of up to 100 %s ms, preview after %d ms, 25 arrivals %d ms%n",students,previewMs,times,againMs,arriveMs);
    }
}
