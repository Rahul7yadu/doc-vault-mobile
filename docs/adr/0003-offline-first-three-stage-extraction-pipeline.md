---
status: proposed
---

# Offline-first three-stage extraction pipeline with durable foreground draining

Decouple **Capture**/**Import** from AI scanning via a three-stage pipeline: (1) synchronously save the encrypted **Photo** and insert `documents(status='pending')` + `processing_jobs(state='queued')` so shots are never lost offline; (2) drain `processing_jobs` asynchronously through on-device OCR (when enabled), metadata extraction, strict client-side schema validation, and embedding generation; (3) apply human corrections (`source='user'`, `user_overridden=1`). Always run **foreground queue draining** inside the active app; treat Android `WorkManager` and iOS `BGProcessingTask` strictly as opportunistic accelerators.

## Considered Options

- **Synchronous capture-time AI extraction:** Rejected. Blocks UX on poor mobile connectivity, risks losing photographed Documents when offline or when a request times out, and fails under flaky networks.
- **OS background-scheduler-only execution:** Rejected. iOS `BGProcessingTask` offers no execution-time guarantees (often deferring until idle/charging overnight), and aggressive Android OEM battery managers stall `WorkManager` jobs until the app is reopened.

## Consequences

- Every job requires a unique `idempotency_key` (e.g., `extract:<doc_uuid>:v1`) so overlapping foreground and OS-scheduled runs are harmless.
- Cloud-bound extraction jobs must strip GPS/camera serial EXIF metadata from an ephemeral resized staging copy (`1,024–1,536 px` long edge) and delete the staging copy immediately after completion.
- Client-side validation (Zod/Dart/Kotlin) is mandatory even with provider structured outputs: Gemini's Interactions API ignores constraints like `minLength`, `maxLength`, `minProperties`, and `uniqueItems` during decoding, and OpenAI `strict: true` requires `additionalProperties: false` and all properties listed in `required` (nullable via `["string", "null"]`).
- On-device OCR can populate `raw_ocr_text` before network extraction completes, giving users immediate offline FTS5 keyword search.
