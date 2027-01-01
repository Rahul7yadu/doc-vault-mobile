# Vision Extraction Options for Messy Mobile Document Photos (Late 2026)

> **Scope & Date:** Primary-source survey verified as of **December 2026** for **Doc Vault** (mobile vault capturing receipts, bills, ID cards, prescriptions, warranties, certificates, letters, and notes).
> **Assumption Baseline for Cost Normalization:** Every per-1,000-photo cost below assumes **1 single-page portrait document photo** at either **~1 MP (`864 × 1152`)** or **~2 MP (`1224 × 1632`)**, **~200 text prompt tokens** (instructions/schema), and **~250 text output tokens** (structured JSON record). Thinking/reasoning tokens—where enabled—are billed at output rates and **can add $0.10–$2.50+/1k** if not disabled or budgeted. Values not directly verifiable from first-party rate cards are explicitly marked **est. / unknown**.

---

## 1. Side-by-Side Comparison Matrix

| Option / Category | Exact Model ID / Artifact | Image Token Formula (~1 MP → ~2 MP) | Unit Price (Input / Output per 1M tok, USD) | Est. Cost / 1,000 Photos (1 MP – 2 MP, Std) | Structured JSON Schema | Devanagari / Hindi | Privacy / Training Default |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Gemma 4 (Google AI Studio / Gemini API)** | `gemma-4-26b-a4b-it`, `gemma-4-31b-it` | Variable budget: `70 / 140 / 280 / 560 / 1120` tok/image | Free tier only (Paid tier: *Not available* on Gemini API pricing page) | **$0.00** (rate-limited; **not safe for PII**) | Yes (`response_mime_type` + `response_schema`) | Yes (140+ langs, 256K vocab) | **Unpaid tier trains & permits human review** (except EEA/CH/UK); no paid SKU on Gemini API |
| **Gemma 4 (OpenRouter / DeepInfra)** | `gemma-4-26b-a4b-it` (MoE, ~4B active) | `560 – 1120` tok (configurable budget) | DeepInfra: **$0.07 / $0.34** | **$0.14 – $0.18** | Yes (model-native) | Yes (140+ langs) | DeepInfra default: **no disk retention, no training**; OpenRouter ZDR selectable (`provider.zdr: true`) |
| **Gemma 4 (OpenRouter)** | `gemma-4-31b-it` (Dense) | `560 – 1120` tok | Aggregated: **$0.10–$0.20 / $0.34–$0.40** | **$0.16 – $0.36** | Yes (model-native) | Yes (140+ langs) | Depends on routed provider; ZDR filter available |
| **Gemma 3 (OpenRouter / DeepInfra)** | `gemma-3-4b-it` / `12b-it` / `27b-it` | `256` tok per `896×896` crop; Pan & Scan adds crops (`256 – 1024+` tok) | `4b`: ~$0.05/$0.10; `12b`: ~$0.05/$0.15; `27b`: ~$0.08/$0.16 | `4b`: **$0.05–$0.09**; `12b`: **$0.06–$0.10**; `27b`: **$0.08–$0.14** | Provider/engine constrained decoding only (weaker native schema adherence) | Yes (140+ langs, 256K vocab) | Depends on provider (DeepInfra default: no retention/training) |
| **Gemma 4 On-Device (LiteRT-LM)** | `litert-community/gemma-4-E2B-it-litert-lm` (`.litertlm`, ~2.58 GB) | Variable visual token budget (`70–1120`) | **$0.00 / API** (device compute only) | **$0.00** | Yes via LiteRT-LM **LLGuidance** constrained decoding | Yes (140+ langs; quality lower than 26B/31B) | **100% on-device / offline** (highest privacy) |
| **Gemma 4 On-Device (LiteRT-LM)** | `litert-community/gemma-4-E4B-it-litert-lm` (`.litertlm`, ~3.66 GB) | Variable visual token budget (`70–1120`) | **$0.00 / API** | **$0.00** | Yes via **LLGuidance** | Yes (140+ langs) | **100% on-device / offline** |
| **Gemma 3n On-Device (MediaPipe / LiteRT)** | `gemma-3n-E2B-it-int4.task` (3.14 GB) / `E4B` (4.41 GB) | Fixed/MobileNet-V5 encoder (exact token count **unknown** from `.task` card) | **$0.00 / API** | **$0.00** | Via LiteRT-LM / constrained decoding | Yes (140+ langs) | **100% on-device / offline** (iOS Jetsam OOM risk on 8 GB phones) |
| **Gemini 3.1 Flash-Lite (Cloud API)** | `gemini-3.1-flash-lite` | `media_resolution`: `low=280`, `medium=560`, `high/default=1120`, `ultra_high=2240` | **$0.25 / $1.50** (Batch/Flex: **$0.125 / $0.75**) | Std: **$0.57 (med) – $0.71 (high)**; Batch/Flex: **$0.28 – $0.35** | Yes (strict JSON Schema / Pydantic / Zod) | Yes (native multilingual) | Paid tier: **no training**, transient abuse logs only; Free tier trains & human-reviews |
| **Gemini 3.5 Flash-Lite (Cloud API)** | `gemini-3.5-flash-lite` | Same `media_resolution` table (`280 / 560 / 1120 / 2240`) | **$0.30 / $2.50** (Batch/Flex: **$0.15 / $1.25**) | Std: **$0.85 (med) – $1.02 (high)**; Batch/Flex: **$0.43 – $0.51** | Yes (strict JSON Schema) | Yes (native multilingual) | Paid tier: **no training**; Free tier trains & human-reviews |
| **Gemini 2.5 Flash-Lite (Legacy)** | `gemini-2.5-flash-lite` | `≤384 px` → `258` tok; else `768×768` tiles × `258` tok (`1032 – 1548` tok) | **$0.10 / $0.40** (Batch/Flex: **$0.05 / $0.20**) | Std: **$0.22 – $0.28**; Batch: **$0.11 – $0.14** | Yes | Yes | Paid tier: **no training** — **restricted to past active users** |
| **OpenAI GPT-5 Nano** | `gpt-5-nano` | `32×32` patch grid (cap `1536` patches) × **1.5** (`1458 – 2178` tok) | **$0.05 / $0.40** (cached ~$0.005–$0.01) | **$0.18 – $0.22** *(excl. reasoning tokens)* | Yes (`strict: true` JSON Schema) | Supported (exact OCR eval **unknown**) | API default: **no training**; 30-day abuse log retention; enterprise ZDR available |
| **OpenAI GPT-5 Mini** | `gpt-5-mini` | `32×32` patch grid (cap `1536`) × **1.2** (`1167 – 1743` tok) | **$0.25 / $2.00** (Batch input ~$0.13) | **$0.84 – $0.99** *(excl. reasoning tokens)* | Yes (`strict: true` JSON Schema) | Supported | API default: **no training**; 30-day abuse log retention; enterprise ZDR available |
| **OpenAI GPT-4.1 Nano** | `gpt-4.1-nano` | `32×32` patch grid (cap `1536`) × **2.46** (`2392 – 3572` tok) | **$0.10 / $0.40** (Batch input $0.05) | **$0.36 – $0.48** | Yes (`strict: true` JSON Schema) | Supported | API default: **no training**; 30-day abuse logs; enterprise ZDR available |
| **OpenAI GPT-4.1 Mini** | `gpt-4.1-mini` | `32×32` patch grid (cap `1536`) × **1.62** (`1575 – 2353` tok) | **$0.40 / $1.60** (Batch input $0.20) | **$1.11 – $1.42** | Yes (`strict: true` JSON Schema) | Supported | API default: **no training**; 30-day abuse logs; enterprise ZDR available |
| **Alibaba Qwen3-VL-Plus (Model Studio SG)** | `qwen3-vl-plus` | `32×32` px/tok + 2 (`974 – 1991` tok) | ≤32K tier: **$0.20 / $1.60** (Batch: 50% off) | Std: **$0.64 – $0.84**; Batch: **$0.32 – $0.42** | Yes (`json_schema` `strict: true`, **non-thinking mode only**) | **Yes** — native OCR expanded to 32 langs incl. Hindi/Devanagari | API data **not used to train** baseline models; SG or CN region boundary |
| **Alibaba Qwen3-VL-Flash** | `qwen3-vl-flash` | `32×32` px/tok + 2 (`974 – 1991` tok) | Est. **$0.05–$0.15 / $0.40–$0.47** *(verify SG console)* | Est. **$0.16 – $0.21** *(at $0.05/$0.40)* | Yes (non-thinking mode) | **Yes** (Qwen3-VL 32-lang OCR) | Same Model Studio policy |
| **Mistral Small 4 (Multimodal MoE)** | `mistral-small-2603` (119B/6.5B active, Apache 2.0) | `14×14` patch + `2×2` merge = `28×28` px/tok, max `1540×1540` (`1302 – 2310` tok) | **$0.15 / $0.60** (cached $0.015; regional +10%) | **$0.38 – $0.53** | Yes (`json_schema` / tool calling) | Yes (multilingual incl. Hindi/Devanagari via Tekken tokenizer) | Studio/API opt-out via Admin Panel; ZDR requestable for strict compliance |
| **Mistral OCR (Dedicated Doc API)** | OCR 3 / OCR 4 / OCR 4.1 (`mistral-ocr-*`) | Page-metered (not token-billed) | OCR 3: **$2/1k** (Batch $1); OCR 4/4.1: **$4/1k** (Batch $2; annotated $5) | **$1.00 – $4.00** (+ tiny text LLM if structuring separately) | Annotations / structured markdown | **Yes** (explicit South Asian list incl. Hindi, Marathi, Nepali, Bengali, Tamil, Telugu) | Same Mistral API opt-out / ZDR |
| **Hybrid: On-Device OCR + Tiny Text LLM** | ML Kit v2 / Apple Vision / PP-OCRv5 → `gpt-5-nano` or `gemma-4-26b-a4b-it` | Text only: ~400 OCR tok + 200 prompt = **600 in / 250 out** *(Indic text can be 1.5–3×)* | `gpt-5-nano`: $0.05/$0.40; `gemma-4-26b`: $0.07/$0.34; `3.1-flash-lite`: $0.25/$1.50 | **$0.13** (`gpt-5-nano`/`gemma-4-26b`) – **$0.53** (`3.1-flash-lite`) | Yes (text LLM schema enforcement) | Depends on OCR engine (see §4) | Only **extracted text** leaves device (never raw photo); still contains PII (ID numbers, Rx, etc.) |

