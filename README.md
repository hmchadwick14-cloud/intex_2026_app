# SRCA Field App

Offline-first staff reporting for Solomon Rise & Care Association. This repository contains a lightweight mobile PWA and an Express/Knex API that uses the **existing SRCA PostgreSQL database**. Work is on `yujin-field-app`; nothing has been pushed, merged, deployed, or applied to the team database.

The original prototype's simple navigation, IndexedDB concept, GPS capture and image resizing have been extended into real workflows. Demo authentication, production-looking sample assignments, and fake conflicts were removed. Existing prototype IndexedDB data (`srca-field`) is left untouched; it is not silently imported because its staff ownership and authenticity cannot be established.

## Run locally

Requires Node.js 22+ and npm. PowerShell:

```powershell
npm.cmd ci
Copy-Item .env.example .env
npm.cmd start
```

Open **http://localhost:8081/index.html**. Without database settings the real app shell runs, but sign-in returns an explicit configuration error. There is no demo login in the application.

### Existing local `srca` database: enter the password without saving it

The local ignored `.env` can hold `PGHOST=localhost`, `PGPORT=5432`, `PGDATABASE=srca`, and `PGUSER=postgres`. Keep the PostgreSQL password out of this file if using the masked launcher:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-local.ps1 -InspectOnly
```

Enter the PostgreSQL password **only at the masked terminal prompt**. It is passed to the child Node process through its environment; it is not written to disk, shell history, application logs, or the inspection report. Environment variables still exist in process memory; this is not a defense against an administrator of the computer. The execution-policy flag applies only to this one PowerShell process, not the machine's permanent policy.

The inspector connects to the existing database inside a read-only transaction. It writes schema metadata and aggregate staff-role/hash-format compatibility counts to ignored `.local/database-inspection.json`. No passwords, hashes, MFA secrets, staff names or emails are exported. It never applies migrations. Missing required tables/columns stop the launcher before starting the app.

Once compatibility is confirmed, stop the old app with Ctrl+C in its own terminal, then start with the same masked prompt:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-local.ps1
```

Use your **staff email and staff account password**, not the PostgreSQL `postgres` credentials, on the browser's login screen. Existing staff accounts and password hashes are reused. If MFA is enrolled, the existing website's `MFA_ENCRYPTION_KEY` is also required; do not replace it with a newly generated key or disable MFA.

To enable the API, the database teammate must review [the proposed migration](migrations/004_field_app.sql), back up the existing database, test the migration in staging, and apply it through the team's migration process. Startup never runs migrations or creates a database. Then configure `.env` with the same SRCA database, an independently generated strong `SESSION_SECRET`, `APP_ORIGIN`, permitted `FIELD_ROLES`, and the **existing** `MFA_ENCRYPTION_KEY`. `.env` and dependencies are ignored by Git. Never copy credentials into source code or commit them.

Use an active existing staff account; this app does not provision accounts or enroll MFA. Its password verification is compatible with the website's `scrypt$salt$hash` format. Enrolled MFA factors are always verified with replay prevention. Production refuses non-enrolled staff; development permits the existing non-enrolled test accounts but does not bypass an enrolled factor. The website's checked-in main login currently omits the MFA route despite having MFA service files; that separate issue must be fixed by its owner before production.

## Architecture and files

| Area | Implementation |
| --- | --- |
| Mobile UI | `index.html`, `assets/app.css`, `client/app.js`; plain ES modules, no UI framework or external font |
| Offline vault | `client/storage.js`; IndexedDB, AES-GCM, PBKDF2-derived device key, encrypted photo blobs |
| Sync | `client/sync.js`; persistent operation UUIDs, foreground retries, Web Locks, exponential backoff |
| Media | `client/photos.js`; resize to at most 1280 px and 200 KB, strip metadata via canvas; server validates and re-encodes JPEG |
| Authentication | `server/auth.js`, `server/index.js`; scrypt, existing encrypted TOTP factors, PostgreSQL sessions and rate limits, CSRF/origin checks |
| Persistence | `server/entries.js`; shared tables, transactions, immutable operation receipts, versions and conflict history |
| Shared validation | `shared/validation.js`; coordinates, dates, metrics, identifiers and per-person consent |
| PWA | `manifest.json`, `sw.js`, SVG/PNG icons; scoped shell cache, no API caching |
| Integration | [docs/INTEGRATION.md](docs/INTEGRATION.md); verified schema, admin and impact dependencies |
| Verification | [docs/VALIDATION.md](docs/VALIDATION.md); actual results and remaining acceptance tests |

