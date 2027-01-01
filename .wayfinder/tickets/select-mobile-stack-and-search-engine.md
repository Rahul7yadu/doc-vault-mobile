---
id: select-mobile-stack-and-search-engine
title: Select mobile framework and hybrid search engine
type: grilling
status: open
assignee: ""
blocked_by: [survey-on-device-llm-and-search-stack, choose-privacy-and-storage-posture, define-document-data-model-and-taxonomy]
labels: [wayfinder:grilling]
---

## Question

Pick the cross-platform mobile framework and hybrid search implementation that best match the chosen privacy/storage posture and document data model.

Decide:
- **Mobile framework**: React Native (Expo) vs Flutter — camera capture, share-sheet import, background work, ecosystem fit.
- **Database & search**: FTS5/BM25 keyword search + structured SQL filters + vector similarity (e.g., `sqlite-vec` / `pgvector` / local store) and rank fusion approach (e.g., RRF or weighted merge).
- **Embeddings**: on-device embedding model vs cheap cloud embedding API, re-embedding rules when user edits fields, and multilingual query handling.
