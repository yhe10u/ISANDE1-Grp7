# Grade integrity requirements (ICI2-107)

## User story

As a Registrar, I want to review the grade proposed by the assigned teacher so that I can verify the evidence, approve the exact proposed value, or reject the request with a resolution remark.

## Business rules

- The assigned teacher proposes the numeric grade. The Registrar verifies the proposal within their authorized campus and can approve or reject it with a required remark. Only the teacher can submit a different proposed value.
- Approval applies exactly the teacher’s saved value. The application checks the grade and request versions before saving. Rejection preserves the recorded grade. For an incomplete case in an open period, rejection clears the proposal and returns the case to the teacher.
- A locked or finalized grade goes through the formal correction workflow. The teacher submits supporting evidence, and a different authorized reviewer decides the request. Approval preserves the finalized state where applicable.
- Each successful proposal and review must be traceable to its actor and time. The audit trail must retain before-and-after values for grade changes and proposal changes, plus the Registrar’s decision and remark.

## Grade correction workflow

```mermaid
flowchart TD
    A[Assigned teacher proposes a grade] --> B{Grade locked or finalized?}
    B -->|No, open incomplete case| C[Registrar reviews the read-only proposal]
    B -->|Yes| D[Teacher files a formal correction with supporting evidence]
    D --> E[Different authorized Registrar reviews the proposal and evidence]
    C -->|Approve with remark| F[Apply the saved proposal and close the incomplete case]
    C -->|Reject with remark| G[Keep the grade and return the case to the teacher]
    E -->|Approve with reason| H[Apply the saved proposal and retain the grade state]
    E -->|Reject with reason| I[Close the request as rejected and keep the recorded grade]
```

## Audit evidence and implementation status

| Action | Evidence currently recorded |
| --- | --- |
| Approve a grade | The grade audit entry stores the prior and resulting grade records and the acting account. An incomplete-case approval also stores the resolution remark in case history. |
| Submit or review a formal correction | The correction audit records the inserted request and subsequent before-and-after snapshots, including the proposal, reviewer, and decision reason where applicable. |
| Propose a grade for an open incomplete case | The case stores the latest proposal, teacher, proposal time, and grade version. The teacher’s note is recorded and audited as a follow-up. |
| Reject an open incomplete-case proposal | The follow-up audit records the Registrar’s identity, rejected value, and remark. The grade stays unchanged. |

Open incomplete cases do not have a row-level audit trigger. Their follow-up history records activity, but replacing a proposal does not reliably preserve both its prior and replacement values in the audit log. The requirement for complete before-and-after proposal history remains open.

Implementation and test evidence is available in [PR #42](https://github.com/Eniloan4002/ISANDE1-Grp7/pull/42) and its [GitHub Actions run](https://github.com/Eniloan4002/ISANDE1-Grp7/actions/runs/46705330397).
