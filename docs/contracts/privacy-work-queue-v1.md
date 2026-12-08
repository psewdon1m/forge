# Privacy analysis queue

Forge Desktop grants one heavy analysis slot per project and at most two slots per Desktop process. Up to 16 requests can wait. A waiting interactive request takes precedence over a waiting background request when the project slot becomes free. Work that already holds a slot continues until it completes or its own cancellation takes effect.

The queue covers Deep, Forensic, Intelligence and Full video in Metadata Inspection, canonical previews and mask operations in Content Redaction, visual OCR and reconstruction in Semantic De-identification, Cleaner work, and verified workflow publication. Basic and Origin requests, workflow status and model-free project reads continue to use the ordinary Core client.

An abort signal removes a waiting request. In the redaction editor, changing or closing the selected preview cancels its queued request or interrupts its private renderer. The Desktop rechecks the current project before starting work. Staged files and renderer processes follow their existing operation cleanup rules. The slot is released after cleanup.

Explicit queue timeouts or capacity errors stop the request. Format-specific byte, pixel, decoded-state and execution limits still apply within each operation. The concurrency policy counts jobs, and each worker retains its own memory and parser limits.
