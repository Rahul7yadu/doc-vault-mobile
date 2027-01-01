---
id: assemble-document-benchmark-set
title: Assemble document benchmark photo set and test queries
type: task
status: open
assignee: ""
blocked_by: []
labels: [wayfinder:task]
---

## Question

Assemble a small, realistic 20–30 photo evaluation set (plus expected key fields and realistic user search queries) so the extraction spike tests real mobile conditions rather than clean flatbed scans.

Include a balanced mix:
- Printed receipts & utility/service bills (some with glare, shadow, skew, fold)
- Cards / ID-like documents (front/back multi-photo pair; use synthetic or fully anonymized samples — never real unredacted personal IDs in repo)
- Warranties / certificates / printed letters
- 2–3 non-English / mixed regional-script documents (e.g., Hindi/Devanagari + English)
- 2–3 handwritten notes/prescriptions (strictly to record baseline failure rate, not an MVP guarantee)

Deliverable: local dataset directory (gitignored if containing private photos), manifest JSON listing document id, page count, category, conditions, ground-truth fields, and 15–20 natural search queries.
