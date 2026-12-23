# Firestore Security Specification — Market Radar Persistent Learning & Cloud Workspace

## 1. Data Invariants
1. Every document under `/users/{userId}` and its subcollections (`modelMemories`, `trainingRuns`, `settings`, `chartDrawings`, `journalEntries`) is strictly isolated to the authenticated, email-verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`).
2. All subcollection documents require the parent `/users/{userId}` document to exist (Master Gate).
3. All document IDs (`userId`, `symbolId`, `runId`, `scopeId`, `entryId`) must pass strict regex & length validation:
   - `userId`, `runId`, `entryId`: `^[a-zA-Z0-9_\-]+$` (`1..128` chars)
   - `symbolId`: `^[A-Z0-9]{3,16}$` and must equal `incoming().symbol`
   - `prefId` under `settings`: must equal `'preferences'`
   - `scopeId` under `chartDrawings`: `^[A-Z0-9]{3,16}__[a-z0-9]{2,8}$` (`<= 32` chars) and must equal `incoming().scopeKey`
4. All creation and update timestamps must equal `request.time`; `createdAt`, `uid`, `ownerId`, `symbol`, `scopeKey`, `timeframe`, `entryId`, and original signal parameters (`signalTimeSec`, `entryPrice`, `invalidationLevel`) are strictly immutable after creation.
5. `trainingRuns` documents are terminal (`status == 'COMPLETED'`) and strictly immutable (`allow update: if false`).
6. `journalEntries` updates may only mutate outcome resolution fields (`outcomeStatus`, `netR`, `mfeR`, `maeR`, `updatedAt`).
7. No shadow fields, unbounded arrays (`trainedTimeframes <= 5`, `symbols <= 12`, `drawings <= 60`, `multiYearMl.weights == 12`), oversized strings, or native map overflows (`qTable <= 140`, `visits <= 140`) are permitted.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: Reading or writing `/users/u1/modelMemories/XAUUSD` or `/users/u1/settings/preferences` with `auth == null`.
2. **Unverified Email Spoof**: Writing with `auth.uid == 'u1'` and `auth.token.email_verified == false`.
3. **Cross-Tenant Read/List**: User `u2` attempting `get` or `list` on `/users/u1/journalEntries` or `/users/u1/chartDrawings`.
4. **Identity Spoofing on Create**: User `u1` creating `/users/u1/settings/preferences` with `ownerId: 'u2'`.
5. **Shadow / Ghost Field Injection**: Creating or updating `RlModelMemory` or `UserPreferences` with an extra key `isAdmin: true` or `role: 'admin'`.
6. **Orphaned Subcollection Write**: Creating `/users/u1/chartDrawings/XAUUSD__1h` before parent `/users/u1` exists.
7. **Path ID Poisoning**: Creating a document under `settings/hacked` (not `'preferences'`), or `chartDrawings/../admin`.
8. **Scope / Symbol Mismatch**: Writing to `/users/u1/chartDrawings/XAUUSD__1h` with `scopeKey: 'BTCUSDT__4h'`.
9. **Client-Forged Timestamp**: Setting `createdAt` or `updatedAt` to a past/future client timestamp instead of `request.time`.
10. **Immutable Field Tampering**: Updating `entryPrice`, `symbol`, or `createdAt` on an existing `journalEntries/{entryId}` document.
11. **Terminal Run Mutation**: Attempting `update` on an existing `/users/u1/trainingRuns/{runId}` document.
12. **Array / Map Resource Exhaustion**: Sending `multiYearMl.weights` with 50 elements, `drawings` with 200 items, `symbols` with 30 items, or `supportingSummary` exceeding 240 chars.