---

## 2. Deep Dive: Gemma 3, Gemma 3n, and Gemma 4

### Licensing & Lineup Shift (Major 2026 Change)
- **Gemma 3** (1B, 4B, 12B, 27B) and **Gemma 3n** (E2B, E4B) were released under Google's custom **Gemma Terms of Use** (source-available with prohibited-use flow-through obligations).
- **Gemma 4** (launched April 2026: **E2B**, **E4B**, **12B**, **26B A4B MoE**, and **31B Dense**) moved to standard **Apache 2.0**, removing custom acceptable-use flow-through terms and adding **native structured JSON output, function calling, and configurable reasoning/thinking modes**.
- Sources: [Gemma 4 model card / docs](https://deepmind.google/technologies/gemma/gemma-4/), [Gemini API changelog (April 2, 2026)](https://ai.google.dev/gemini-api/docs/changelog), [Gemma 4 Apache 2.0 overview](https://gemma4-ai.com/).

### Image Tokenization Differences
- **Gemma 3:** Fixed frozen SigLIP encoder operating at **896 × 896 px → 256 soft tokens**. Dense documents require **Pan & Scan** (`do_pan_and_scan=True`), which slices non-square/high-res photos into multiple `896×896` crops (each costing 256 tokens — typically 3–5 crops total = 768–1,280 tokens). Source: [Gemma 3 Technical Report (arXiv)](https://arxiv.org/abs/2503.19786).
- **Gemma 4:** Supports variable aspect ratios and resolutions via a **configurable visual token budget of `70, 140, 280, 560, or 1120` tokens per image**; Google recommends **1120** for OCR / fine document text. Source: [Gemma 4 docs](https://gemma.ai/).

### Cloud-Hosted Gemma Endpoints
- **Google AI Studio / Gemini API:** Hosts `gemma-4-26b-a4b-it` and `gemma-4-31b-it` **only on the Free Tier** (`Paid Tier: Not available` on the Gemini API pricing page). Under Gemini API Additional Terms, **Unpaid Services content (including uploaded images) may be used to improve products and reviewed by human annotators** unless the user is in the EEA, Switzerland, or UK. *Note:* The Terms state linking an active Cloud Billing account makes *Google AI Studio* usage a Paid Service, but verify explicitly for `gemma-4-*` API endpoints before sending personal documents (IDs, prescriptions) through the Gemini API endpoint. Sources: [Gemini API Pricing](https://ai.google.dev/gemini-api/docs/pricing), [Gemini API Terms](https://ai.google.dev/gemini-api/docs/terms).
- **Third-Party Serverless (DeepInfra / OpenRouter):**
  - `gemma-4-26b-a4b-it` on DeepInfra: **$0.07 input / $0.34 output per 1M tokens** ([DeepInfra](https://deepinfra.com/)).
  - `gemma-4-31b-it` on OpenRouter: **$0.10–$0.20 input / $0.34–$0.40 output per 1M tokens** depending on provider route ([OpenRouter](https://openrouter.ai/)).
  - `gemma-3-4b-it` / `12b-it` / `27b-it` on OpenRouter: ~$0.04–$0.08 input / ~$0.05–$0.16 output ([OpenRouter](https://openrouter.ai/)).
  - **Privacy:** DeepInfra does not store standard inference prompts/outputs to disk or train on them ([DeepInfra privacy](https://deepinfra.com/)). OpenRouter supports per-request `provider.zdr: true` and global account ZDR filters (CSAM in-flight scanning applies to all traffic) ([OpenRouter ZDR](https://openrouter.ai/)).

### Self-Hosted Open-Weights Economics (Reference Only)
Representative late-2026 on-demand GPU pricing:
- **NVIDIA L40S (48 GB):** RunPod Secure ~$1.09/hr ([RunPod](https://www.runpod.io/pricing)); Modal ~$1.99/hr ($0.000553/s, scales to zero) ([Modal](https://modal.com/pricing)).
- **NVIDIA H100 (80 GB):** DeepInfra dedicated ~$2.20–$2.90/hr; RunPod ~$2.69–$3.99/hr; Modal ~$4.29/hr.
- **Break-even reality:** Even at an aggressive sustained throughput of 1–3 document photos/sec on an L40S (~3,600–10,800 photos/hr), raw GPU time is **$0.10–$0.55 per 1,000 photos** — *before* idle time, cold starts, autoscaling overhead, and ops maintenance. For low/bursty mobile consumer traffic, serverless per-token APIs (`gemma-4-26b-a4b-it` at $0.14–$0.18/1k or `gpt-5-nano` at $0.18–$0.22/1k) are almost always cheaper than always-on self-hosting. Exact vLLM throughput on messy 1–2 MP docs with schema decoding depends heavily on concurrency and thinking-token settings (**unknown** without benchmarking your workload).

### On-Device Mobile Inference (LiteRT-LM & MediaPipe)
- **Recommended runtime (2026):** **LiteRT-LM** (`.litertlm` packages with XNNPACK CPU, ML Drift/QNN GPU/NPU delegates, and **LLGuidance** constrained JSON schema decoding) supersedes raw MediaPipe `.task` bundles for new apps.
- **Exact Artifact Sizes & Memory:**
  | Model Artifact | Download Size | Practical RAM / Device Target | Notes |
  | :--- | :--- | :--- | :--- |
  | `gemma-3-1b` (text-only) | ~529 MB | 4 GB phones | No vision encoder; usable only for Stage-2 text structuring after OCR |
  | `litert-community/gemma-4-E2B-it-litert-lm` | **~2.58 GB** (~0.79 GB text + ~1.12 GB mmap embeddings + on-demand vision/audio) | Peak CPU RAM reported **~607 MB (iOS) to ~1.7 GB (Android)** | Mixed 2/4/8-bit quantization; best-in-class 2026 mobile VLM footprint |
  | `litert-community/gemma-4-E4B-it-litert-lm` | **~3.66 GB** (~2.24 GB text + ~0.67 GB mmap embeddings) | **3 GB+ free RAM** (8 GB+ flagship devices) | Stronger reasoning/OCR than E2B |
  | `gemma-3n-E2B-it-int4.task` | **3.14 GB** | ~2–3 GB operational RAM (6–8 GB devices) | Superseded by Gemma 4 E2B; **iOS Jetsam OOM risk** on 8 GB iPhones if weights duplicate during init |
  | `gemma-3n-E4B-it-int4.task` | **4.41 GB** | ~3–4 GB operational RAM (8 GB+ flagships) | High download friction & thermal/Jetsam pressure on iOS |
- **Structured Output Caveat:** LiteRT-LM supports guaranteed JSON Schema via `ConstraintProviderType::kLLGuidance` (C++) / `ResponseFormat.json(jsonSchema)` (Kotlin). However, some mobile GPU/OpenCL backends (e.g., Mali) have reported numeric-formatting quirks in early releases — CPU backend is the safer fallback if strict float parsing matters.
- **Devanagari / Hindi:** Both Gemma 3 and Gemma 4 support 140+ languages with a 256K vocabulary yielding low subword fertility for Indic scripts. On-device 2B/4B quantization degrades dense small-font Devanagari accuracy vs 26B+/cloud Flash-Lite; benchmark before shipping on-device-only for prescriptions/receipts.
- Sources: [litert-community/gemma-4-E2B-it-litert-lm](https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm), [litert-community/gemma-4-E4B-it-litert-lm](https://huggingface.co/litert-community/gemma-4-E4B-it-litert-lm), [gemma-3n-E2B-it-int4.task](https://huggingface.co/), [LiteRT-LM GitHub](https://github.com/google-ai-edge/LiteRT-LM).

---

## 3. Deep Dive: Low-Cost Cloud Multimodal APIs

### Google Gemini Flash-Lite (`ai.google.dev`)
- **Current models:** `gemini-3.1-flash-lite` (May 2026, **$0.25 / $1.50**) and `gemini-3.5-flash-lite` (July 2026, **$0.30 / $2.50**). Both support **Batch API** and **Flex inference** at **50% off** standard rates, plus context caching (90% read discount + $1/1M tok-hr storage).
- **Important availability note:** `gemini-2.5-flash-lite` (**$0.10 / $0.40**) is *not* deprecated, **but Google restricts access to past active users only**; new Doc Vault projects cannot rely on it.
- **Image token control:** Gemini 3 / 4 models expose per-item `media_resolution`: `low` (`280` tok), `medium` (`560` tok), `high` / default (`1120` tok), `ultra_high` (`2240` tok). Notice that default unspecified resolution is **1120 tokens**, so explicitly setting `medium` saves ~20% per call if readable.
- **Privacy:** Paid tier (`Cloud Billing` linked) does **not** use prompts/images/responses to improve products and processes under Google's Data Processing Addendum, with limited-period transient logs for safety/abuse only. Free tier **trains and allows human review** (except EEA/CH/UK).
- Sources: [Gemini API Pricing](https://ai.google.dev/gemini-api/docs/pricing), [Media Resolution](https://ai.google.dev/gemini-api/docs/media-resolution), [Models](https://ai.google.dev/gemini-api/docs/models), [Terms](https://ai.google.dev/gemini-api/docs/terms).

### OpenAI (`gpt-5-nano` / `gpt-5-mini` / `gpt-4.1-nano` / `gpt-4.1-mini`)
- **Exact patch-based formula:** Images are covered by `32×32` px patches; if `raw_patches > 1536`, OpenAI shrinks the image proportionally (aligned to integer patches) so the base grid is capped at `1536` patches. Final billable image tokens = `ceil(base_patches × model_multiplier)`:
  - `gpt-5-mini`: **1.2×** (`$0.25 / $2.00` per 1M)
  - `gpt-5-nano`: **1.5×** (`$0.05 / $0.40` per 1M)
  - `gpt-4.1-mini`: **1.62×** (`$0.40 / $1.60` per 1M)
  - `gpt-4.1-nano`: **2.46×** (`$0.10 / $0.40` per 1M)
- **Watch the multiplier trap:** Because `gpt-4.1-nano` applies a **2.46×** multiplier, a 2 MP photo costs **3,572 image tokens** — making it *more than double* the cost of `gpt-5-nano` ($0.48 vs $0.22/1k) despite only a 2× base input rate difference.
- **Structured Outputs:** Native `response_format: { type: "json_schema", strict: true }` across all four models.
- **Privacy:** OpenAI API **does not train on API data by default**. Standard abuse-monitoring logs are retained up to **30 days**; eligible enterprise accounts can enable **Zero Data Retention (ZDR)** / Private Safety Processing.
- Sources: [OpenAI Images & Vision](https://platform.openai.com/docs/guides/images-vision), [OpenAI API Data Usage Policies](https://openai.com/enterprise-privacy/), [OpenAI Pricing](https://openai.com/api/pricing/).

### Alibaba Cloud Model Studio (`Qwen3-VL` / `Qwen2.5-VL`)
- **Image token formula:**
  - `Qwen3-VL`: **`ceil(h/32) × ceil(w/32) + 2`** (`32×32` px/token).
  - `Qwen2.5-VL`: **`ceil(h/28) × ceil(w/28) + 2`** (`28×28` px/token — ~31% more tokens per pixel than Qwen3-VL).
- **Pricing (Singapore region, USD):** `qwen3-vl-plus` is tiered by request context (`≤32K`: **$0.20 / $1.60**; `32K–128K`: $0.30 / $2.40; `128K–256K`: $0.60 / $4.80). Batch API is **50% off**. Exact first-party Singapore rate card for `qwen3-vl-flash` was not returned verbatim (third-party gateways cite **$0.05–$0.12 / $0.40**; verify in the Model Studio Console before committing).
- **Structured Outputs caveat:** `json_schema` (`strict: true`) is supported on Qwen3-VL **in non-thinking mode only**.
- **Devanagari / Hindi:** Qwen3-VL explicitly expanded native OCR support to **32 languages including Hindi (Devanagari)**, with improved handling of matras/conjuncts in tilted or blurred scans.
- **Privacy:** Model Studio API payloads are not used to train public Qwen baseline models; select **Singapore** (or non-CN) endpoint for data residency.
- Sources: [Alibaba Cloud Model Studio Pricing / Singapore](https://www.alibabacloud.com/help/en/model-studio/), [Qwen3-VL Release Blog](https://qwen.ai/), [Model Studio Structured Outputs](https://www.alibabacloud.com/help/en/model-studio/structured-output).

### Mistral (`Mistral Small 4` & `Mistral OCR`)
- **`mistral-small-2603` (Mistral Small 4):** Hybrid MoE (119B total / 6.5B active, Apache 2.0) unifying text, reasoning, and Pixtral-lineage vision. Uses `14×14` patches with `2×2` spatial merge (`28×28` effective px/tok, max `1540×1540`). Priced at **$0.15 / $0.60** per 1M tokens (cached $0.015; regional inference +10%). Native JSON schema + Hindi/Devanagari support via Tekken tokenizer.
- **`mistral-ocr-*` (Dedicated OCR API):** Page-metered rather than token-metered: OCR 3 is **$2 / 1,000 pages** ($1 batch); OCR 4 / 4.1 is **$4 / 1,000 pages** ($2 batch; $5 annotated). Explicitly lists South Asian scripts (**Hindi, Marathi, Nepali, Bengali, Gujarati, Kannada, Punjabi, Tamil, Telugu**). Overkill/expensive for simple receipts compared to VLM-direct (`$0.14–$0.71/1k`), but strong for dense multi-column documents/tables.
- **Privacy:** Paid API customers can opt out of training via the Mistral Admin Panel; **ZDR** is available upon request.
- Sources: [Mistral Pricing](https://mistral.ai/technology/#pricing), [Mistral Small 4](https://mistral.ai/news/), [Mistral OCR / Document AI docs](https://docs.mistral.ai/).

---

## 4. Deep Dive: Hybrid On-Device OCR + Tiny Text LLM

| On-Device OCR Engine | Android Footprint | iOS Footprint | Devanagari / Hindi Support | License / Offline Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Google ML Kit Text Recognition v2** (`text-recognition-devanagari`) | **~4 MB** bundled per script, or **~260 KB** unbundled via Play Services | **~38 MB** static via CocoaPods | **Yes** (dedicated Devanagari model: Hindi, Marathi, Nepali) | Free, 100% offline; Play Services dependency on Android unbundled |
| **Apple Vision** (`RecognizeTextRequest`, iOS 18+) | N/A (iOS/macOS only) | **0 MB** (built into OS) | **Yes (iOS 18+ / macOS 15+)** — Indic language model added at WWDC24 covering Hindi (`hi-IN`), Marathi, Telugu, Tamil, Malayalam, Kannada, Gujarati, Punjabi, Bangla, Urdu *(verify runtime via `supportedRecognitionLanguages`)* | Free, 100% offline, hardware-accelerated |
| **PaddleOCR PP-OCRv5 Mobile** (`PP-OCRv5_mobile_det` + `devanagari_PP-OCRv5_mobile_rec`) | **~4.7 MB** det (4.6 MiB ONNX) + **~15–20 MB** rec (~2M params) | Same (~20–25 MB total + runtime) | **Yes** (84.96% line-level accuracy on PaddleOCR internal Devanagari benchmark) | Apache 2.0, cross-platform via ONNX Runtime / Paddle Lite / MNN |

### Trade-offs vs. Direct Multimodal VLM
- **Pros:**
  - **Raw photo never leaves the phone** (huge privacy win for sensitive IDs, prescriptions, signatures, and faces on cards).
  - **Ultra-low token cost:** Sending ~600 text input tokens + 250 output tokens costs **~$0.13/1k** on `gpt-5-nano` or `gemma-4-26b-a4b-it` (or **$0.00/1k** if fed to on-device `gemma-3-1b` / `gemma-4-E2B`).
  - **Fast offline indexing:** Full-text search works instantly offline even before any LLM structuring runs.
- **Cons:**
  - **Layout loss on messy documents:** Skewed receipts, multi-column bills, tables, stamps, and handwritten doctor prescriptions lose spatial structure in plain OCR line dumps — hurting accuracy on key-value pairing (e.g., matching `Total` vs `Subtotal` or `CGST` vs `SGST`). *(Partial mitigation: pass bounding-box coordinates `[x,y]` in text, at ~2× token cost.)*
  - **Cross-platform OCR inconsistency:** Relying on Apple Vision (iOS) + ML Kit (Android) gives slightly different accuracy/tokenization behaviors per OS, unless standardized on PaddleOCR PP-OCRv5 or ML Kit on both platforms.
  - **Privacy nuance:** Extracted text from an ID card or prescription is *still* PII — sending raw OCR text to a cloud LLM still requires a no-training / ZDR provider contract.
  - **Indic token bloat:** Devanagari text generally consumes more tokens than English equivalent text (mitigated somewhat by Gemma's 256K vocab and Mistral's Tekken tokenizer).

---

## 5. Key Caveats & Architectural Takeaways

1. **Free-tier Gemini API / AI Studio `gemma-4-*` is NOT viable for personal user documents.** Prompts and images on Unpaid Services can be used for training and human review (outside EEA/CH/UK), and `gemma-4-*` currently lists no Paid Tier on the Gemini API pricing page.
2. **Downscale photos before upload (when direct VLM is used):** Mobile cameras shoot 12–50 MP photos; resizing client-side to **~1024–1536 px long edge (~1–2 MP)** keeps text legible while capping token bills (`media_resolution=medium/high` on Gemini; `≤1536` patches on OpenAI; `1120` budget on Gemma 4).
3. **Disable or bound "thinking" tokens for extraction:** Both Gemini 3.x Flash-Lite, Gemma 4, Qwen3-VL, and GPT-5-mini/nano support reasoning/thinking modes billed at **output token rates** (4–8× higher than input). For simple receipt/ID JSON extraction, turn thinking off or cap its budget to prevent 2×–5× surprise cost spikes (and note Qwen3-VL requires non-thinking mode for `json_schema`).
4. **Watch the "cheapest headline price" trap:** `gpt-4.1-nano` looks half the price of `gpt-5-nano` or `qwen3-vl-plus` until its **2.46× image patch multiplier** kicks in; `gemini-2.5-flash-lite` looks unbeatable at $0.22–$0.28/1k but is **closed to new projects**.
5. **Strongest practical candidates by architecture:**
   - **Lowest-cost cloud VLM with no-training privacy:** `gemma-4-26b-a4b-it` via DeepInfra/OpenRouter ZDR (**~$0.14–$0.18/1k**), `gpt-5-nano` (**~$0.18–$0.22/1k**), or `qwen3-vl-flash` (verify SG pricing).
   - **Highest-reliability managed cloud VLM:** `gemini-3.1-flash-lite` paid tier (**~$0.57–$0.71/1k**, or **$0.28–$0.35/1k** Batch/Flex) — strong Indic OCR, strict JSON schema, mature SDK.
   - **Best privacy-first hybrid:** On-device OCR (`ML Kit v2` / `Apple Vision iOS 18+` / `PP-OCRv5 Mobile`) for instant offline search + **optional** cloud text-LLM structuring (`~$0.13/1k` on `gpt-5-nano` or `gemma-4-26b-a4b-it`), keeping raw photos 100% on-device.
   - **Best pure on-device (opt-in downloadable pack):** `gemma-4-E2B-it-litert-lm` (~2.58 GB download) via LiteRT-LM with LLGuidance JSON schema — zero server cost and offline, at the cost of download friction and weaker accuracy on messy/handwritten/dense Devanagari docs.
