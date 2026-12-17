# Security Specification — APS DIS_ASTER Tesseramento

## 1. Data Invariants
1. **Strict Authentication & Verification**: Reading/listing `/soci/{socioId}` requires an authenticated personal Google user with `request.auth.token.email_verified == true` (excluding anonymous and shared-access accounts). Creating a new registration is permitted for verified Google users or alternative-access (`anonymous` / shared `iscrittidisaster@gmail.com`) sessions. Unauthenticated access is completely denied.
2. **PII Isolation**: Member PII (`cognome`, `nome`, `cf`, `email`, `telefono`) can only be read (`get` / `list`) by verified Admins (`paciu17@gmail.com` or `disastercircolo@gmail.com`) or by the exact verified personal user who owns the record (`resource.data.submittedByUid == request.auth.uid` or matching verified email). Shared-access (`iscrittidisaster@gmail.com`) and anonymous sessions are blocked from reading/listing any `/soci` documents, and non-admins cannot persist `iscrittidisaster@gmail.com` into the `email` field. Blanket `list` queries are forbidden.
3. **Immutable Ownership & Timestamps**: `submittedByUid` must equal `request.auth.uid` on creation and cannot be changed on update. `createdAt` and `updatedAt` must equal `request.time` on creation; `createdAt` is immutable on update and `updatedAt` must equal `request.time` on update.
4. **Strict Schema & Bounds**: Unknown/shadow fields are rejected via `keys().hasAll(...) && keys().hasOnly(...)` on create and `affectedKeys().hasOnly(...)` on update. Every string has explicit `.size()` bounds, `cf` matches the 16-character Italian Codice Fiscale regex, `accettoStatuto == true`, `accettoPrivacy == true`, and consent fields use strict allowlists.
5. **Path Hardening**: All single-document operations validate `isValidId(socioId)` (`^[a-zA-Z0-9_-]+$`, `<= 128` chars).

## 2. The "Dirty Dozen" Attack Payloads (All Must Return `PERMISSION_DENIED`)
1. **Unauthenticated Read/Create**: Request with `auth = null` attempting `get`, `list`, or `create` on `/soci/doc1`.
2. **Unverified Email Spoof**: Authenticated user with `email: "paciu17@gmail.com"` and `email_verified: false` attempting `list` on `/soci`.
3. **Cross-User PII Read**: Regular verified user `uid-A` attempting `get` on `/soci/doc-owned-by-uid-B`.
4. **Blanket List Query**: Regular verified user `uid-A` issuing `collection('soci')` without `where('submittedByUid', '==', 'uid-A')`.
5. **Identity Spoofing on Create**: User `uid-A` creating `/soci/doc1` with `submittedByUid: "uid-B"`.
6. **Shadow / Ghost Field Injection**: User `uid-A` creating `/soci/doc1` with valid fields plus `"isAdmin": true`.
7. **Resource Exhaustion / Oversized String**: Create payload with `cognome` of 5,000 characters.
8. **Malformed Path ID**: Create or get at `/soci/bad.id$with*chars` or ID > 128 chars.
9. **Invalid Codice Fiscale**: Create payload with `cf: "INVALID"` (not 16-char CF format).
10. **Forced Missing Consent**: Create payload with `accettoStatuto: false` or `accettoPrivacy: false`.
11. **Client-Forged Timestamp**: Create payload with `createdAt` set to a past client timestamp instead of `request.time`.
12. **Unauthorized Update / Delete**: Non-admin user `uid-A` attempting `update` or `delete` on their own or another user's `/soci/doc1`, or admin attempting to mutate `createdAt` or `submittedByUid`.
