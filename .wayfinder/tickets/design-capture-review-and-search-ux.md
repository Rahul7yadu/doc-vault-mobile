---
id: design-capture-review-and-search-ux
title: Design capture, review, and search UX flows
type: grilling
status: open
assignee: ""
blocked_by: [define-document-data-model-and-taxonomy, select-extraction-architecture, select-mobile-stack-and-search-engine]
labels: [wayfinder:grilling]
---

## Question

Define the minimal, fast mobile UX flows that make finding a photographed document effortless while keeping AI errors painless to fix.

Resolve:
- **Capture** flow: single-photo vs adding pages to a multi-photo document, instant save before extraction finishes, framing/glare hints.
- **Import** flow: OS share sheet (from WhatsApp, gallery, files) + in-app picker, including batch importing multiple photos into one document vs separate documents.
- **Processing & review** states: background status badge, confidence cues, quick edit of title/type/date/tags, retry/re-extract affordance, manual fallback when extraction fails.
- **Search & browse** flow: unified search bar (keyword + semantic), filter chips (type, date range), snippet/highlight showing *why* a document matched, quick actions (share original photo, copy extracted field, delete).
- **Sensitive-document controls**: locking/hiding, delete confirmation (ensure original photo + extracted record + embeddings are all removed).
