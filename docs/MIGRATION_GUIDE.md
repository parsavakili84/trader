# Migration Guide: Legacy `global_aat_v1` to Isolated Per-Account Storage

## Background

Earlier versions of AAT stored a single shared portfolio under `users/global_aat_v1/aat/*`. As part of the remediation, shared global user access is permanently disabled and every user's AAT state is stored under `users/aat_${sha256(accountId).slice(0, 32)}/aat/*`.

## Non-Destructive Migration Procedure

Legacy `global_aat_v1` data is **never deleted or overwritten** automatically. An authenticated administrator can copy the legacy snapshot into a specific target user's isolated namespace:

1. Authenticate as an admin user (`role: "admin"`).
2. Identify the target user's `userId` (from the admin users list).
3. Invoke the admin migration endpoint:

```bash
curl -X POST https://<your-host>/api/v1/admin/migrate-legacy \
  -H "Content-Type: application/json" \
  -H "Cookie: <admin-session-cookie>" \
  -d '{"targetAccountId": "<target-user-id>"}'
```

## Safety Behavior

- If the target account already has an AAT snapshot, the endpoint refuses to overwrite (`migrated: false`).
- If no legacy `global_aat_v1` state exists, the endpoint reports `migrated: false` cleanly.
- On success, the legacy snapshot is copied with a fresh `accountId`, `stateVersion: 1`, and verified `snapshotChecksum`.
- Configure `AAT_SCHEDULER_ACCOUNT_IDS="<target-user-id>"` in Render so scheduled GitHub Actions cycles run against the migrated isolated account.
