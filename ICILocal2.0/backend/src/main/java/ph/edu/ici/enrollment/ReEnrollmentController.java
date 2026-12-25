package ph.edu.ici.enrollment;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.LocalDate;
import java.util.*;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

@RestController
@PreAuthorize("@accessPolicy.hasPermission('enrollment.manage')")
public class ReEnrollmentController {
    private final ReEnrollmentService service;
    public ReEnrollmentController(ReEnrollmentService service){this.service=service;}
    public record Pick(@NotNull @Positive Long enrollmentId,@NotNull @PositiveOrZero Integer version,@Positive Long sectionId,
                       @Size(max=20) List<@NotBlank @Size(max=40) String> accepted) {}
    public record MoveInput(@NotNull @Positive Long campusId,@NotNull @Positive Long sourceTermId,@NotNull @Positive Long targetTermId,
                            @NotNull @Size(min=1,max=100) List<@NotNull @Valid Pick> students) {}
    public record Arrival(@NotNull @Positive Long applicationId,@NotNull @PositiveOrZero Integer version) {}
    public record ConfirmInput(@NotNull LocalDate date,@NotNull @Size(min=1,max=50) List<@NotNull @Valid Arrival> students) {}
    public record HeldPlace(@NotNull @Positive Long applicationId,@NotNull @PositiveOrZero Integer version,@NotNull @PositiveOrZero Integer enrollmentVersion) {}
    public record ReleaseInput(@NotBlank @Size(max=2000) String reason,@NotNull @Size(min=1,max=50) List<@NotNull @Valid HeldPlace> students) {}

    @GetMapping("/api/enrollment/re-enrollment/preview") public Map<String,Object> preview(@RequestParam long campusId,
        @RequestParam long sourceTermId,@RequestParam long targetTermId,@RequestParam(required=false) Long programId,
        @RequestParam(required=false) Long sectionId,@RequestParam(defaultValue="none") String placement,@RequestParam(required=false) Long targetSectionId){
        return service.preview(campusId,sourceTermId,targetTermId,programId,sectionId,placement,targetSectionId);
    }
    @PostMapping("/api/enrollment/re-enrollment") public Map<String,Object> move(@Valid @RequestBody MoveInput input){return service.move(input);}
    @PostMapping("/api/enrollment/arrivals/confirm") public Map<String,Object> confirm(@Valid @RequestBody ConfirmInput input){return service.confirmArrivals(input);}
    @PostMapping("/api/enrollment/arrivals/release") public Map<String,Object> release(@Valid @RequestBody ReleaseInput input){return service.release(input);}
}
