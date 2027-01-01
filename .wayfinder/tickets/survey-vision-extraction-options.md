---
id: survey-vision-extraction-options
title: Survey cheap vision extraction options (Gemma 3 & alternatives)
type: research
status: closed
assignee: "research-subagent-vision"
blocked_by: []
labels: [wayfinder:research]
---

## Question

What are the concrete, primary-source capabilities, pricing, and trade-offs (as of late 2026) of cheap AI vision extraction options for messy mobile document photos?

Compare across:
1. **Gemma 3 / Gemma 3n** — cloud-hosted API providers (Google AI / Gemini API, Vertex AI, OpenRouter, or other official endpoints), self-hosted open-weights economics, **and** on-device mobile inference (LiteRT / MediaPipe / Gemma 3n E2B/E4B, RAM/download size, Android/iOS support).
2. **Low-cost cloud multimodal APIs** — current Gemini Flash-Lite tier, Qwen-VL / Qwen2.5-VL (or newer Qwen3-VL if current), GPT-4.1-mini/nano or current cheap equivalents, Mistral/Pixtral or other strong document-cost leaders.
3. **Hybrid OCR + tiny LLM** — on-device OCR (Google ML Kit Text Recognition v2, Apple Vision `VNRecognizeTextRequest`, PaddleOCR mobile) feeding extracted text to a cheap/small text LLM for structuring.

For each candidate, capture from primary/official sources:
- Exact model identifiers & context/image resolution handling
- Pricing per 1,000 single-page document photos (~1–2 MP) with the exact image-token formula
- Structured JSON output / schema enforcement support
- Non-English / regional script support (specifically check Devanagari / Hindi as a representative test script)
- Privacy / data-logging / training-opt-out terms (especially free vs paid tiers)
- Practical latency and mobile hardware constraints (for on-device)

Save findings to `docs/research/vision-extraction-options.md` and cite every claim to its primary source.

## Resolution

Completed in [`docs/research/vision-extraction-options.md`](../../docs/research/vision-extraction-options.md).

**Summary:**
- **Gemma 4 supersedes Gemma 3/3n** (April 2026, Apache 2.0, native structured JSON, configurable visual token budgets `70–1120`, smaller `gemma-4-E2B-it-litert-lm` ~2.58 GB on-device). **Privacy warning:** Google's Gemini API hosts `gemma-4-*` on **Free Tier only** (`Paid Tier: Not available`), where inputs may be used for training and human review outside EEA/CH/UK — do **not** send PII/documents there.
- **Privacy-safe cost per 1,000 photos (~1–2 MP):**
  - Direct cloud VLM: ~$0.14–$0.22/1k (`gemma-4-26b-a4b-it` on DeepInfra/ZDR or `gpt-5-nano`); managed `gemini-3.1-flash-lite` paid ~$0.57–$0.71/1k (~$0.28–$0.35 Batch/Flex). Note `gemini-2.5-flash-lite` ($0.22–$0.28/1k) is restricted to past active users only, and `gpt-4.1-nano` has a 2.46× patch multiplier vs `gpt-5-nano`'s 1.5×.
  - Hybrid on-device OCR + text LLM: ~$0.13/1k while keeping raw photos on-device (loses spatial layout on skewed receipts/tables/handwriting; extracted text is still PII requiring ZDR/no-training terms).
  - On-device opt-in offline: `gemma-4-E2B-it-litert-lm` (~2.58 GB, $0 API cost, LLGuidance JSON schema).
- **Devanagari / Hindi support:** Apple Vision iOS 18+ `RecognizeTextRequest` adds Indic support (incl. `hi-IN`, Marathi, Tamil, Telugu, Malayalam — verify via `supportedRecognitionLanguages`), ML Kit v2 (~4 MB Android / ~38 MB iOS), PaddleOCR `devanagari_PP-OCRv5_mobile_rec`, and Qwen3-VL (32 OCR languages incl. Devanagari).
- **Caveats to verify:** Disable/bound thinking tokens (billed at 4–8× output rates; Qwen3-VL requires non-thinking mode for strict `json_schema`). Verify first-party Alibaba Cloud Model Studio pricing for `qwen3-vl-flash` in console before committing.
