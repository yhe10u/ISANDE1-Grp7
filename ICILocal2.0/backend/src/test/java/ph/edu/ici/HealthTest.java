package ph.edu.ici;

import java.io.IOException;
import java.net.*;
import java.sql.Connection;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.CountDownLatch;
import javax.sql.DataSource;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.*;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import static org.assertj.core.api.Assertions.*;

/** The health address answers quickly and truthfully, also when the database does not. */
@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT)
class HealthTest {
    static final Relay RELAY=new Relay(PostgresSupport.DATABASE.getPort());
    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry){
        registry.add("spring.datasource.url",()->"jdbc:postgresql://127.0.0.1:"+RELAY.port()+"/postgres");
        registry.add("spring.datasource.username",()->"postgres");registry.add("spring.datasource.password",()->"");
        registry.add("ici.auth.secret",()->PostgresSupport.SECRET);registry.add("ici.bootstrap.enabled",()->false);
        registry.add("spring.datasource.hikari.maximum-pool-size",()->2);
        registry.add("ici.public-apply.rate-limit.max-requests",()->1);
    }
    @AfterAll static void close() throws IOException {RELAY.silent=false;RELAY.server.close();}
    @Autowired TestRestTemplate rest;
    @Autowired DataSource database;

    ResponseEntity<String> ask(){return inTime(()->rest.getForEntity("/api/public/health",String.class));}
    static <T> T inTime(org.junit.jupiter.api.function.ThrowingSupplier<T> action){return Assertions.assertTimeout(Duration.ofSeconds(6),action);}
    void worksAgain() throws InterruptedException {
        long end=System.nanoTime()+Duration.ofSeconds(40).toNanos();
        while(ask().getStatusCode().value()!=200){assertThat(System.nanoTime()).as("works again in time").isLessThan(end);Thread.sleep(200);}
    }

    @Test void anyoneMayAskAndLearnsNothingElse(){
        for(int i=0;i<10;i++){   // more often than the public form allows
            var answer=ask();
            assertThat(answer.getStatusCode().value()).isEqualTo(200);
            assertThat(answer.getBody()).isEqualTo("{\"status\":\"ok\"}");
            assertThat(answer.getHeaders().getCacheControl()).contains("no-store");
        }
        var headers=new HttpHeaders();headers.setBearerAuth("expired");
        assertThat(rest.exchange("/api/public/health",HttpMethod.GET,new HttpEntity<>(headers),String.class).getStatusCode().value()).isEqualTo(200);
        for(String other:List.of("/api/public/health/details","/api/public","/api/public/other"))
            assertThat(rest.getForEntity(other,String.class).getStatusCode().value()).as(other).isEqualTo(401);
    }
    @Test void answersWhenEveryConnectionIsTaken() throws Exception {
        List<Connection> taken=new ArrayList<>();
        try{
            for(int i=0;i<2;i++)taken.add(database.getConnection());
            var answer=ask();
            assertThat(answer.getStatusCode().value()).isEqualTo(503);
            assertThat(answer.getBody()).isEqualTo("{\"status\":\"unavailable\"}");
            assertThat(answer.getHeaders().getCacheControl()).contains("no-store");
        }finally{for(Connection connection:taken)connection.close();}
        worksAgain();
    }
    @Test void answersWhenTheDatabaseIsSilentAndNoticesThatItIsBack() throws Exception {
        assertThat(ask().getStatusCode().value()).isEqualTo(200);
        RELAY.silent=true;
        try{for(int i=0;i<3;i++)assertThat(ask().getStatusCode().value()).isEqualTo(503);}
        finally{RELAY.silent=false;}
        worksAgain();
    }

    /** Stands between the application and PostgreSQL. While silent it keeps connections open and passes nothing on. A connection used in that time stays silent for good. */
    static class Relay {
        final ServerSocket server;
        volatile boolean silent;
        Relay(int target){
            try{server=new ServerSocket(0,50,InetAddress.getLoopbackAddress());}catch(IOException exception){throw new ExceptionInInitializerError(exception);}
            start(()->{while(true){Socket near=server.accept(),far=new Socket(InetAddress.getLoopbackAddress(),target);start(()->pass(near,far));start(()->pass(far,near));}});
        }
        int port(){return server.getLocalPort();}
        interface Work{void run() throws Exception;}
        void start(Work work){var thread=new Thread(()->{try{work.run();}catch(Exception closed){/* one side ended */}});thread.setDaemon(true);thread.start();}
        void pass(Socket from,Socket to) throws Exception {
            try(from;to){
                byte[] block=new byte[8192];
                for(int size;(size=from.getInputStream().read(block))>0;){
                    if(silent)new CountDownLatch(1).await();
                    to.getOutputStream().write(block,0,size);
                }
            }
        }
    }
}
