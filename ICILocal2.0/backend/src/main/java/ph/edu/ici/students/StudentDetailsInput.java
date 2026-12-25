package ph.edu.ici.students;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.LocalDate;
import java.util.List;
import ph.edu.ici.students.StudentInput.Address;
import ph.edu.ici.students.StudentInput.Guardian;

/** Personal details only. Campus, program, voucher and status are left out so a correction can never change them. */
public record StudentDetailsInput(
    @NotNull @PositiveOrZero Integer version,
    @NotBlank @Size(max=150) String firstName,
    @Size(max=150) String middleName,
    @NotBlank @Size(max=150) String lastName,
    @Size(max=30) String suffix,
    @NotNull @Past LocalDate birthDate,
    @Size(max=30) String sex,
    @Pattern(regexp="[0-9]{12}") String lrn,
    @Size(max=40) String phone,
    @Email @Size(max=254) String email,
    @NotNull @Valid Address address,
    @Size(max=250) String previousSchoolName,
    @Size(max=50) String previousSchoolId,
    @Size(max=500) String previousSchoolAddress,
    @NotNull @Size(max=10) List<@NotNull @Valid Guardian> guardians,
    Boolean correctApplications,
    @Size(max=2000) String reason
) {}