The website reference inspected was commit `698241658835b9d861741c533154b5d4b7419b78` from [the team's website repository](https://github.com/hmchadwick14-cloud/intex_2026/tree/698241658835b9d861741c533154b5d4b7419b78). Its read-only checkout is ignored under `.integration/website`; it was not edited. The existing logo, ocean `#0f5b73`, navy `#0b3345`, and system typography are reused. The copied schema under `tests/fixtures` is a structural test reference, not production data.

## Staff workflow

1. Sign in online with an authorized staff email, password and authenticator code when enrolled.
2. Create/unlock a separate device passphrase (10+ characters). Passwords and decryption keys are never persisted. On a shared device, lock/sign out when finished.
3. Synchronize assignments and authorized project/business/pillar options. The latest five server records download initially; use **Download older records** before heading offline. Open an existing assignment online to ensure its saved report is downloaded. Subsequent checks retrieve changed records incrementally.
4. Open a Field Report or New Update. Capture GPS, select metrics, add compressed photos and each person's consent. Save an incomplete draft at any point; required data is enforced on submission.
5. Submit for review. The app first saves the operation on the phone. It then verifies the current server identity, sends the record, uploads each photo, and requests final confirmation. Only then does it show **Received · pending review**.
6. Resolve a conflict by selecting sections from either version, optionally keeping photos from both. Preview before queuing. Metrics are selected, never added. Photo consent stays attached; description and story consent travel together. A stale resolution creates another conflict instead of overwriting newer work.
7. Review feedback appears after synchronization. Rejected reports can be revised; approved reports are locked. **Withdraw publication** requires an online connection and marks publication permission withdrawn on the server.

Local drafts and submitted data are separated by staff ID and encrypted at rest. Offline unlock provides access to previously permitted device data; the server rechecks account activity, role and record access before writes. Browser storage is not guaranteed permanent, and forgotten device passphrases cannot be recovered. Keep the phone protected and synchronize regularly. There is no automatic destructive cleanup.

## Sync, conflicts and photos

New reports keep one UUID. Each edit/resolution gets a distinct operation UUID; retries reuse the **exact saved operation**. Database receipts reject an operation reused with different content. The existing unique `client_entry_uuid` and proposed unique assignment link prevent duplicate reports.

The API locks rows in transactions and compares the submitted base version. Both versions of a conflict are saved in PostgreSQL and the local vault. Old entry snapshots and resolver audit events are retained. Administrators must touch the parent field-entry row in the same transaction when changing child metrics/consent so its version reflects their edits.

Each compressed photo has an immutable UUID. An interrupted photo retries as a whole with a content hash; byte-level resume is **not** implemented. Images use shared PostgreSQL `bytea`, not an Elastic Beanstalk instance's filesystem. This is suitable for a small initial deployment but needs a database-team capacity/backup review; a private S3 adapter can replace it later without changing the client protocol.

Automatic synchronization runs on opening/resuming an unlocked workspace, reconnecting, and a one-minute retry timer. Background Sync asks an available page to synchronize. **Uploading while all app windows are closed or locked is not supported**: the encryption key exists only in the unlocked page. Keep the app open during uploads. Browsers without Web Locks still rely on server idempotency, but simultaneous editing in multiple tabs is discouraged.

## Installation and updates

Use HTTPS in deployment (localhost is allowed for development). Open the app online once; use Android Chrome's Install/Add to Home Screen option or the app's Install button when offered. The manifest uses relative URLs and includes 192 px and 512 px PNG icons. Real-device installation still needs a team test.

The service worker caches only an explicit static shell allowlist. It does not cache authenticated API responses. Updates wait until accepted from Home, preserving in-progress forms and all IndexedDB data. Increment the shell cache version whenever shipping changed shell files. Root deployment is the tested configuration; frontend URLs are relative, but subpath deployment also requires adapting Express mounts and session cookie paths.

## Testing

```powershell
npm.cmd test
npm.cmd run check
npm.cmd run test:browser
```

The browser suite uses installed Google Chrome, a mobile viewport, and an isolated synthetic PGlite PostgreSQL engine on port 8082. It runs the actual API/password/session code with a test-only memory session store. It never connects to the team database. The normal server uses PostgreSQL session storage. Test account credentials exist only in test fixtures.

If a restricted runner blocks Node child processes, use:

```powershell
node --test --test-isolation=none tests/core.test.js tests/storage.test.js tests/api.test.js
```

Browser output goes to ignored `test-results/`. See the validation document for Lighthouse reproduction and the distinction between the isolated 10-entry test and the still-unperformed real admin acceptance test.

## Deployment and integration status

See [the deployment handoff](docs/INTEGRATION.md#deployment-handoff). No AWS resources have been created. Production needs a reviewed migration, existing enrolled staff accounts, shared PostgreSQL, HTTPS/proxy configuration, verified database TLS, approved privacy/retention policy, and the admin changes listed in that handoff. The Field App API should be hosted behind the team's existing domain/path or an approved separate Beanstalk service using the **same database**.

The Field App is not production-ready until the team completes those dependencies. Facebook login is not implemented. Public business-metric aggregation and as-of dates are absent from the inspected impact service. Admin photo rendering/review must be wired by the website owner. The official acceptance test must be repeated in that integrated environment on a real phone.

## Troubleshooting

- **Database not configured / service unavailable:** inspect `.env`, migration state, database network/TLS access and the team's secrets configuration. The app intentionally does not expose SQL errors or secrets to users.
- **Sign-in fails:** verify active account, exact staff role allowlist, scrypt hash format and TOTP enrollment/key. No fallback bypass is provided.
- **No projects or businesses:** staff must have an assigned project task or a `field worker` contact relationship. Businesses require `business_contact` authorization and a pillar.
- **GPS unavailable:** enable permission, retry outdoors, or enter verified coordinates. Save an incomplete draft if location cannot be established.
- **Queued/failed report:** retain the device data, sign into the same account and select Sync Now. A report with an incomplete prior photo upload is locked until that upload finishes.
- **Storage failure:** free device space and retry saving. Do not clear site data while reports are unsynchronized.
- **Older prototype records:** the original database remains on the device; there is no automatic ownership assignment/import. Ask the team to review any manual recovery.

## AI assistance and team review

Codex assisted with repository inspection, architecture, UI implementation, code generation, debugging, synthetic test creation/execution, and documentation. The team must review generated code, approve schema/storage/security decisions, supply real integration configuration, and perform staging, real-device, accessibility and production acceptance tests. Automated results documented here are actual local test runs; they do not represent team approval or deployment.
