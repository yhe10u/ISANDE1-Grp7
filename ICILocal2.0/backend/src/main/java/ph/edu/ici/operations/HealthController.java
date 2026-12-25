package ph.edu.ici.operations;

import jakarta.annotation.PreDestroy;
import java.sql.SQLException;
import java.util.Map;
import java.util.concurrent.*;
import javax.sql.DataSource;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** Answers whether the application can use its database, for scripts/monitor. Anyone may ask, so it says nothing else. */
@RestController
public class HealthController {
    private static final int LIMIT_MS=3000;
    private final DataSource database;
    // One question at a time, shared by everyone who asks meanwhile: many requests cannot use up the database connections.
    private final ExecutorService worker=Executors.newSingleThreadExecutor(task->{var thread=new Thread(task,"health");thread.setDaemon(true);return thread;});
    private Future<Boolean> question;
    public HealthController(DataSource database){this.database=database;}

    @GetMapping("/api/public/health")
    public ResponseEntity<Map<String,String>> health() throws InterruptedException {
        boolean works;
        // Waiting for a free connection can take longer than a caller should wait.
        try{works=ask().get(LIMIT_MS,TimeUnit.MILLISECONDS);}catch(ExecutionException|TimeoutException exception){works=false;}
        return ResponseEntity.status(works?200:503).body(Map.of("status",works?"ok":"unavailable"));
    }
    private synchronized Future<Boolean> ask(){
        if(question==null||question.isDone())question=worker.submit(this::readsATable);
        return question;
    }
    private boolean readsATable() throws SQLException {
        try(var connection=database.getConnection()){
            // Without this limit a connection that went silent would hold the worker, and the answer would stay 503 after the database is back.
            connection.setNetworkTimeout(Runnable::run,LIMIT_MS);
            try(var statement=connection.createStatement();var rows=statement.executeQuery("SELECT count(*) FROM campuses")){return rows.next();}
        }
    }
    @PreDestroy void stop(){worker.shutdownNow();}
}
