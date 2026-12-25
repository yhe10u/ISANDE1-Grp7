package ph.edu.ici.enrollment;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

/** Staff side of a correction. The applicant's side is in PublicEnrollmentController. */
@RestController
@RequestMapping("/api/applications/{applicationId}/corrections")
@PreAuthorize("@accessPolicy.hasPermission('enrollment.manage')")
public class ApplicationCorrectionController {
    private final ApplicationCorrectionService service;
    public ApplicationCorrectionController(ApplicationCorrectionService service){this.service=service;}

    public record CorrectionRequest(
        @NotNull @Size(max=7) List<@NotNull @Pattern(regexp="enrollment|identity|contact|background|address|school|guardians") String> details,
        @NotNull @Size(max=50) List<@NotBlank @Size(max=30) String> requirementCodes,
        @NotBlank @Size(max=1000) String message,@NotNull @PositiveOrZero Integer version) {}

    @GetMapping public Map<String,Object> list(@PathVariable long applicationId){return service.list(applicationId);}
    @PostMapping @ResponseStatus(HttpStatus.CREATED)
    public Map<String,Object> create(@PathVariable long applicationId,@Valid @RequestBody CorrectionRequest input){return service.create(applicationId,input);}
    @PostMapping("/{id}/cancel") public Map<String,Object> cancel(@PathVariable long applicationId,@PathVariable long id,
        @Valid @RequestBody EnrollmentController.VersionInput input){return service.cancel(applicationId,id,input.version());}
}
