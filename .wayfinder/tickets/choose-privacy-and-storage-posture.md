---
id: choose-privacy-and-storage-posture
title: Choose privacy and storage posture for the vault
type: grilling
status: open
assignee: ""
blocked_by: []
labels: [wayfinder:grilling]
---

## Question

Where should a user's **Vault** (original **Photos**, extracted records, and search indexes) live, and what trust guarantees apply to **Sensitive Documents** (IDs, prescriptions, bank statements, passports)?

Evaluate the core options:
- **Local-first (on-device vault, no cloud DB)**: Photos and search DB stay on the phone; optional future encrypted backup (e.g., user's Google Drive / iCloud) or export.
- **Local-first + transient cloud extraction**: Same local vault, with explicit user consent when a photo is sent to a zero-training cloud API for extraction and immediately discarded server-side.
- **Cloud-synced account from day one**: Auth + cloud object storage + cloud DB/search for cross-device sync and device-loss protection.

Clarify: device-loss tolerance, multi-device need, user trust/liability for ID storage, and ongoing storage/egress cost posture.
