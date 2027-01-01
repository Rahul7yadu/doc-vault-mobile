---
id: select-extraction-architecture
title: Select extraction pipeline architecture for spike and MVP
type: grilling
status: open
assignee: ""
blocked_by: [survey-vision-extraction-options, choose-privacy-and-storage-posture]
labels: [wayfinder:grilling]
---

## Question

Based on the vision extraction survey and the chosen privacy/storage posture, which extraction pipeline architecture should we spike first and target for MVP?

Decide:
- Primary path: **Cloud VLM** (e.g., Gemma 3 hosted / Gemini Flash-Lite / Qwen-VL) vs **On-device VLM** (e.g., Gemma 3n via LiteRT) vs **Hybrid on-device OCR + cheap/small LLM** vs **Tiered fallback**.
- Which exact 2–3 candidates go head-to-head in the benchmark spike (Gemma 3 must be included as requested).
- High-level image handling contract (client-side resize/compress, EXIF orientation, multi-photo batching vs per-page calls).
- Cost guardrails (target max cost per 1,000 documents) and graceful degradation when offline or when extraction fails.
