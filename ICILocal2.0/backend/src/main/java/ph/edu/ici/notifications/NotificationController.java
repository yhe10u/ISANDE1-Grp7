package ph.edu.ici.notifications;

import java.util.Map;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/notifications")
public class NotificationController {
    private final NotificationService service;

    public NotificationController(NotificationService service) {
        this.service = service;
    }

    @GetMapping
    public Map<String, Object> inbox(
        @RequestParam(defaultValue = "false") boolean unreadOnly,
        @RequestParam(defaultValue = "0") int page,
        @RequestParam(defaultValue = "20") int size
    ) {
        return service.inbox(unreadOnly, page, size);
    }

    @PostMapping("/{id}/read")
    public Map<String, Object> markRead(@PathVariable long id) {
        return service.markRead(id);
    }

    @PostMapping("/read-all")
    public Map<String, Object> markAllRead() {
        return service.markAllRead();
    }
}
