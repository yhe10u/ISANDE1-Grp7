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
class StudentMasterTest {
    @DynamicPropertySource static void properties(DynamicPropertyRegistry r){
        r.add("spring.datasource.url",()->PostgresSupport.DATABASE.getJdbcUrl("postgres","postgres"));r.add("spring.datasource.username",()->"postgres");r.add("spring.datasource.password",()->"");r.add("ici.auth.secret",()->PostgresSupport.SECRET);r.add("ici.bootstrap.enabled",()->false);
    }
    @Autowired TestRestTemplate rest;@Autowired JdbcTemplate db;@Autowired PasswordEncoder encoder;
    String token,otherToken;long user,campus,otherCampus,program;
    @BeforeEach void init(){
        campus=db.queryForObject("SELECT id FROM campuses WHERE code='ILIGAN'",Long.class);otherCampus=db.queryForObject("SELECT id FROM campuses WHERE code='BUGO'",Long.class);program=db.queryForObject("SELECT id FROM programs WHERE code='STEM'",Long.class);
        String name="staff-"+UUID.randomUUID();
        user=db.queryForObject("INSERT INTO users(username,email,full_name,password_hash) VALUES (?,?,?,?) RETURNING id",Long.class,name,name+"@example.invalid","Registrar",encoder.encode("Test-password-123!"));
        db.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) VALUES (?,'ROLE_REGISTRAR',?)",user,campus);
        token=(String)rest.postForObject("/api/auth/login",Map.of("username",name,"password","Test-password-123!"),Map.class).get("accessToken");
    }
    Map<String,Object> input(){
        Map<String,Object> p=new HashMap<>();p.put("campusId",campus);p.put("programId",program);p.put("voucherCode","QVR");p.put("track","ACADEMIC");p.put("firstName","Ana");p.put("lastName","Student-"+UUID.randomUUID());p.put("birthDate","2009-01-01");p.put("email","ana@example.invalid");p.put("phone","09171234567");p.put("address",Map.of("city","Iligan","province","Lanao del Norte"));p.put("previousSchoolName","Test Junior High");p.put("householdIncomeBracket","School-defined bracket");p.put("guardians",List.of(Map.of("fullName","Parent Student","relationship","mother","primaryContact",true)));p.put("active",true);return p;
    }
    ResponseEntity<Map> call(HttpMethod method,String path,Object body){HttpHeaders h=new HttpHeaders();h.setBearerAuth(token);h.setContentType(MediaType.APPLICATION_JSON);return rest.exchange(path,method,new HttpEntity<>(body,h),Map.class);}
    Map create(Map p){var r=call(HttpMethod.POST,"/api/students",p);assertThat(r.getStatusCode()).describedAs(r.toString()).isEqualTo(HttpStatus.CREATED);return r.getBody();}
    @Test void createsCompleteProfileAndReadsPersistedGuardians(){
        var p=input();p.put("lrn","123456789012");var student=create(p);String path="/api/students/"+student.get("id");
        var read=call(HttpMethod.GET,path,null);assertThat(read.getStatusCode()).isEqualTo(HttpStatus.OK);assertThat(read.getBody()).containsEntry("previous_school_name","Test Junior High").containsEntry("household_income_bracket","School-defined bracket").containsEntry("voucher_code","QVR");
        assertThat((List)read.getBody().get("guardians")).hasSize(1);assertThat((Map)read.getBody().get("address")).containsEntry("city","Iligan");
        assertThat(((Number)student.get("created_by")).longValue()).isEqualTo(user);
        var second=input();second.put("lrn","123456789012");assertThat(call(HttpMethod.POST,"/api/students",second).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
    }
    @Test void validationAndBadGuardiansDoNotLeavePartialProfiles(){
        for(var bad:List.of(Map.of("lrn","bad"),Map.of("birthDate","2099-01-01"),Map.of("firstName"," "),Map.of("email","bad"),Map.of("track","TVET"))){var p=input();p.putAll(bad);assertThat(call(HttpMethod.POST,"/api/students",p).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);}
        var p=input();p.put("guardians",List.of(Map.of("fullName","One","relationship","mother","primaryContact",true),Map.of("fullName","Two","relationship","father","primaryContact",true)));
        long before=db.queryForObject("SELECT count(*) FROM students",Long.class);assertThat(call(HttpMethod.POST,"/api/students",p).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);assertThat(db.queryForObject("SELECT count(*) FROM students",Long.class)).isEqualTo(before);
    }
    @Test void updatesAreVersionedAndArchivingPreservesIdentity(){
        var p=input();var student=create(p);String path="/api/students/"+student.get("id");p.put("version",0);p.put("phone","09999999999");p.put("guardians",List.of(Map.of("fullName","New Guardian","relationship","father","primaryContact",true)));
        assertThat(call(HttpMethod.PUT,path,p).getStatusCode()).isEqualTo(HttpStatus.OK);assertThat(call(HttpMethod.PUT,path,p).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        var read=call(HttpMethod.GET,path,null).getBody();assertThat(read.get("phone")).isEqualTo("09999999999");assertThat(((Map)((List)read.get("guardians")).getFirst()).get("full_name")).isEqualTo("New Guardian");
        assertThat(call(HttpMethod.POST,path+"/archive",standing(0)).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);assertThat(call(HttpMethod.POST,path+"/archive",standing(1)).getBody()).containsEntry("active",false).containsEntry("version",2);
        assertThat(call(HttpMethod.DELETE,path+"?version=2",null).getStatusCode().is4xxClientError()).as("the reasonless route is gone").isTrue();
        p.put("version",2);p.put("active",true);assertThat(call(HttpMethod.PUT,path,p).getStatusCode()).as("an edit cannot restore a record without a reason").isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='students' AND operation='UPDATE' AND actor_id=?",Integer.class,user)).isEqualTo(2);
    }
    @Test void directoryFiltersPaginationAndCampusIsolation(){
        var p=input();var student=create(p);String name=(String)p.get("lastName");
        var list=call(HttpMethod.GET,"/api/students?search="+name+"&size=1&voucherCode=QVR&campusId="+campus,null);assertThat(((Number)list.getBody().get("total")).intValue()).isEqualTo(1);assertThat((List)list.getBody().get("items")).hasSize(1);
        assertThat(call(HttpMethod.GET,"/api/students?size=101",null).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(call(HttpMethod.GET,"/api/students?campusId="+otherCampus,null).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        var other=input();other.put("campusId",otherCampus);assertThat(call(HttpMethod.POST,"/api/students",other).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        db.update("UPDATE students SET campus_id=? WHERE id=?",otherCampus,student.get("id"));
        assertThat(call(HttpMethod.GET,"/api/students/"+student.get("id"),null).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(call(HttpMethod.GET,"/api/students?search="+name,null).getBody().get("total")).isEqualTo(0);
    }
    HttpStatusCode setupStatus(){HttpHeaders h=new HttpHeaders();h.setBearerAuth(token);return rest.exchange("/api/setup/subjects",HttpMethod.GET,new HttpEntity<>(h),Object.class).getStatusCode();}
    @Test void referenceDataAndRoleRestrictions(){
        var refs=call(HttpMethod.GET,"/api/students/reference-data",null);assertThat((List)refs.getBody().get("campuses")).hasSize(1);assertThat((List)refs.getBody().get("vouchers")).hasSize(4);
        db.update("DELETE FROM user_role_grants WHERE user_id=?",user);db.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) VALUES (?,'ROLE_TEACHER',?)",user,campus);
        assertThat(call(HttpMethod.POST,"/api/students",input()).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }
    @Test void allSeededRolesRespectStudentAndSetupPermissions(){
        for(String role:List.of("ROLE_ADMIN","ROLE_REGISTRAR","ROLE_PRINCIPAL","ROLE_ADVISER","ROLE_TEACHER","ROLE_GUIDANCE","ROLE_CASHIER_REF")){
            db.update("DELETE FROM user_role_grants WHERE user_id=?",user);
            db.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) VALUES (?,?,?)",user,role,campus);
            HttpStatus expected=List.of("ROLE_ADMIN","ROLE_REGISTRAR").contains(role)?HttpStatus.OK:HttpStatus.FORBIDDEN;
            assertThat(call(HttpMethod.GET,"/api/students",null).getStatusCode()).as(role+" students").isEqualTo(expected);
            assertThat(setupStatus()).as(role+" setup").isEqualTo(expected);
        }
    }
    @Test void permissionAndCampusMustComeFromSameGrant(){
        db.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) VALUES (?,'ROLE_TEACHER',?)",user,otherCampus);
        assertThat(call(HttpMethod.GET,"/api/students?campusId="+campus,null).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(call(HttpMethod.GET,"/api/students?campusId="+otherCampus,null).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(call(HttpMethod.POST,"/api/students",input()).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        db.update("DELETE FROM user_role_grants WHERE user_id=? AND role_code='ROLE_REGISTRAR'",user);
        assertThat(call(HttpMethod.GET,"/api/students",null).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }
    @Test void permissionMappingChangesApplyToExistingToken(){
        try {
            db.update("DELETE FROM role_permissions WHERE role_code='ROLE_REGISTRAR' AND permission_code='enrollment.manage'");
            assertThat(call(HttpMethod.GET,"/api/students",null).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
            assertThat(setupStatus()).isEqualTo(HttpStatus.FORBIDDEN);
        } finally {
            db.update("INSERT INTO role_permissions(role_code,permission_code) VALUES ('ROLE_REGISTRAR','enrollment.manage') ON CONFLICT DO NOTHING");
        }
        assertThat(call(HttpMethod.GET,"/api/students",null).getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    // ---- Corrections ----
    Map<String,Object> details(Map student){
        Map<String,Object> p=new HashMap<>();
        for(var pair:Map.of("version","version","firstName","first_name","middleName","middle_name","lastName","last_name","suffix","suffix","birthDate","birth_date","sex","sex","lrn","lrn","phone","phone","email","email").entrySet())p.put(pair.getKey(),student.get(pair.getValue()));
        p.put("previousSchoolName",student.get("previous_school_name"));p.put("previousSchoolId",student.get("previous_school_id"));p.put("previousSchoolAddress",student.get("previous_school_address"));p.put("address",student.get("address"));
        var guardians=new ArrayList<Map<String,Object>>();for(Map g:(List<Map>)student.get("guardians")){var one=new HashMap<String,Object>();one.put("fullName",g.get("full_name"));one.put("relationship",g.get("relationship"));one.put("phone",g.get("phone"));one.put("address",g.get("address"));one.put("primaryContact",g.get("is_primary"));guardians.add(one);}
        p.put("guardians",guardians);return p;
    }
    ResponseEntity<Map> correct(Map student,Map<String,Object> changes){var p=details(student);p.putAll(changes);return call(HttpMethod.PUT,"/api/students/"+student.get("id")+"/details",p);}
    Map corrected(Map student,Map<String,Object> changes){var r=correct(student,changes);assertThat(r.getStatusCode()).describedAs(r.toString()).isEqualTo(HttpStatus.OK);return (Map)r.getBody().get("student");}
    int audits(String table,Object student){return db.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name=? AND coalesce(new_data,old_data)->>?=?",Integer.class,table,"students".equals(table)?"id":"student_id",student.toString());}
    List<Map> history(Object student){var r=call(HttpMethod.GET,"/api/students/"+student+"/changes",null);assertThat(r.getStatusCode()).describedAs(r.toString()).isEqualTo(HttpStatus.OK);return (List<Map>)r.getBody().get("items");}
    String lrn(){return String.format("%012d",System.nanoTime()%1000000000000L);}
    long linkedApplication(Object student,String status,String phone){
        long year=db.queryForObject("INSERT INTO academic_years(label,starts_on,ends_on) VALUES (?,'2026-06-01','2027-04-30') RETURNING id",Long.class,UUID.randomUUID().toString().substring(0,20));
        long term=db.queryForObject("INSERT INTO academic_terms(academic_year_id,code,name,starts_on,ends_on) VALUES (?,'S1','First semester','2026-06-01','2026-10-31') RETURNING id",Long.class,year);
        return db.queryForObject("INSERT INTO applications(application_number,campus_id,term_id,program_id,student_id,category,first_name,last_name,birth_date,lrn,email,contact_phone,status) SELECT ?,?,?,?,id,'new',first_name,last_name,birth_date,lrn,email,?,? FROM students WHERE id=? RETURNING id",Long.class,"APP-"+UUID.randomUUID(),campus,term,program,phone,status,student);
    }

    @Test void identityCorrectionsNeedAReasonAndContactDetailsDoNot(){
        var student=create(input());Object id=student.get("id");
        for(var change:List.<Map<String,Object>>of(Map.of("firstName","Anna"),Map.of("middleName","Reyes"),Map.of("lastName","Other"),Map.of("suffix","III"),Map.of("birthDate","2009-01-02"),Map.of("sex","Female"),Map.of("lrn",lrn()))){
            var refused=correct(student,change);assertThat(refused.getStatusCode()).as(change.toString()).isEqualTo(HttpStatus.BAD_REQUEST);
            assertThat(refused.getBody().get("detail")).isEqualTo("Give a reason for changing the name, birth date, sex or LRN.");
        }
        assertThat(audits("students",id)).as("nothing was written").isEqualTo(1);
        var moved=corrected(student,Map.of("phone","09180000000","address",Map.of("street","Purok 1","barangay","Tibanga","city","Iligan","province","Lanao del Norte")));
        assertThat(moved).containsEntry("phone","09180000000").containsEntry("version",1).containsEntry("first_name","Ana");assertThat((Map)moved.get("address")).containsEntry("barangay","Tibanga");
        assertThat(audits("guardians",id)).as("unchanged guardians are not rewritten").isEqualTo(1);
    }
    @Test void aCorrectionKeepsOldValueNewValueStaffAndReason(){
        var student=create(input());Object id=student.get("id");
        var named=corrected(student,Map.of("firstName"," Anna ","suffix","Jr.","reason","Checked the PSA birth certificate"));
        assertThat(named).containsEntry("first_name","Anna").containsEntry("suffix","Jr.");
        var phoned=corrected(named,Map.of("phone","09180000000"));
        corrected(phoned,Map.of("guardians",List.of(Map.of("fullName","New Guardian","relationship","aunt","primaryContact",true))));
        var items=history(id);assertThat(items).hasSize(3);
        assertThat(items.get(0)).as("only the guardians changed").containsEntry("guardiansChanged",true).containsEntry("fields",List.of()).containsEntry("reason",null);
        assertThat(items.get(1)).as("an old reason never sticks to a later change").containsEntry("reason",null).containsEntry("guardiansChanged",false);
        assertThat((List<Map>)items.get(1).get("fields")).containsExactly(Map.of("field","phone","from","09171234567","to","09180000000"));
        assertThat(items.get(2)).containsEntry("reason","Checked the PSA birth certificate").containsEntry("actor","Registrar").containsEntry("guardiansChanged",false);
        assertThat((List<Map>)items.get(2).get("fields")).extracting(field->field.get("field")).containsExactly("first_name","suffix");
        assertThat(((List<Map>)items.get(2).get("fields")).getFirst()).containsEntry("from","Ana").containsEntry("to","Anna");
        // Archiving shows its reason, and an archived student can still be corrected.
        assertThat(call(HttpMethod.POST,"/api/students/"+id+"/archive",standing(3)).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(history(id).getFirst()).containsEntry("reason","Graduated");
        assertThat((List<Map>)history(id).getFirst().get("fields")).containsExactly(Map.of("field","active","from",true,"to",false));
        assertThat(corrected(call(HttpMethod.GET,"/api/students/"+id,null).getBody(),Map.of("phone","09190000000"))).containsEntry("active",false);
    }
    Map<String,Object> standing(int version){return Map.of("version",version,"reason"," Graduated ");}
    @Test void archivingAndRestoringNeedAReasonAndTheRightState(){
        var student=create(input());String path="/api/students/"+student.get("id");
        assertThat(call(HttpMethod.POST,path+"/archive",Map.of("version",0,"reason"," ")).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(call(HttpMethod.POST,path+"/restore",standing(0)).getStatusCode()).as("already active").isEqualTo(HttpStatus.CONFLICT);
        assertThat(call(HttpMethod.POST,path+"/archive",standing(0)).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(call(HttpMethod.POST,path+"/archive",standing(1)).getStatusCode()).as("already archived").isEqualTo(HttpStatus.CONFLICT);
        assertThat(call(HttpMethod.POST,path+"/restore",Map.of("version",1,"reason","Archived by mistake")).getBody()).containsEntry("active",true).containsEntry("version",2);
        assertThat(history(student.get("id"))).extracting(item->item.get("reason")).containsExactly("Archived by mistake","Graduated");
        db.update("UPDATE students SET campus_id=? WHERE id=?",otherCampus,student.get("id"));
        assertThat(call(HttpMethod.POST,path+"/archive",standing(2)).getStatusCode()).as("another campus").isEqualTo(HttpStatus.NOT_FOUND);
    }
    @Test void aStudentStillInUseCannotBeArchived(){
        var student=create(input());Object id=student.get("id");String path="/api/students/"+id+"/archive";
        long application=linkedApplication(id,"under_review","09171234567");long term=db.queryForObject("SELECT term_id FROM applications WHERE id=?",Long.class,application);
        db.update("UPDATE academic_years SET ends_on=current_date+60 WHERE id=(SELECT academic_year_id FROM academic_terms WHERE id=?)",term);
        db.update("UPDATE academic_terms SET ends_on=current_date+30 WHERE id=?",term);
        long section=db.queryForObject("INSERT INTO sections(campus_id,term_id,program_id,name,grade_level,capacity) SELECT campus_id,term_id,program_id,?,'Grade 11',30 FROM applications WHERE id=? RETURNING id",Long.class,"Sec "+UUID.randomUUID(),application);
        long enrollment=db.queryForObject("INSERT INTO enrollments(student_id,application_id,campus_id,term_id,program_id,section_id,status) SELECT student_id,id,campus_id,term_id,program_id,?,'provisional' FROM applications WHERE id=? RETURNING id",Long.class,section,application);
        assertThat(call(HttpMethod.POST,path,standing(0)).getBody().get("detail").toString()).contains("holds a place in","Returning Students");
        assertThat(call(HttpMethod.GET,"/api/students/"+id,null).getBody()).containsEntry("active",true).containsEntry("version",0);
        db.update("UPDATE academic_terms SET ends_on=current_date-2 WHERE id=?",term);
        assertThat(call(HttpMethod.POST,path,standing(0)).getStatusCode()).as("the term has ended").isEqualTo(HttpStatus.OK);
        assertThat(db.queryForObject("SELECT status FROM enrollments WHERE id=?",String.class,enrollment)).isEqualTo("provisional");
    }
    @Test void anOpenApplicationWithoutAPlaceDoesNotStopArchiving(){
        var student=create(input());Object id=student.get("id");long application=linkedApplication(id,"pre_enlisted","09171234567");
        long term=db.queryForObject("SELECT term_id FROM applications WHERE id=?",Long.class,application); // still running today
        db.update("UPDATE academic_years SET ends_on=current_date+60 WHERE id=(SELECT academic_year_id FROM academic_terms WHERE id=?)",term);
        db.update("UPDATE academic_terms SET ends_on=current_date+30 WHERE id=?",term);
        assertThat(call(HttpMethod.POST,"/api/students/"+id+"/archive",standing(0)).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(call(HttpMethod.GET,"/api/applications/"+application+"/enrollment",null).toString()).contains("Restore the record under Academic History");
    }
    @Test void anArchivedStudentCannotBePlacedInASection(){
        var student=create(input());Object id=student.get("id");long application=linkedApplication(id,"enrolled","09171234567"); // its term ended in October 2026
        db.update("UPDATE academic_terms SET ends_on=current_date-1 WHERE id=(SELECT term_id FROM applications WHERE id=?) AND ends_on>=current_date",application);
        db.update("UPDATE applications SET profile=profile||'{\"gradeLevel\":\"11\"}' WHERE id=?",application);
        long section=db.queryForObject("INSERT INTO sections(campus_id,term_id,program_id,name,grade_level,capacity) SELECT campus_id,term_id,program_id,?,'11',30 FROM applications WHERE id=? RETURNING id",Long.class,"Sec "+UUID.randomUUID(),application);
        db.update("INSERT INTO application_requirements(application_id,requirement_code,status) SELECT ?,code,'submitted' FROM requirement_types WHERE mandatory ON CONFLICT DO NOTHING",application);
        db.update("INSERT INTO orientation_attendance(application_id,attendance_date,status,recorded_by) VALUES(?,current_date,'present',?)",application,user);
        long enrollment=db.queryForObject("INSERT INTO enrollments(student_id,application_id,campus_id,term_id,program_id,status,confirmed_at,confirmed_by,attendance_verified_at,attendance_verified_by) SELECT student_id,id,campus_id,term_id,program_id,'enrolled',now(),?,now(),? FROM applications WHERE id=? RETURNING id",Long.class,user,user,application);
        assertThat(call(HttpMethod.POST,"/api/students/"+id+"/archive",standing(0)).getStatusCode()).isEqualTo(HttpStatus.OK);
        var body=Map.of("sectionId",section,"version",0);
        var refused=call(HttpMethod.PUT,"/api/enrollments/"+enrollment+"/section",body);
        assertThat(refused.getStatusCode()).as(refused.toString()).isEqualTo(HttpStatus.CONFLICT);assertThat(refused.getBody().get("detail").toString()).contains("archived");
        assertThat(call(HttpMethod.POST,"/api/students/"+id+"/restore",standing(1)).getStatusCode()).isEqualTo(HttpStatus.OK);
        var placed=call(HttpMethod.PUT,"/api/enrollments/"+enrollment+"/section",body);assertThat(placed.getStatusCode()).as(placed.toString()).isEqualTo(HttpStatus.OK);
    }
    @Test void savingWithoutAnyChangeWritesNothing(){
        var student=create(input());Object id=student.get("id");int students=audits("students",id),guardians=audits("guardians",id);
        assertThat(corrected(student,Map.of("middleName"," ","reason","No change"))).containsEntry("version",0);
        assertThat(audits("students",id)).isEqualTo(students);assertThat(audits("guardians",id)).isEqualTo(guardians);assertThat(history(id)).isEmpty();
    }
    @Test void aStaleCorrectionChangesNothing(){
        var student=create(input());Object id=student.get("id");long application=linkedApplication(id,"enrolled","09171234567");
        corrected(student,Map.of("phone","09180000000"));int audits=audits("students",id);
        var stale=correct(student,Map.of("lastName","Changed","guardians",List.of(),"reason","Checked"));
        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);assertThat(stale.getBody().get("detail").toString()).contains("changed in another session");
        assertThat(audits("students",id)).isEqualTo(audits);assertThat(audits("guardians",id)).isEqualTo(1);
        assertThat(db.queryForObject("SELECT last_name FROM applications WHERE id=?",String.class,application)).isEqualTo(student.get("last_name"));
    }
    @Test void correctionsStayInTheHomeCampusAndWithEnrollmentStaff(){
        var student=create(input());Object id=student.get("id");
        db.update("UPDATE students SET campus_id=? WHERE id=?",otherCampus,id);
        assertThat(correct(student,Map.of("phone","09180000000")).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(call(HttpMethod.GET,"/api/students/"+id+"/changes",null).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        db.update("UPDATE students SET campus_id=? WHERE id=?",campus,id);
        for(String role:List.of("ROLE_TEACHER","ROLE_ADVISER","ROLE_PRINCIPAL","ROLE_GUIDANCE","ROLE_CASHIER_REF")){
            db.update("UPDATE user_role_grants SET role_code=? WHERE user_id=?",role,user);
            assertThat(correct(student,Map.of("phone","09180000000")).getStatusCode()).as(role).isEqualTo(HttpStatus.FORBIDDEN);
            assertThat(call(HttpMethod.GET,"/api/students/"+id+"/changes",null).getStatusCode()).as(role).isEqualTo(HttpStatus.FORBIDDEN);
        }
        assertThat(db.queryForObject("SELECT phone FROM students WHERE id=?",String.class,id)).isEqualTo("09171234567");
    }
    @Test void anLrnInUseIsRefusedAndNamedOnlyInsideTheCampus(){
        var owned=input();owned.put("lrn",lrn());var owner=create(owned);var student=create(input());
        var here=correct(student,Map.of("lrn",owned.get("lrn"),"reason","Checked"));
        assertThat(here.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);assertThat(here.getBody().get("detail").toString()).contains("already has this LRN",(String)owner.get("student_number"));
        db.update("UPDATE students SET campus_id=? WHERE id=?",otherCampus,owner.get("id"));
        var elsewhere=correct(student,Map.of("lrn",owned.get("lrn"),"reason","Checked"));
        assertThat(elsewhere.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);assertThat(elsewhere.getBody().get("detail").toString()).contains("already has this LRN").doesNotContain((String)owner.get("student_number"),(String)owner.get("last_name"));
    }
    @Test void aLookAlikeIsReportedButNeverBlocksTheSave(){
        var twin=input();twin.put("firstName","Marisol");var first=create(twin);twin.put("firstName","Benjamin");var second=create(twin);
        var saved=correct(second,Map.of("firstName","Marisole","reason","Checked"));assertThat(saved.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat((List<Map>)saved.getBody().get("similarStudents")).hasSize(1).first().satisfies(match->assertThat(match).containsEntry("id",first.get("id")).containsEntry("studentNumber",first.get("student_number")));
        assertThat(saved.getBody()).containsEntry("similarElsewhere",0);
        db.update("UPDATE students SET campus_id=? WHERE id=?",otherCampus,first.get("id"));
        var again=correct((Map)saved.getBody().get("student"),Map.of("firstName","Marisol","reason","Checked"));
        assertThat((List)again.getBody().get("similarStudents")).isEmpty();assertThat(again.getBody()).containsEntry("similarElsewhere",1);
    }
    @Test void suffixAddressAndSexAreChecked(){
        var student=create(input());
        for(var bad:List.<Map<String,Object>>of(Map.of("suffix","N/A"),Map.of("lastName","Dela Cruz Jr.","suffix","Jr."),Map.of("sex","Unknown"),Map.of("address",Map.of("street","Purok 1","city","Iligan")),Map.of("birthDate","2099-01-01"),Map.of("lrn","123"),Map.of("email","bad"),Map.of("lastName"," "))){
            var p=new HashMap<String,Object>(bad);p.put("reason","Checked");assertThat(correct(student,p).getStatusCode()).as(bad.toString()).isEqualTo(HttpStatus.BAD_REQUEST);
        }
        // The stored address has only a city and province. It must not stop an unrelated correction.
        assertThat(corrected(student,Map.of("lastName","Dela Cruz","suffix","Jr.","reason","Checked"))).containsEntry("suffix","Jr.");
    }
    @Test void anOldRecordWithoutProgramOrVoucherCanBeCorrected(){
        var student=create(input());db.update("UPDATE students SET program_id=NULL,voucher_code=NULL,track=NULL WHERE id=?",student.get("id"));
        assertThat(corrected(student,Map.of("firstName","Anna","reason","Checked"))).containsEntry("first_name","Anna").containsEntry("program_id",null).containsEntry("voucher_code",null);
    }
    @Test void theFullReplacementCannotChangeIdentityWithoutAReason(){
        var p=input();var student=create(p);p.put("version",0);
        for(var change:List.<Map<String,Object>>of(Map.of("firstName","Anna"),Map.of("birthDate","2009-01-02"),Map.of("lrn",lrn()))){
            var bad=new HashMap<>(p);bad.putAll(change);var r=call(HttpMethod.PUT,"/api/students/"+student.get("id"),bad);
            assertThat(r.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);assertThat(r.getBody().get("detail").toString()).contains("details correction");
        }
        p.put("phone","09180000000");assertThat(call(HttpMethod.PUT,"/api/students/"+student.get("id"),p).getStatusCode()).isEqualTo(HttpStatus.OK);
    }
    @Test void aCorrectionReachesTheStudentsApplicationsButKeepsANewerContact(){
        var p=input();p.put("lrn",lrn());var student=create(p);Object id=student.get("id");String fixed=lrn();
        long current=linkedApplication(id,"enrolled","09171234567"),newer=linkedApplication(id,"pre_enlisted","09998887777"),rejected=linkedApplication(id,"rejected","09171234567");
        corrected(student,Map.of("lastName","Corrected-"+id,"lrn",fixed,"phone","09180000000","email","new@example.invalid","reason","Checked"));
        String read="SELECT last_name,lrn,contact_phone,email,version FROM applications WHERE id=?";
        assertThat(db.queryForMap(read,current)).containsEntry("last_name","Corrected-"+id).containsEntry("lrn",fixed).containsEntry("contact_phone","09180000000").containsEntry("email","new@example.invalid").containsEntry("version",1);
        assertThat(db.queryForMap(read,newer)).containsEntry("last_name","Corrected-"+id).containsEntry("contact_phone","09998887777").containsEntry("email","new@example.invalid");
        assertThat(db.queryForMap(read,rejected)).containsEntry("last_name",student.get("last_name")).containsEntry("contact_phone","09171234567").containsEntry("version",0);
        var found=call(HttpMethod.GET,"/api/enrollment/applications?search="+fixed,null).getBody();assertThat(found).containsEntry("total",2);
    }
    @Test void anApplicationThatDiffersIsShownAndCorrectedOnlyWhenAsked(){
        var student=create(input());Object id=student.get("id");
        long wrong=linkedApplication(id,"enrolled","09998887777"),rejected=linkedApplication(id,"rejected","09171234567");String given=lrn();
        db.update("UPDATE applications SET first_name='Anaa',lrn=? WHERE id IN (?,?)",given,wrong,rejected);
        String read="SELECT first_name,lrn,contact_phone,version FROM applications WHERE id=?";
        java.util.function.Supplier<List<Map>> differing=()->(List<Map>)call(HttpMethod.GET,"/api/students/"+id+"/changes",null).getBody().get("applicationsWithOtherDetails");
        assertThat(differing.get()).hasSize(1).first().satisfies(one->{assertThat(one.get("applicationNumber").toString()).startsWith("APP-");assertThat((List<Map>)one.get("fields")).containsExactly(Map.of("field","first_name","value","Anaa"),Map.of("field","lrn","value",given),Map.of("field","phone","value","09998887777"));});

        // The application may hold the right LRN, so an unrelated correction leaves it alone.
        var phoned=corrected(student,Map.of("phone","09180000000"));
        assertThat(db.queryForMap(read,wrong)).containsEntry("first_name","Anaa").containsEntry("lrn",given).containsEntry("version",0);
        int audits=audits("students",id);
        assertThat(correct(phoned,Map.of("correctApplications",true)).getBody().get("detail")).isEqualTo("Give a reason for changing the name, birth date, sex or LRN.");
        assertThat(audits("students",id)).isEqualTo(audits);

        var matched=corrected(phoned,Map.of("correctApplications",true,"reason","Checked the PSA birth certificate"));
        assertThat(matched).containsEntry("first_name","Ana").containsEntry("lrn",null).containsEntry("version",2);
        assertThat(db.queryForMap(read,wrong)).containsEntry("first_name","Ana").containsEntry("lrn",null).containsEntry("contact_phone","09180000000").containsEntry("version",1);
        assertThat(db.queryForMap(read,rejected)).containsEntry("first_name","Anaa").containsEntry("version",0);
        assertThat(differing.get()).isEmpty();
        assertThat(history(id).getFirst()).containsEntry("applicationsCorrected",true).containsEntry("reason","Checked the PSA birth certificate").containsEntry("fields",List.of());
        assertThat(history(id).get(1)).containsEntry("applicationsCorrected",false);
        assertThat(corrected(matched,Map.of("correctApplications",true))).as("nothing left to correct").containsEntry("version",2);
    }
    @Test void aDifferentPhoneOrEmailOnTheNewestApplicationIsShownAndMatchedOnlyWhenAsked(){
        // The record had another contact than the linked application, so a later correction does not reach the application by itself.
        var student=create(input());Object id=student.get("id");long older=linkedApplication(id,"enrolled","09991112222"),newest=linkedApplication(id,"enrolled","09998887777");
        db.update("UPDATE applications SET submitted_at=submitted_at-interval '1 year' WHERE id=?",older);
        db.update("UPDATE applications SET email='Family@Example.invalid' WHERE id=?",newest);
        var corrected=corrected(student,Map.of("phone","09180000000","email","family@example.invalid"));
        String read="SELECT contact_phone,email,version FROM applications WHERE id=?";
        assertThat(db.queryForMap(read,newest)).containsEntry("contact_phone","09998887777").containsEntry("version",0);
        var differing=(List<Map>)call(HttpMethod.GET,"/api/students/"+id+"/changes",null).getBody().get("applicationsWithOtherDetails");
        assertThat(differing).as("the older application keeps the phone of its time").hasSize(1);
        assertThat(((Number)differing.getFirst().get("id")).longValue()).isEqualTo(newest);
        assertThat((List<Map>)differing.getFirst().get("fields")).containsExactly(Map.of("field","phone","value","09998887777"));

        corrected(corrected,Map.of("correctApplications",true,"reason","The family gave a new number"));
        assertThat(db.queryForMap(read,newest)).containsEntry("contact_phone","09180000000").containsEntry("version",1);
        assertThat(db.queryForMap(read,older)).containsEntry("contact_phone","09991112222");
        assertThat(history(id).getFirst()).containsEntry("applicationsCorrected",true).containsEntry("reason","The family gave a new number");
        assertThat((List<Map>)call(HttpMethod.GET,"/api/students/"+id+"/changes",null).getBody().get("applicationsWithOtherDetails")).isEmpty();
    }
    @Test void theSamePhoneWrittenAnotherWayIsNotADifference(){
        var student=create(input());Object id=student.get("id");linkedApplication(id,"enrolled","+63 917 123 4567");
        assertThat((List<Map>)call(HttpMethod.GET,"/api/students/"+id+"/changes",null).getBody().get("applicationsWithOtherDetails")).isEmpty();
        corrected(student,Map.of("phone",""));
        assertThat((List<Map>)call(HttpMethod.GET,"/api/students/"+id+"/changes",null).getBody().get("applicationsWithOtherDetails")).as("a blank record is not a correction").isEmpty();
    }
    @Test void aCorrectionWaitsForAnApplicationThatIsBeingProcessed()throws Exception{
        // Confirmation locks the application and then the student. A correction must queue at the application and not hold the student.
        var student=create(input());long application=linkedApplication(student.get("id"),"pre_enlisted","09171234567");
        var pool=java.util.concurrent.Executors.newSingleThreadExecutor();
        try(var connection=Objects.requireNonNull(db.getDataSource()).getConnection()){
            connection.setAutoCommit(false);
            try(var lock=connection.prepareStatement("SELECT id FROM applications WHERE id=? FOR UPDATE")){lock.setLong(1,application);lock.executeQuery();}
            var saving=pool.submit(()->correct(student,Map.of("firstName","Anna","reason","Checked")).getStatusCode());
            for(int i=0;i<100&&db.queryForObject("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%FROM applications WHERE student_id%'",Integer.class)==0;i++)Thread.sleep(50);
            try(var next=connection.prepareStatement("SELECT id FROM students WHERE id=? FOR UPDATE NOWAIT")){next.setLong(1,((Number)student.get("id")).longValue());assertThat(next.executeQuery().next()).isTrue();}
            connection.commit();
            assertThat(saving.get(15,java.util.concurrent.TimeUnit.SECONDS)).isEqualTo(HttpStatus.OK);
        }finally{pool.shutdownNow();}
    }
    @Test void aCorrectionWaitsForIntakeAndDuplicateReview()throws Exception{
        // Those hold advisory lock 142014 while they read names and LRNs, so a correction must not slip in between.
        var student=create(input());var pool=java.util.concurrent.Executors.newSingleThreadExecutor();
        try(var connection=Objects.requireNonNull(db.getDataSource()).getConnection()){
            connection.setAutoCommit(false);
            try(var lock=connection.prepareStatement("SELECT pg_advisory_xact_lock(142014)")){lock.executeQuery();}
            var saving=pool.submit(()->correct(student,Map.of("firstName","Anna","reason","Checked")));
            assertThatThrownBy(()->saving.get(2,java.util.concurrent.TimeUnit.SECONDS)).isInstanceOf(java.util.concurrent.TimeoutException.class);
            connection.rollback();
            assertThat(saving.get(20,java.util.concurrent.TimeUnit.SECONDS).getStatusCode()).isEqualTo(HttpStatus.OK);
        }finally{pool.shutdownNow();}
    }
    @Test void aLockFailureIsAPlainConflict(){
        var answer=new ph.edu.ici.students.StudentErrors().busy(new org.springframework.dao.CannotAcquireLockException("deadlock detected"));
        assertThat(answer.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);assertThat(answer.getBody().getDetail()).isEqualTo("Someone else is changing this record. Nothing was saved. Try again.");
    }
}
