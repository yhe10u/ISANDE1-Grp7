package ph.edu.ici;

import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import static org.assertj.core.api.Assertions.*;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT)
class AcademicAssignmentsTest {
    @DynamicPropertySource static void properties(DynamicPropertyRegistry r){
        r.add("spring.datasource.url",()->PostgresSupport.DATABASE.getJdbcUrl("postgres","postgres"));
        r.add("spring.datasource.username",()->"postgres");r.add("spring.datasource.password",()->"");
        r.add("ici.auth.secret",()->PostgresSupport.SECRET);r.add("ici.bootstrap.enabled",()->false);
    }

    @Autowired TestRestTemplate rest;@Autowired JdbcTemplate db;@Autowired PasswordEncoder encoder;
    final String password="Academic-Test-Password-2026!";
    long campus,otherCampus,program,year,term,section,subject;
    long registrar,teacher,otherTeacher,otherCampusTeacher,adviser,otherAdviser;
    String registrarToken,teacherToken,otherTeacherToken,adviserToken,otherAdviserToken;

    String suffix(){return UUID.randomUUID().toString().replace("-","").substring(0,12);}
    long staff(String role,long assignedCampus){
        String name="academic-"+suffix();
        long id=db.queryForObject("INSERT INTO users(username,email,full_name,password_hash) VALUES(?,?,?,?) RETURNING id",Long.class,
                name,name+"@example.invalid",name,encoder.encode(password));
        db.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) VALUES(?,?,?)",id,role,assignedCampus);
        return id;
    }
    String login(long id){
        String name=db.queryForObject("SELECT username FROM users WHERE id=?",String.class,id);
        return (String)rest.postForObject("/api/auth/login",Map.of("username",name,"password",password),Map.class).get("accessToken");
    }
    ResponseEntity<Map> call(HttpMethod method,String path,Object body,String token){
        var headers=new HttpHeaders();if(token!=null)headers.setBearerAuth(token);headers.setContentType(MediaType.APPLICATION_JSON);
        return rest.exchange(path,method,new HttpEntity<>(body,headers),Map.class);
    }

    @BeforeEach void setup(){
        campus=db.queryForObject("SELECT id FROM campuses WHERE code='ILIGAN'",Long.class);
        otherCampus=db.queryForObject("SELECT id FROM campuses WHERE code='BUGO'",Long.class);
        program=db.queryForObject("SELECT id FROM programs WHERE code='STEM'",Long.class);
        String key=suffix();
        year=db.queryForObject("INSERT INTO academic_years(label,starts_on,ends_on) VALUES (?,'2026-06-01','2027-04-30') RETURNING id",Long.class,"AY"+key);
        term=db.queryForObject("INSERT INTO academic_terms(academic_year_id,code,name,starts_on,ends_on) VALUES (?,?,'First Term','2026-06-01','2026-10-31') RETURNING id",Long.class,year,"T"+key);
        section=db.queryForObject("INSERT INTO sections(campus_id,term_id,program_id,name,grade_level,capacity) VALUES (?,?,?,?,'Grade 11',30) RETURNING id",Long.class,campus,term,program,"Section "+key);
        subject=db.queryForObject("INSERT INTO subjects(code,name,units) VALUES (?,?,1) RETURNING id",Long.class,"SUB"+key,"Test Subject");
        registrar=staff("ROLE_REGISTRAR",campus);teacher=staff("ROLE_TEACHER",campus);otherTeacher=staff("ROLE_TEACHER",campus);
        otherCampusTeacher=staff("ROLE_TEACHER",otherCampus);adviser=staff("ROLE_ADVISER",campus);otherAdviser=staff("ROLE_ADVISER",campus);
        registrarToken=login(registrar);teacherToken=login(teacher);otherTeacherToken=login(otherTeacher);
        adviserToken=login(adviser);otherAdviserToken=login(otherAdviser);
    }

    Map<String,Object> offeringInput(long teacherId){
        return Map.of("academicYearId",year,"termId",term,"sectionId",section,"subjectId",subject,"teacherId",teacherId);
    }
    Map<String,Object> offeringInput(long sectionId,long subjectId,long teacherId){
        return Map.of("academicYearId",year,"termId",term,"sectionId",sectionId,"subjectId",subjectId,"teacherId",teacherId);
    }
    Map<String,Object> createOffering(long teacherId){
        var response=call(HttpMethod.POST,"/api/academic/class-offerings",offeringInput(teacherId),registrarToken);
        assertThat(response.getStatusCode()).as(response.toString()).isEqualTo(HttpStatus.CREATED);
        return response.getBody();
    }
    Map<String,Object> createOffering(long sectionId,long subjectId,long teacherId){
        var response=call(HttpMethod.POST,"/api/academic/class-offerings",offeringInput(sectionId,subjectId,teacherId),registrarToken);
        assertThat(response.getStatusCode()).as(response.toString()).isEqualTo(HttpStatus.CREATED);
        return response.getBody();
    }
    long studentEnrollment(String name){
        long student=db.queryForObject("INSERT INTO students(student_number,first_name,last_name,birth_date,phone) VALUES (?,?,'Student','2009-01-01','09171234567') RETURNING id",Long.class,"STU-"+suffix(),name);
        long application=db.queryForObject("""
            INSERT INTO applications(application_number,campus_id,term_id,program_id,student_id,category,first_name,last_name,birth_date)
            VALUES (?,?,?, ?,?,'new',?,'Student','2009-01-01') RETURNING id
            """,Long.class,"APP-"+suffix(),campus,term,program,student,name);
        db.update("INSERT INTO application_requirements(application_id,requirement_code,status) VALUES (?,'FORM137','missing')",application);
        return db.queryForObject("""
            INSERT INTO enrollments(student_id,application_id,campus_id,term_id,program_id,section_id,status)
            VALUES (?,?,?,?,?,?,'provisional') RETURNING id
            """,Long.class,student,application,campus,term,program,section);
    }
    long withdrawal(long enrollment,String reason){
        long id=db.queryForObject("INSERT INTO withdrawals(enrollment_id,reason) VALUES (?,?) RETURNING id",Long.class,enrollment,reason);
        db.update("INSERT INTO withdrawal_clearances(withdrawal_id,office,status) VALUES (?,'adviser','pending')",id);
        return id;
    }

    @Test void registrarCanCreateAndReassignClassOfferingsWithCampusRoleValidation(){
        var created=createOffering(teacher);long id=((Number)created.get("classId")).longValue();
        assertThat(((Number)created.get("teacherId")).longValue()).isEqualTo(teacher);assertThat(created).containsEntry("version",0);
        String assignments="/api/academic/assignments?academicYearId="+year+"&termId="+term+"&campusId="+campus;
        var list=call(HttpMethod.GET,assignments,null,registrarToken);
        assertThat(list.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat((List)list.getBody().get("classes")).hasSize(1);
        assertThat((List<Map>)list.getBody().get("teachers")).extracting(row->((Number)row.get("id")).longValue()).contains(teacher,otherTeacher);

        var reassignment=Map.of("academicYearId",year,"termId",term,"teacherId",otherTeacher,"version",0);
        var saved=call(HttpMethod.PUT,"/api/academic/class-offerings/"+id+"/teacher",reassignment,registrarToken);
        assertThat(saved.getStatusCode()).isEqualTo(HttpStatus.OK);assertThat(((Number)saved.getBody().get("teacherId")).longValue()).isEqualTo(otherTeacher);assertThat(saved.getBody()).containsEntry("version",1);
        assertThat(call(HttpMethod.PUT,"/api/academic/class-offerings/"+id+"/teacher",reassignment,registrarToken).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);

        var crossCampus=new HashMap<String,Object>(reassignment);crossCampus.put("teacherId",otherCampusTeacher);crossCampus.put("version",1);
        assertThat(call(HttpMethod.PUT,"/api/academic/class-offerings/"+id+"/teacher",crossCampus,registrarToken).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        var wrongYear=new HashMap<String,Object>(reassignment);wrongYear.put("academicYearId",year+100000);wrongYear.put("version",1);
        assertThat(call(HttpMethod.PUT,"/api/academic/class-offerings/"+id+"/teacher",wrongYear,registrarToken).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(call(HttpMethod.GET,"/api/academic/assignments?academicYearId="+year+"&termId="+term+"&campusId="+otherCampus,null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(call(HttpMethod.POST,"/api/academic/class-offerings",offeringInput(teacher),teacherToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='class_offerings' AND operation='UPDATE' AND actor_id=?",Integer.class,registrar)).isEqualTo(1);
    }

    @Test void teachersReadOnlyTheirAssignedClassesAndStudents(){
        long assigned=((Number)createOffering(teacher).get("classId")).longValue();
        String key=suffix();
        long secondSection=db.queryForObject("INSERT INTO sections(campus_id,term_id,program_id,name,grade_level,capacity) VALUES (?,?,?,?,'Grade 11',30) RETURNING id",Long.class,campus,term,program,"Section "+key);
        long secondSubject=db.queryForObject("INSERT INTO subjects(code,name,units) VALUES (?,?,1) RETURNING id",Long.class,"SUB"+key,"Second Subject");
        long other=((Number)createOffering(secondSection,secondSubject,otherTeacher).get("classId")).longValue();
        long enrollment=studentEnrollment("Ari");
        db.update("INSERT INTO class_memberships(class_id,enrollment_id,section_id,term_id) VALUES (?,?,?,?)",assigned,enrollment,section,term);

        String listPath="/api/academic/classes?academicYearId="+year+"&termId="+term;
        var own=call(HttpMethod.GET,listPath,null,teacherToken);assertThat(own.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat((List<Map>)own.getBody().get("items")).extracting(row->((Number)row.get("classId")).longValue()).containsExactly(assigned);
        var detail=call(HttpMethod.GET,"/api/academic/classes/"+assigned+"?academicYearId="+year+"&termId="+term,null,teacherToken);
        assertThat(detail.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat((List<Map>)detail.getBody().get("students")).singleElement().satisfies(row->assertThat(row).containsEntry("name","Ari Student").containsEntry("requirementsStatus","Incomplete"));
        assertThat(call(HttpMethod.GET,"/api/academic/classes/"+other+"?academicYearId="+year+"&termId="+term,null,teacherToken).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(call(HttpMethod.GET,listPath,null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(call(HttpMethod.GET,"/api/academic/classes/"+assigned+"?academicYearId="+year+"&termId="+(term+1),null,teacherToken).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    }

    @Test void advisersAndTeachersCanReadAcademicTermsButOtherRolesCannot(){
        for(String token:List.of(adviserToken,teacherToken)){
            var response=call(HttpMethod.GET,"/api/academic/terms",null,token);
            assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat((List<Map>)response.getBody().get("years")).extracting(row->((Number)row.get("id")).longValue()).contains(year);
            assertThat((List<Map>)response.getBody().get("terms")).extracting(row->((Number)row.get("id")).longValue()).contains(term);
        }
        assertThat(call(HttpMethod.GET,"/api/academic/terms",null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(call(HttpMethod.GET,"/api/academic/terms",null,null).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    @Test void advisoryRostersAndWithdrawalDecisionsFollowTheAssignedSection(){
        long enrollment=studentEnrollment("Mina");
        var assignAdviser=Map.of("academicYearId",year,"termId",term,"adviserId",adviser,"version",0);
        var assigned=call(HttpMethod.PUT,"/api/academic/sections/"+section+"/adviser",assignAdviser,registrarToken);
        assertThat(assigned.getStatusCode()).isEqualTo(HttpStatus.OK);assertThat(((Number)assigned.getBody().get("adviserId")).longValue()).isEqualTo(adviser);assertThat(assigned.getBody()).containsEntry("version",1);

        String rosterPath="/api/academic/advisory/rosters?academicYearId="+year+"&termId="+term;
        var roster=call(HttpMethod.GET,rosterPath,null,adviserToken);assertThat(roster.getStatusCode()).isEqualTo(HttpStatus.OK);
        List<Map> sections=(List<Map>)roster.getBody().get("sections");assertThat(sections).hasSize(1).singleElement().satisfies(row->{
            assertThat(((Number)row.get("id")).longValue()).isEqualTo(section);assertThat(row).containsEntry("name",db.queryForObject("SELECT name FROM sections WHERE id=?",String.class,section));
            assertThat((List<Map>)row.get("students")).singleElement().satisfies(student->assertThat(student).containsEntry("name","Mina Student").containsEntry("enrollmentStatus","Pre-enlisted").containsEntry("requirementsStatus","Incomplete"));
        });
        assertThat(((List)call(HttpMethod.GET,rosterPath,null,otherAdviserToken).getBody().get("sections"))).isEmpty();

        long first=withdrawal(enrollment,"Family relocation");
        var queue=call(HttpMethod.GET,"/api/academic/withdrawal-endorsements",null,adviserToken);
        assertThat((List<Map>)queue.getBody().get("items")).extracting(row->((Number)row.get("withdrawalId")).longValue()).contains(first);
        assertThat(((List)call(HttpMethod.GET,"/api/academic/withdrawal-endorsements",null,otherAdviserToken).getBody().get("items"))).isEmpty();
        var decision=Map.of("decision","cleared","notes","Adviser reviewed the request","version",0);
        assertThat(call(HttpMethod.PUT,"/api/academic/withdrawal-endorsements/"+first,decision,otherAdviserToken).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        var cleared=call(HttpMethod.PUT,"/api/academic/withdrawal-endorsements/"+first,decision,adviserToken);
        assertThat(cleared.getStatusCode()).isEqualTo(HttpStatus.OK);assertThat(cleared.getBody()).containsEntry("endorsementStatus","cleared").containsEntry("withdrawalStatus","pending").containsEntry("version",1);
        assertThat(db.queryForObject("SELECT status FROM withdrawals WHERE id=?",String.class,first)).isEqualTo("pending");
        assertThat(db.queryForObject("SELECT acted_by FROM withdrawal_clearances WHERE withdrawal_id=? AND office='adviser'",Long.class,first)).isEqualTo(adviser);
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='withdrawal_clearances' AND operation='UPDATE' AND actor_id=?",Integer.class,adviser)).isEqualTo(1);
        assertThat(call(HttpMethod.PUT,"/api/academic/withdrawal-endorsements/"+first,decision,adviserToken).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);

        long rejected=withdrawal(studentEnrollment("Nico"),"Moving schools");
        var reject=Map.of("decision","rejected","version",0);
        var result=call(HttpMethod.PUT,"/api/academic/withdrawal-endorsements/"+rejected,reject,adviserToken);
        assertThat(result.getStatusCode()).isEqualTo(HttpStatus.OK);assertThat(result.getBody()).containsEntry("withdrawalStatus","rejected");
        assertThat(db.queryForObject("SELECT status FROM withdrawals WHERE id=?",String.class,rejected)).isEqualTo("rejected");
    }

    @Test void advisoryClassRecordsShowOnlySubmittedGradesForTheAssignedSection(){
        var assignAdviser=Map.of("academicYearId",year,"termId",term,"adviserId",adviser,"version",0);
        assertThat(call(HttpMethod.PUT,"/api/academic/sections/"+section+"/adviser",assignAdviser,registrarToken).getStatusCode()).isEqualTo(HttpStatus.OK);
        long classId=((Number)createOffering(teacher).get("classId")).longValue();
        long enrollment=studentEnrollment("Mina");
        db.update("INSERT INTO class_memberships(class_id,enrollment_id,section_id,term_id) VALUES (?,?,?,?)",classId,enrollment,section,term);
        long period=db.queryForObject("INSERT INTO grading_periods(term_id,code,sequence,starts_on,ends_on) VALUES (?,'Q1',1,'2026-06-01','2026-08-15') RETURNING id",Long.class,term);
        db.update("INSERT INTO grades(class_id,enrollment_id,term_id,grading_period_id,value,state) VALUES (?,?,?,?,88,'draft')",classId,enrollment,term,period);
        String path="/api/academic/advisory/class-records?academicYearId="+year+"&termId="+term+"&sectionId="+section;

        // A teacher's working draft is not visible to the adviser.
        var draft=call(HttpMethod.GET,path,null,adviserToken);
        assertThat(draft.getStatusCode()).as(draft.toString()).isEqualTo(HttpStatus.OK);
        assertThat((List<Map>)draft.getBody().get("subjects")).extracting(row->((Number)row.get("classId")).longValue()).containsExactly(classId);
        assertThat((List<Map>)draft.getBody().get("students")).singleElement().satisfies(student->assertThat((Map)student.get("grades")).isEmpty());
        assertThat(((Number)((Map)draft.getBody().get("period")).get("id")).longValue()).isEqualTo(period);

        db.update("UPDATE grades SET state='submitted' WHERE class_id=? AND enrollment_id=?",classId,enrollment);
        var submitted=call(HttpMethod.GET,path+"&gradingPeriodId="+period,null,adviserToken);
        assertThat(submitted.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat((List<Map>)submitted.getBody().get("students")).singleElement().satisfies(student->{
            Map cell=(Map)((Map)student.get("grades")).get(String.valueOf(classId));
            assertThat(cell).containsEntry("state","submitted");assertThat(((Number)cell.get("value")).doubleValue()).isEqualTo(88.0);
        });

        assertThat(call(HttpMethod.GET,path,null,otherAdviserToken).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(call(HttpMethod.GET,path+"&gradingPeriodId="+Long.MAX_VALUE,null,adviserToken).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(call(HttpMethod.GET,path,null,teacherToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(call(HttpMethod.GET,path,null,null).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    @Test void sectionAdviserAssignmentRejectsWrongRoleCampusAndStaleVersions(){
        var body=Map.of("academicYearId",year,"termId",term,"adviserId",otherCampusTeacher,"version",0);
        assertThat(call(HttpMethod.PUT,"/api/academic/sections/"+section+"/adviser",body,registrarToken).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        var assigned=Map.of("academicYearId",year,"termId",term,"adviserId",adviser,"version",0);
        assertThat(call(HttpMethod.PUT,"/api/academic/sections/"+section+"/adviser",assigned,registrarToken).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(call(HttpMethod.PUT,"/api/academic/sections/"+section+"/adviser",assigned,registrarToken).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(call(HttpMethod.PUT,"/api/academic/sections/"+section+"/adviser",assigned,adviserToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    String members(long classId){return "/api/academic/class-offerings/"+classId+"/members";}
    String scopeQuery(){return "academicYearId="+year+"&termId="+term;}
    List<Long> rosterIds(long classId){
        var detail=call(HttpMethod.GET,"/api/academic/classes/"+classId+"?"+scopeQuery(),null,teacherToken);
        assertThat(detail.getStatusCode()).isEqualTo(HttpStatus.OK);
        return ((List<Map>)detail.getBody().get("students")).stream().map(row->((Number)row.get("enrollmentId")).longValue()).toList();
    }
    long period(){return db.queryForObject("INSERT INTO grading_periods(term_id,code,sequence,starts_on,ends_on) VALUES (?,'Q1',1,'2026-06-01','2026-08-15') RETURNING id",Long.class,term);}

    @Test void removingAndReAddingAStudentUpdatesTheClassRosterAndSyncDoesNotUndoIt(){
        long keep=studentEnrollment("Keep"),drop=studentEnrollment("Drop");
        long classId=((Number)createOffering(teacher).get("classId")).longValue();
        assertThat(rosterIds(classId)).containsExactlyInAnyOrder(keep,drop);

        assertThat(call(HttpMethod.DELETE,members(classId)+"/"+drop+"?"+scopeQuery(),null,teacherToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        var removed=call(HttpMethod.DELETE,members(classId)+"/"+drop+"?"+scopeQuery(),null,registrarToken);
        assertThat(removed.getStatusCode()).as(removed.toString()).isEqualTo(HttpStatus.OK);
        assertThat(removed.getBody()).containsEntry("discardedDrafts",0);
        assertThat(rosterIds(classId)).containsExactly(keep);
        assertThat(call(HttpMethod.DELETE,members(classId)+"/"+drop+"?"+scopeQuery(),null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='class_memberships' AND operation='DELETE' AND actor_id=?",Integer.class,registrar)).isEqualTo(1);
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='class_membership_exclusions' AND operation='INSERT' AND actor_id=?",Integer.class,registrar)).isEqualTo(1);

        var sync=call(HttpMethod.POST,members(classId)+"/sync?"+scopeQuery(),null,registrarToken);
        assertThat(sync.getBody()).containsEntry("addedMembers",0);
        assertThat(rosterIds(classId)).containsExactly(keep);

        var added=call(HttpMethod.POST,members(classId),Map.of("academicYearId",year,"termId",term,"enrollmentId",drop),registrarToken);
        assertThat(added.getStatusCode()).as(added.toString()).isEqualTo(HttpStatus.CREATED);
        assertThat(rosterIds(classId)).containsExactlyInAnyOrder(keep,drop);
        assertThat(call(HttpMethod.POST,members(classId),Map.of("academicYearId",year,"termId",term,"enrollmentId",drop),registrarToken).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='class_memberships' AND operation='INSERT' AND actor_id=?",Integer.class,registrar)).isEqualTo(3); // 2 on offering creation + 1 re-add
        assertThat(db.queryForObject("SELECT count(*) FROM class_membership_exclusions WHERE class_id=?",Integer.class,classId)).isZero();
    }

    @Test void removalIsBlockedByGradesAndDraftsMustBeDiscardedExplicitly(){
        long submitted=studentEnrollment("Submitted"),draft=studentEnrollment("Draft");
        long classId=((Number)createOffering(teacher).get("classId")).longValue();long period=period();
        db.update("INSERT INTO grades(class_id,enrollment_id,term_id,grading_period_id,value,state) VALUES (?,?,?,?,88,'submitted')",classId,submitted,term,period);
        db.update("INSERT INTO grades(class_id,enrollment_id,term_id,grading_period_id,value,state) VALUES (?,?,?,?,77,'draft')",classId,draft,term,period);

        var blocked=call(HttpMethod.DELETE,members(classId)+"/"+submitted+"?"+scopeQuery()+"&discardDrafts=true",null,registrarToken);
        assertThat(blocked.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);assertThat(blocked.getBody().toString()).contains("submitted or finalized grade");
        var draftBlocked=call(HttpMethod.DELETE,members(classId)+"/"+draft+"?"+scopeQuery(),null,registrarToken);
        assertThat(draftBlocked.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);assertThat(draftBlocked.getBody().toString()).contains("discardDrafts=true");
        assertThat(rosterIds(classId)).containsExactlyInAnyOrder(submitted,draft);

        var discarded=call(HttpMethod.DELETE,members(classId)+"/"+draft+"?"+scopeQuery()+"&discardDrafts=true",null,registrarToken);
        assertThat(discarded.getStatusCode()).as(discarded.toString()).isEqualTo(HttpStatus.OK);assertThat(discarded.getBody()).containsEntry("discardedDrafts",1);
        assertThat(db.queryForObject("SELECT count(*) FROM grades WHERE enrollment_id=?",Integer.class,draft)).isZero();
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='grades' AND operation='DELETE' AND actor_id=?",Integer.class,registrar)).isEqualTo(1);
        assertThat(rosterIds(classId)).containsExactly(submitted);
    }

    @Test void aStudentOfAnotherSectionCanJoinOneClassWithinTheSameCampusAndTerm(){
        String key=suffix();
        long otherSection=db.queryForObject("INSERT INTO sections(campus_id,term_id,program_id,name,grade_level,capacity) VALUES (?,?,?,?,'Grade 11',30) RETURNING id",Long.class,campus,term,program,"Section "+key);
        long visitor=studentEnrollment("Visitor");db.update("UPDATE enrollments SET section_id=? WHERE id=?",otherSection,visitor);
        long classId=((Number)createOffering(teacher).get("classId")).longValue();
        assertThat(rosterIds(classId)).isEmpty();

        assertThat(call(HttpMethod.POST,members(classId),Map.of("academicYearId",year,"termId",term,"enrollmentId",visitor),teacherToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        var added=call(HttpMethod.POST,members(classId),Map.of("academicYearId",year,"termId",term,"enrollmentId",visitor),registrarToken);
        assertThat(added.getStatusCode()).as(added.toString()).isEqualTo(HttpStatus.CREATED);
        assertThat(rosterIds(classId)).containsExactly(visitor);
        assertThat(db.queryForObject("SELECT section_id FROM class_memberships WHERE class_id=? AND enrollment_id=?",Long.class,classId,visitor)).isEqualTo(section);

        // Removing a cross-section student leaves no exclusion (sync never re-adds them) and is audited.
        assertThat(call(HttpMethod.DELETE,members(classId)+"/"+visitor+"?"+scopeQuery(),null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(db.queryForObject("SELECT count(*) FROM class_membership_exclusions WHERE class_id=?",Integer.class,classId)).isZero();
        assertThat(rosterIds(classId)).isEmpty();
    }

    @Test void classMembershipChangesAreCampusScopedTermScopedAndRejectInactiveStudents(){
        long classId=((Number)createOffering(teacher).get("classId")).longValue();
        long withdrawn=studentEnrollment("Gone");db.update("UPDATE enrollments SET status='withdrawn' WHERE id=?",withdrawn);
        assertThat(call(HttpMethod.POST,members(classId),Map.of("academicYearId",year,"termId",term,"enrollmentId",withdrawn),registrarToken).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(call(HttpMethod.POST,members(classId),Map.of("academicYearId",year,"termId",term,"enrollmentId",999999999L),registrarToken).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);

        long otherCampusRegistrar=staff("ROLE_REGISTRAR",otherCampus);String foreign=login(otherCampusRegistrar);
        long live=studentEnrollment("Live");
        assertThat(call(HttpMethod.POST,members(classId),Map.of("academicYearId",year,"termId",term,"enrollmentId",live),foreign).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(call(HttpMethod.DELETE,members(classId)+"/"+live+"?"+scopeQuery(),null,foreign).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);

        // A finalized section is closed to roster changes.
        db.update("INSERT INTO grading_periods(term_id,code,sequence,starts_on,ends_on) VALUES (?,'Q1',1,'2026-06-01','2026-08-15')",term);
        long periodId=db.queryForObject("SELECT id FROM grading_periods WHERE term_id=?",Long.class,term);
        db.update("INSERT INTO section_grading_windows(section_id,grading_period_id,term_id,finalized_at,finalized_by,locked_at,locked_by,reason) VALUES (?,?,?,current_timestamp,?,current_timestamp,?,'Finalized for test')",section,periodId,term,registrar,registrar);
        assertThat(call(HttpMethod.POST,members(classId),Map.of("academicYearId",year,"termId",term,"enrollmentId",live),registrarToken).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
    }

    Map roster(long classId){
        var response=call(HttpMethod.GET,members(classId)+"?"+scopeQuery(),null,registrarToken);
        assertThat(response.getStatusCode()).as(response.toString()).isEqualTo(HttpStatus.OK);return response.getBody();
    }
    List<Long> ids(Map roster,String key){return ((List<Map>)roster.get(key)).stream().map(row->((Number)row.get("enrollmentId")).longValue()).toList();}
    Map assignmentRow(String list,String idKey,long id){
        var body=call(HttpMethod.GET,"/api/academic/assignments?"+scopeQuery()+"&campusId="+campus,null,registrarToken).getBody();
        return ((List<Map>)body.get(list)).stream().filter(row->((Number)row.get(idKey)).longValue()==id).findFirst().orElseThrow();
    }

    long confirmedWithoutSection(String name){
        long enrollment=studentEnrollment(name);
        long application=db.queryForObject("SELECT application_id FROM enrollments WHERE id=?",Long.class,enrollment);
        db.update("UPDATE applications SET profile=jsonb_build_object('gradeLevel','11') WHERE id=?",application);
        db.update("INSERT INTO orientation_attendance(application_id,attendance_date,status) VALUES (?,'2026-06-01','present')",application);
        db.update("""
            INSERT INTO application_requirements(application_id,requirement_code,status) SELECT ?,code,'submitted' FROM requirement_types
            ON CONFLICT(application_id,requirement_code) DO UPDATE SET status='submitted'
            """,application);
        db.update("UPDATE enrollments SET section_id=NULL,status='enrolled',attendance_verified_at=current_timestamp,attendance_verified_by=?,confirmed_at=current_timestamp,confirmed_by=? WHERE id=?",registrar,registrar,enrollment);
        return enrollment;
    }
    org.springframework.http.ResponseEntity<Map> place(long enrollment,Long target,int version){
        var body=new HashMap<String,Object>();body.put("sectionId",target);body.put("version",version);
        var placed=call(HttpMethod.PUT,"/api/enrollments/"+enrollment+"/section",body,registrarToken);
        assertThat(placed.getStatusCode()).as(placed.toString()).isEqualTo(HttpStatus.OK);return placed;
    }
    void finalizeSection(long period){
        db.update("INSERT INTO section_grading_windows(section_id,grading_period_id,term_id,finalized_at,finalized_by,locked_at,locked_by,reason) VALUES (?,?,?,current_timestamp,?,current_timestamp,?,'Finalized for test')",section,period,term,registrar,registrar);
    }

    @Test void aStudentWhoReturnsToASectionIsReportedAgain(){
        long classId=((Number)createOffering(teacher).get("classId")).longValue();
        long student=confirmedWithoutSection("Returning");place(student,section,0);
        call(HttpMethod.POST,members(classId)+"/sync?"+scopeQuery(),null,registrarToken);
        // Leaving the section requires coming off its rosters.
        assertThat(call(HttpMethod.DELETE,members(classId)+"/"+student+"?"+scopeQuery(),null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.OK);
        place(student,null,1);
        var back=place(student,section,2);
        assertThat((Map)back.getBody().get("enrollment")).containsEntry("missingClasses",1);
        assertThat(ids(roster(classId),"missing")).containsExactly(student);assertThat(ids(roster(classId),"removed")).isEmpty();
        assertThat(call(HttpMethod.POST,members(classId)+"/sync?"+scopeQuery(),null,registrarToken).getBody()).containsEntry("addedMembers",1);
        assertThat(rosterIds(classId)).containsExactly(student);
    }

    @Test void aStudentWithoutASectionCannotJoinAClassAndCanStillBePlaced(){
        long classId=((Number)createOffering(teacher).get("classId")).longValue();
        long student=confirmedWithoutSection("Unplaced");
        var refused=call(HttpMethod.POST,members(classId),Map.of("academicYearId",year,"termId",term,"enrollmentId",student),registrarToken);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);assertThat(refused.getBody().toString()).contains("Place this student in a section");
        place(student,section,0);
    }

    @Test void aMissingStudentCanBeMarkedAsNotTakingTheClassEvenAfterFinalization(){
        long classId=((Number)createOffering(teacher).get("classId")).longValue();
        long credited=studentEnrollment("Credited"),joining=studentEnrollment("Joining");
        finalizeSection(period());
        String path=members(classId)+"/"+credited+"?"+scopeQuery();
        assertThat(call(HttpMethod.DELETE,path,null,teacherToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        var marked=call(HttpMethod.DELETE,path,null,registrarToken);
        assertThat(marked.getStatusCode()).as(marked.toString()).isEqualTo(HttpStatus.OK);
        assertThat(ids(roster(classId),"missing")).containsExactly(joining);assertThat(ids(roster(classId),"removed")).containsExactly(credited);
        assertThat(assignmentRow("sections","id",section)).containsEntry("missingStudents",1);
        assertThat(call(HttpMethod.POST,members(classId)+"/sync?"+scopeQuery(),null,registrarToken).getBody()).containsEntry("addedMembers",1);
        assertThat(rosterIds(classId)).containsExactly(joining);
        // A student on the roster stays protected once grades are final.
        assertThat(call(HttpMethod.DELETE,members(classId)+"/"+joining+"?"+scopeQuery(),null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(rosterIds(classId)).containsExactly(joining);
    }

    @Test void removalIsRefusedWhenTheDraftCountIsNotTheOneTheUserSaw(){
        long student=studentEnrollment("Draft");
        long classId=((Number)createOffering(teacher).get("classId")).longValue();long period=period();
        db.update("INSERT INTO grades(class_id,enrollment_id,term_id,grading_period_id,value,state) VALUES (?,?,?,?,77,'draft')",classId,student,term,period);
        long second=db.queryForObject("INSERT INTO grading_periods(term_id,code,sequence,starts_on,ends_on) VALUES (?,'Q2',2,'2026-08-16','2026-10-15') RETURNING id",Long.class,term);
        db.update("INSERT INTO grades(class_id,enrollment_id,term_id,grading_period_id,value,state) VALUES (?,?,?,?,78,'draft')",classId,student,term,second);
        String path=members(classId)+"/"+student+"?"+scopeQuery()+"&discardDrafts=true&expectedDrafts=";
        assertThat(call(HttpMethod.DELETE,path+1,null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(db.queryForObject("SELECT count(*) FROM grades WHERE enrollment_id=?",Integer.class,student)).isEqualTo(2);
        assertThat(call(HttpMethod.DELETE,path+2,null,registrarToken).getBody()).containsEntry("discardedDrafts",2);
    }

    @Test void aLatePlacementIsReportedUntilTheStudentIsOnEveryRoster(){
        long early=studentEnrollment("Early");
        long secondSubject=db.queryForObject("INSERT INTO subjects(code,name,units) VALUES (?,?,1) RETURNING id",Long.class,"SUB"+suffix(),"Second Subject");
        long first=((Number)createOffering(teacher).get("classId")).longValue(),second=((Number)createOffering(section,secondSubject,teacher).get("classId")).longValue();
        assertThat(assignmentRow("sections","id",section)).containsEntry("missingStudents",0);

        // Placed through the enrollment API after the classes exist.
        long late=confirmedWithoutSection("Late");
        long application=db.queryForObject("SELECT application_id FROM enrollments WHERE id=?",Long.class,late);
        var placed=place(late,section,0);
        assertThat((Map)placed.getBody().get("enrollment")).containsEntry("missingClasses",2);

        assertThat(assignmentRow("sections","id",section)).containsEntry("missingStudents",1);
        assertThat(assignmentRow("classes","classId",first)).containsEntry("memberCount",1).containsEntry("missingCount",1);
        assertThat(ids(roster(first),"members")).containsExactly(early);assertThat(ids(roster(first),"missing")).containsExactly(late);

        // On one roster only: still reported for the other class.
        assertThat(call(HttpMethod.POST,members(first)+"/sync?"+scopeQuery(),null,registrarToken).getBody()).containsEntry("addedMembers",1);
        assertThat(ids(roster(first),"missing")).isEmpty();assertThat(ids(roster(second),"missing")).containsExactly(late);
        assertThat(assignmentRow("sections","id",section)).containsEntry("missingStudents",1);
        String detail="/api/applications/"+application+"/enrollment";
        assertThat((Map)call(HttpMethod.GET,detail,null,registrarToken).getBody().get("enrollment")).containsEntry("missingClasses",1);

        // Taking the student off on purpose settles it as well, and is listed separately.
        call(HttpMethod.POST,members(second)+"/sync?"+scopeQuery(),null,registrarToken);
        assertThat(call(HttpMethod.DELETE,members(second)+"/"+late+"?"+scopeQuery(),null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ids(roster(second),"removed")).containsExactly(late);assertThat(ids(roster(second),"missing")).isEmpty();
        assertThat(assignmentRow("sections","id",section)).containsEntry("missingStudents",0);
        assertThat((Map)call(HttpMethod.GET,detail,null,registrarToken).getBody().get("enrollment")).containsEntry("missingClasses",0);

        db.update("UPDATE enrollments SET status='withdrawn' WHERE id=?",late);
        assertThat(ids(roster(first),"members")).containsExactly(early);assertThat(ids(roster(second),"removed")).isEmpty();
    }

    @Test void theRegistrarRosterShowsWhichGradesBlockRemovalButNoGradeValues(){
        long draft=studentEnrollment("Draft"),submitted=studentEnrollment("Submitted");
        long classId=((Number)createOffering(teacher).get("classId")).longValue();long period=period();
        db.update("INSERT INTO grades(class_id,enrollment_id,term_id,grading_period_id,value,state) VALUES (?,?,?,?,77,'draft')",classId,draft,term,period);
        db.update("INSERT INTO grades(class_id,enrollment_id,term_id,grading_period_id,value,state) VALUES (?,?,?,?,88,'submitted')",classId,submitted,term,period);
        var body=roster(classId);
        assertThat(body).containsEntry("finalized",false);
        assertThat((List<Map>)body.get("members")).allSatisfy(row->assertThat(row).doesNotContainKeys("value","mark").containsEntry("homeSection",true));
        var rows=new HashMap<Long,Map>();((List<Map>)body.get("members")).forEach(row->rows.put(((Number)row.get("enrollmentId")).longValue(),row));
        assertThat(rows.get(draft)).containsEntry("draftGrades",1).containsEntry("lockedGrades",0);
        assertThat(rows.get(submitted)).containsEntry("draftGrades",0).containsEntry("lockedGrades",1);
        db.update("INSERT INTO section_grading_windows(section_id,grading_period_id,term_id,finalized_at,finalized_by,locked_at,locked_by,reason) VALUES (?,?,?,current_timestamp,?,current_timestamp,?,'Finalized for test')",section,period,term,registrar,registrar);
        assertThat(roster(classId)).containsEntry("finalized",true);
    }

    @Test void candidatesAreActiveStudentsOfTheSameCampusAndTermWhoAreNotOnTheRoster(){
        String key="Zed"+suffix();
        long member=studentEnrollment(key+"Member");
        long classId=((Number)createOffering(teacher).get("classId")).longValue();
        long unplaced=studentEnrollment(key+"Unplaced");db.update("UPDATE enrollments SET section_id=NULL WHERE id=?",unplaced);
        long gone=studentEnrollment(key+"Gone");db.update("UPDATE enrollments SET status='withdrawn' WHERE id=?",gone);
        db.update("UPDATE students SET middle_name='Middle' WHERE id=(SELECT student_id FROM enrollments WHERE id=?)",unplaced);
        String path="/api/academic/class-offerings/"+classId+"/member-candidates?"+scopeQuery()+"&search=";
        var found=call(HttpMethod.GET,path+key.toLowerCase(),null,registrarToken);
        assertThat(found.getStatusCode()).as(found.toString()).isEqualTo(HttpStatus.OK);
        assertThat(ids(found.getBody(),"items")).containsExactly(unplaced).doesNotContain(member,gone);
        assertThat(found.getBody()).containsEntry("more",false);
        assertThat(ids(call(HttpMethod.GET,path+key+"Unplaced Student",null,registrarToken).getBody(),"items")).as("first and last name without the middle name").containsExactly(unplaced);
        assertThat(ids(call(HttpMethod.GET,path+"%25_",null,registrarToken).getBody(),"items")).as("wildcards are plain text").isEmpty();
        assertThat(call(HttpMethod.GET,path+"z",null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);

        for(int i=0;i<21;i++)studentEnrollment(key+"Bulk"+i);
        var many=call(HttpMethod.GET,path+key+"Bulk",null,registrarToken).getBody();
        assertThat((List)many.get("items")).hasSize(20);assertThat(many).containsEntry("more",true);
    }

    @Test void rosterReadsNeedEnrollmentAccessAtTheClassCampusAndTheRightTerm(){
        long classId=((Number)createOffering(teacher).get("classId")).longValue();
        String foreign=login(staff("ROLE_REGISTRAR",otherCampus));
        for(String path:List.of(members(classId)+"?"+scopeQuery(),"/api/academic/class-offerings/"+classId+"/member-candidates?"+scopeQuery()+"&search=student")){
            assertThat(call(HttpMethod.GET,path,null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(call(HttpMethod.GET,path,null,teacherToken).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
            assertThat(call(HttpMethod.GET,path,null,null).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
            assertThat(call(HttpMethod.GET,path,null,foreign).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
            assertThat(call(HttpMethod.GET,path.replace("termId="+term,"termId="+(term+1000000)),null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        }
        long otherTerm=db.queryForObject("INSERT INTO academic_terms(academic_year_id,code,name,starts_on,ends_on) VALUES (?,?,'Second Term','2026-11-01','2027-04-30') RETURNING id",Long.class,year,"U"+suffix());
        assertThat(call(HttpMethod.GET,members(classId)+"?academicYearId="+year+"&termId="+otherTerm,null,registrarToken).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }
}
