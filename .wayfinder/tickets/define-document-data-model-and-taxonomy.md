---
id: define-document-data-model-and-taxonomy
title: Define document data model, taxonomy, and multi-photo rules
type: grilling
status: open
assignee: ""
blocked_by: []
labels: [wayfinder:grilling]
---

## Question

What is the canonical domain & data model for a **Document** in the **Vault** so that arbitrary personal papers are reliably searchable and cleanly editable?

Resolve:
- Shared envelope fields across all documents (title, document type/category, issuer/vendor, document date, expiry/due date, key identifiers, currency/amount, short summary, tags, raw extracted text, language/script, confidence/status).
- Category taxonomy (fixed starter set vs extensible) and type-specific structured fields vs flexible key-value attributes.
- **Multi-photo Document** semantics: how multiple photos (e.g., front & back of an ID, 3-page bill) relate to one Document, page ordering, and whether search matches per-document or per-page.
- User correction lifecycle: keeping original AI output vs user-edited fields, manual tags/notes, and preventing re-extraction from clobbering edits.
- Update `CONTEXT.md` inline with any newly crystallized domain terms.
