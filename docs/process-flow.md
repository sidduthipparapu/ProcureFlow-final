# Procure-to-Pay (MVP)

```mermaid
flowchart TD
 A[Employee submits request] --> B[Manager reviews budget]
 B --> C{Eligible and approved?}
 C -->|No| D[Reject with reason]
 C -->|Yes| E[Complete required approvals]
 E --> F[Reserve budget]
 F --> G[Compare vendor quotations]
 G --> H[Create purchase order]
 H --> I[Record delivery]
 I --> J[Record and verify invoice]
 J --> K[Post actual expense and release commitment]
 K --> L[Track payment status]
 L --> M[Analytics and audit history]
```

The agreed workflow is implemented in source; full integration and business-user UAT remain pending. Budget checks must be repeated at final approval and order adjustment.
