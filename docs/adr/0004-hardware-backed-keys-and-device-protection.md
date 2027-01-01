---
status: proposed
---

# Hardware-backed keys, Class C iOS protection, and portable encrypted export

Encrypt SQLite and Photo blobs with random 256-bit Data Encryption Keys (DEKs) wrapped by hardware-backed platform keystores (**Android Keystore** with StrongBox fallback to TEE; **iOS Keychain / Secure Enclave** with `ThisDeviceOnly`), paired with biometric app lock and a user-passphrase-encrypted `.docvault` export archive (`VACUUM INTO` / `sqlcipher_export()` + re-encrypted media + `manifest.json`, derived via **Argon2id** `m=19 MiB, t=2, p=1` or **scrypt** `N=2^17, r=8, p=1`). Never send user Documents or extracted PII text to **Gemini API Free Tier** endpoints.

## Considered Options

- **Derive DB/media keys directly from a 4–6 digit PIN:** Rejected. Insufficient entropy; trivial to brute force offline.
- **Allow OS cloud backup / Android D2D transfer of the live Vault:** Rejected. Hardware-backed Keystore/Keychain keys do not transfer across devices, leaving restored encrypted files permanently unreadable; Android Auto Backup also caps silently at 25 MB.
- **iOS `NSFileProtectionComplete` (Class A) on Vault files:** Rejected for default DB/media storage. Class A purges decryption keys ~10 s after lock, causing cold-launched `BGProcessingTask` jobs to fail when the screen is locked.
- **Free-tier Gemini API for extraction:** Rejected. Google's Unpaid Services terms permit product improvement training and human review outside EEA/CH/UK, which is unacceptable for IDs, prescriptions, and personal records.

## Consequences

- iOS sets `NSFileProtectionCompleteUntilFirstUserAuthentication` (Class C) on the encrypted Vault DB and `media/*.enc` blobs (plus `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` for background-accessible DEKs), relying on app-layer SQLCipher/AES-256-GCM encryption for defense in depth while allowing `BGProcessingTask` execution while locked. Short-lived viewer temp files (if required by a PDF component) still use Class A and are purged on unmount/background.
- Android must declare `android:dataExtractionRules` excluding `root`, `file`, `database`, `sharedpref`, and `external` under **both** `<cloud-backup>` and `<device-transfer>` (API 31+).
- Because keys are `ThisDeviceOnly` and OS backups are excluded, a lost or wiped device causes permanent data loss unless the user creates a `.docvault` export archive; export **must** ship before general consumer launch.
- Android applies `FLAG_SECURE` to block screenshots/recents leakage; iOS has no global `FLAG_SECURE` equivalent for static images, so it uses an App Switcher privacy blur/shield overlay on scene deactivation.
