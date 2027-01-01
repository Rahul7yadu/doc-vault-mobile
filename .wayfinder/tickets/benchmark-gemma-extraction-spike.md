---
id: benchmark-gemma-extraction-spike
title: Benchmark Gemma 3 vs cheap baseline on document photo set
type: prototype
status: open
assignee: ""
blocked_by: [assemble-document-benchmark-set, select-extraction-architecture, define-document-data-model-and-taxonomy]
labels: [wayfinder:prototype]
---

## Question

Build a small throwaway benchmark script that runs the selected extraction candidates (Gemma 3 and 1–2 cheap baselines) on the assembled 20–30 photo benchmark set using the draft document schema.

Measure and report:
- Field-level extraction accuracy (vendor, date, amount, doc type, ID/reference numbers)
- Full-text recall for the benchmark search queries (does the extracted record actually surface for each query?)
- Structured JSON validity / retry rate
- Performance on degraded photos (glare/skew/low-light), multi-photo grouping, and regional-script samples
- Observed failure rate on the 2–3 handwritten samples
- Real token usage, end-to-end latency, and extrapolated cost per 1,000 documents

Link the throwaway spike code and benchmark report back from this ticket.
