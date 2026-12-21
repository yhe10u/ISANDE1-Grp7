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

/** ICI2-123: staff sign-in is throttled per username and locked after repeated failures. */
@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT)
class LoginLockoutTest {
    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry){
        registry.add("spring.datasource.url",()->PostgresSupport.DATABASE.getJdbcUrl("postgres","postgres"));
        registry.add("spring.datasource.username",()->"postgres");registry.add("spring.datasource.password",()->"");
        registry.add("ici.auth.secret",()->PostgresSupport.SECRET);registry.add("ici.bootstrap.enabled",()->false);
        // The per-IP cap is covered by LoginThrottleIpTest; keep it out of the way here because every request comes from 127.0.0.1.
        registry.add("ici.auth.lockout.ip-max-failures",()->10000);
        // Several cached Spring contexts share one embedded Postgres; a small pool keeps the whole suite under its connection limit.
        registry.add("spring.datasource.hikari.maximum-pool-size",()->3);
    }
    @Autowired TestRestTemplate rest;
    @Autowired JdbcTemplate jdbc;
    @Autowired PasswordEncoder passwords;
    String username,password="Valid-Test-Password-123!";
    long userId;

    @BeforeEach void staff(){
        username="lock-"+UUID.randomUUID();
        userId=jdbc.queryForObject("INSERT INTO users(username,email,full_name,password_hash) VALUES (?,?,?,?) RETURNING id",Long.class,
            username,username+"@example.invalid","Lockout Registrar",passwords.encode(password));
        jdbc.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) SELECT ?,'ROLE_REGISTRAR',id FROM campuses WHERE code='ILIGAN'",userId);
    }
    ResponseEntity<Map> login(String name,String pass){return rest.postForEntity("/api/auth/login",Map.of("username",name,"password",pass),Map.class);}
    HttpHeaders bearer(String token){var headers=new HttpHeaders();headers.setBearerAuth(token);return headers;}
    String adminToken(){
        String name="lock-admin-"+UUID.randomUUID();
        long id=jdbc.queryForObject("INSERT INTO users(username,email,full_name,password_hash) VALUES (?,?,?,?) RETURNING id",Long.class,name,name+"@example.invalid","Lockout Admin",passwords.encode(password));
        jdbc.update("INSERT INTO user_role_grants(user_id,role_code,campus_id) SELECT ?,'ROLE_ADMIN',id FROM campuses WHERE code='ILIGAN'",id);
        return (String)login(name,password).getBody().get("accessToken");
    }
    void fail(String name,int times){for(int i=0;i<times;i++)assertThat(login(name,"wrong-password-"+i).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);}

    @Test void repeatedFailuresLockTheAccountAndEvenTheCorrectPasswordIsRefused(){
        fail(username,5);   // the fifth failure still gets the generic 401 and sets the lock
        var locked=login(username,password);
        assertThat(locked.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(Long.parseLong(locked.getHeaders().getFirst(HttpHeaders.RETRY_AFTER))).isBetween(1L,15*60L);
        assertThat(locked.getBody().get("detail").toString()).contains("Too many failed sign-in attempts");
        assertThat(locked.getBody()).doesNotContainKey("accessToken");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='login_lockouts' AND record_id=? AND operation='LOCK'",Integer.class,username.toLowerCase())).isEqualTo(1);
    }
    @Test void anUnknownUsernameIsLockedTheSameWaySoNothingLeaksAboutRealAccounts(){
        String ghost="ghost-"+UUID.randomUUID();
        fail(ghost,5);
        var response=login(ghost,"anything");
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(response.getBody().get("detail")).isEqualTo(((Map)(fail5AndLockReal())).get("detail"));
    }
    Map fail5AndLockReal(){fail(username,5);return login(username,password).getBody();}
    @Test void usernameMatchingIgnoresCaseAndSurroundingSpaces(){
        for(int i=0;i<5;i++)login(i%2==0?username.toUpperCase():" "+username+" ","bad-"+i);
        assertThat(login(username,password).getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
    }
    @Test void aSuccessfulSignInResetsTheFailureCounter(){
        fail(username,4);
        assertThat(login(username,password).getStatusCode()).isEqualTo(HttpStatus.OK);
        fail(username,4);   // would have been the 8th failure; the counter restarted at the success
        assertThat(login(username,password).getStatusCode()).isEqualTo(HttpStatus.OK);
    }
    @Test void aLockExpiresOnItsOwnAndTheCounterStartsOver(){
        fail(username,5);
        assertThat(login(username,password).getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        jdbc.update("UPDATE login_lockouts SET locked_until=clock_timestamp()-interval '1 second' WHERE username_key=?",username.toLowerCase());
        assertThat(login(username,password).getStatusCode()).isEqualTo(HttpStatus.OK);
        fail(username,4);   // a fresh window: four more failures do not lock again
        assertThat(login(username,password).getStatusCode()).isEqualTo(HttpStatus.OK);
    }
    @Test void failuresOutsideTheWindowDoNotAccumulate(){
        fail(username,4);
        jdbc.update("UPDATE login_lockouts SET window_started_at=clock_timestamp()-interval '16 minutes' WHERE username_key=?",username.toLowerCase());
        fail(username,4);
        assertThat(login(username,password).getStatusCode()).isEqualTo(HttpStatus.OK);
    }
    @Test void anAdministratorCanSeeAndClearALockedAccountAndItIsAudited(){
        fail(username,5);
        String admin=adminToken();
        var listed=rest.exchange("/api/admin/accounts/locked",HttpMethod.GET,new HttpEntity<>(bearer(admin)),List.class);
        assertThat(listed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(listed.getBody()).anySatisfy(row->assertThat(((Map)row).get("username")).isEqualTo(username));
        var cleared=rest.exchange("/api/admin/accounts/"+userId+"/unlock",HttpMethod.POST,new HttpEntity<>(bearer(admin)),Map.class);
        assertThat(cleared.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(cleared.getBody()).containsEntry("unlocked",true);
        assertThat(login(username,password).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM audit_logs WHERE table_name='login_lockouts' AND record_id=? AND operation='UNLOCK' AND actor_id IS NOT NULL",Integer.class,username.toLowerCase())).isEqualTo(1);
    }
    @Test void onlyAccountManagersCanListOrClearLocks(){
        fail(username,5);
        String registrar=(String)login(username,password).getBody().get("accessToken");   // locked: no token
        assertThat(registrar).isNull();
        jdbc.update("DELETE FROM login_lockouts WHERE username_key=?",username.toLowerCase());
        registrar=(String)login(username,password).getBody().get("accessToken");
        assertThat(rest.exchange("/api/admin/accounts/locked",HttpMethod.GET,new HttpEntity<>(bearer(registrar)),Map.class).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(rest.exchange("/api/admin/accounts/"+userId+"/unlock",HttpMethod.POST,new HttpEntity<>(bearer(registrar)),Map.class).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }
    @Test void anAdministratorPasswordResetAlsoClearsTheLock(){
        fail(username,5);
        String admin=adminToken();
        var reset=rest.exchange("/api/admin/accounts/"+userId,HttpMethod.GET,new HttpEntity<>(bearer(admin)),Map.class);
        String version=reset.getBody().get("version").toString();
        var done=rest.exchange("/api/admin/accounts/"+userId+"/reset-password",HttpMethod.POST,
            new HttpEntity<>(Map.of("password","Another-Valid-Password-456!","reason","Forgot password","version",version),bearer(admin)),Map.class);
        assertThat(done.getStatusCode()).as(done.toString()).isEqualTo(HttpStatus.OK);
        assertThat(login(username,"Another-Valid-Password-456!").getStatusCode()).isEqualTo(HttpStatus.OK);
    }
}
