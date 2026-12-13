# ARTSS DJ CREATOR — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants

1. **Default-Deny Baseline**: Every path outside `/users/{userId}`, `/studioSessions/{sessionId}`, and `/drumPresets/{presetId}` is unconditionally denied (`allow read, write: if false`).
2. **Verified Identity Gate**: Every write operation requires an authenticated user with a verified email (`request.auth != null && request.auth.token.email_verified == true`).
3. **Strict Owner Isolation**:
   - `/users/{userId}`: Only `request.auth.uid == userId` may `get`, `create`, `update`, or `delete`. Blanket `list` is forbidden (`allow list: if false`).
   - `/studioSessions/{sessionId}` and `/drumPresets/{presetId}`: `get`, `list`, `update`, and `delete` strictly require `resource.data.ownerId == request.auth.uid`. `create` strictly requires `request.resource.data.ownerId == request.auth.uid`.
4. **Immutable Ownership & Temporal Integrity**: `uid`, `ownerId`, and `createdAt` can never change after creation. On `create`, `createdAt == request.time && updatedAt == request.time`. On `update`, `updatedAt == request.time`.
5. **Path ID & Payload Bounds**: All document IDs must match `^[a-zA-Z0-9_\-]+$` with length `<= 128`. Every string field has explicit min/max length bounds; every lane array is bounded `size() >= 1 && size() <= 64` with first-element numeric type verification.
6. **Zero Shadow Fields**: Create checks enforce both `keys().hasAll(...)` and `keys().hasOnly(...)`. Update checks enforce `affectedKeys().hasOnly(...)` inside named action branches AND re-validate the entire resulting document via `isValid[Entity](incoming())`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)

1. **Unauthenticated Read/Write**: Reading `/studioSessions/sess-1` with `auth = null`.
2. **Unverified Email Write**: Creating `/studioSessions/sess-1` when `auth.token.email_verified == false`.
3. **Identity Spoofing on Create**: User `alice` creating `/studioSessions/sess-2` with `ownerId: "bob"`.
4. **Shadow Field Injection on Create**: Creating `/users/alice` with an extra ghost field `{ "isAdmin": true }`.
5. **Cross-Tenant Profile Read (PII/Privacy Leak)**: User `alice` calling `get` on `/users/bob`.
6. **Blanket User Enumeration**: User `alice` calling `list` on `/users`.
7. **Unscoped Session List Scraping**: User `alice` calling `list` on `/studioSessions` without matching `ownerId == 'alice'` (or attempting to read `bob`'s doc).
8. **Ownership Hijack on Update**: User `alice` updating `/studioSessions/sess-1` to change `ownerId` to `"bob"`.
9. **Immortal Timestamp Tampering**: User `alice` updating `/studioSessions/sess-1` and modifying `createdAt`.
10. **Client-Forged Timestamp on Create**: Creating `/drumPresets/pre-1` with a backdated client timestamp instead of `request.time`.
11. **Resource Exhaustion / Oversized String & Array Poisoning**: Creating `/drumPresets/pre-2` with a 500-char `name` or a 200-element `lane0` array, or invalid element type `lane0: ["evil"]`.
12. **Path ID Poisoning**: Creating `/studioSessions/bad..id$with%junk` or an ID exceeding 128 characters.
