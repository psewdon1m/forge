# Privacy analysis queue

Forge Desktop grants one heavy analysis slot per project and at most two slots per Desktop process. Up to 16 requests can wait. A waiting interactive request takes precedence over a waiting background request when the project slot becomes free. Work that already holds a slot continues until it completes or its own cancellation takes effect.

The queue covers Deep, Forensic, Intelligence and Full video in Metadata Inspection, canonical previews and mask operations in Content Redaction, visual OCR and reconstruction in Semantic De-identification, Cleaner work, and verified workflow publication. Basic and Origin requests, workflow status and model-free project reads continue to use the ordinary Core client.

An abort signal removes a waiting request. In the redaction editor, changing or closing the selected preview cancels its queued request or interrupts its private renderer. The Desktop rechecks the current project before starting work. Staged files and renderer processes follow their existing operation cleanup rules. The slot is released after cleanup.

Explicit queue timeouts or capacity errors stop the request. Format-specific byte, pixel, decoded-state and execution limits still apply within each operation. The concurrency policy counts jobs, and each worker retains its own memory and parser limits.

## Document and raster limits

Desktop uses a document profile for staged bytes, page count and encoded previews. It accepts up to 128 pages and 128 MiB of staged input, with 32 MiB for the private Office conversion. A review preview is limited to 24 MiB. Visible OCR, mask copying and thumbnail batches use a 20 million pixel limit per page and 128 million pixels per scan. Legacy PDF flattening has an independent 80 million pixel total. Verified raster preparation limits individual files to 128 MiB and the prepared batch to 512 MiB.

Each budget charges a completed item against both the item cap and the remaining batch. If a thumbnail exceeds the limit, the ready thumbnails remain available. If a mask copy exceeds its limit, the entire group stops before draft or approval changes. Core checks the same pixel caps on mask-copy receipts and visible OCR evidence before accepting them.

## Windows Core worker memory

Each Rust Core utility managed by the shared local tool runner has a Windows Job Object. Core starts the utility with its initial thread suspended, assigns the process to the job and then resumes the verified startup thread. A failed assignment or startup check stops the worker. Windows limits each process to 384 MiB of committed virtual memory and the entire job to 512 MiB. The job allows up to four active processes. Closing its last handle terminates members still running. These limits apply to the Core runner. The separate PDF text subprocess has a single-process limit, and Desktop-managed renderers use separate controls. [Microsoft Job Object extended limits](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_extended_limit_information) · [Windows process creation flags](https://learn.microsoft.com/en-us/windows/win32/procthread/process-creation-flags)
