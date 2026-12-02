# Validation record — 2026-12-02

Tests below were actually executed locally on Windows, Node.js 24.22.1 and installed Google Chrome. PostgreSQL behavior was exercised using PGlite with the checked-in website schema plus the proposed migration. No team database or AWS environment was used.

## Passed automated tests

`npm.cmd test`: **6 tests passed**, including these assertions:

- HTTP sign-in with existing scrypt format; invalid credentials and non-field roles rejected; session destruction and protected-route checks.
- Exact-origin/CSRF rejection; client-supplied approval/publication/recorded-by fields cannot elevate a submission.
- JPEG validation and repeat upload receipts.
- Required coordinates/date/metrics and photo/story consent validation, including guardian consent.
- Transactional migration execution against the verified reference schema; business entry FK support.
- Stable report/operation IDs: retrying one accepted request does not duplicate it; reusing an operation ID with changed content is rejected.
- Conflicts preserve both versions; stale resolutions produce a new conflict; selected metrics are not added; revisions remain stored.
- Worker reassignment permissions and approved-report write protection.
- Ten reports with photos persist as ten pending/private complete reports and ten photo rows despite repeated requests; completion before photo receipt is rejected.
- Database publication guards reject incomplete approvals and public stories without publication consent.
- Existing AES-GCM TOTP factors accept valid codes and reject replay.
- Encrypted drafts and encrypted photo blobs survive relock, reject wrong passphrases, and remain isolated between staff workspaces.

`npm.cmd run test:browser`: **3 scenarios passed** at 390 × 844:

1. Log in through the real API, create ten entries with synthetic photos while Chrome is offline, reload, unlock, and confirm all ten still exist. Reconnect, deliberately discard a successful `/sync` response, retry and verify exactly ten records/ten photos in the isolated database, all pending/private with uploads complete. No browser runtime errors or horizontal overflow.
2. Save/reopen a draft without GPS, finish it offline, create a competing server version, compare the actual returned conflict, select the other version's people-served metric and retain the local note, preview, submit and confirm the queue clears.
3. Cold-load the login screen with cache disabled, 400 ms network latency, 50,000 bytes/sec download/upload, and 4× CPU slowdown. Main login content was readable within the required five seconds; measured figures below.

Automated axe checks use WCAG 2 A/AA, 2.1 AA and 2.2 AA tags on login, home, assigned reports, photo form, records, synchronization, conflict comparison and merge preview: **zero violations on all eight screens**. Axe marked some color-contrast cases on home, records, photo form and conflict comparison as needing manual review. Automated tests do not establish full WCAG conformance; keyboard, screen reader, low-vision and field-worker usability review remain required.

## Measurements

| Check | Measured result | Scope |
| --- | --- | --- |
| Uncompressed full static shell | Approximately 72 KB | All client JS/CSS, manifest, icons, privacy page and service worker; run `npm.cmd run check` for current exact bytes |
| Cold slow-3G readable content | 2.775 seconds | Local Chrome, 400 ms latency, 50 KB/sec, 4× CPU, cache disabled |
| Cold page transferred resources | 58,700 bytes | Navigation/resource timing up to readable login; excludes later service-worker precache traffic |
| Lighthouse mobile performance | 98/100 | Login, default Lighthouse simulated mobile settings; separate from explicit slow-3G test |
| Lighthouse accessibility | 100/100 | Login only |
| Lighthouse best practices | 100/100 | Login only |
| Lighthouse FCP / LCP | 0.8 s / 1.7 s | Final recorded run, simulated mobile settings |
| Lighthouse page transfer weight | 64,439 bytes | Final recorded login run |
| Dependency audit after patch | 0 known vulnerabilities | npm audit at installation time after upgrading sharp to 0.35.6 |

Static files are shared across screens and below 1 MB. Photo bytes are local or fetched on demand. Real initial API transfer volume, large assignment sets, database latency and all production screen timings still need measurement with representative team data. The first server-record download is bounded to five records; older records are requested explicitly, with incremental updates afterward.

## Reproduce

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run check
npm.cmd run test:browser
```

The browser command launches/stops `tests/browser-server.js` itself. This server refuses to start unless `NODE_ENV=test`; it uses only generated synthetic fixtures. It is not a production demo mode.

For Lighthouse, start the normal local shell in another terminal with `npm.cmd start`, then:

```powershell
$env:CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node node_modules/lighthouse/cli/index.js http://localhost:8081/index.html --output=json --output-path=test-results/lighthouse-login.json --only-categories=performance,accessibility,best-practices --chrome-flags='--headless=new' --quiet
```

Browser tests write screenshots, slow-network timings, axe results and failure traces under ignored `test-results/`. Playwright clears that folder at the start of each run; run Lighthouse afterward if retaining its JSON there. The in-app browser preview host was unavailable; installed Chrome automation and screenshot inspection were successful.

## Failures found and corrected

- Windows restricted execution initially blocked Node's test child processes (`spawn EPERM`). The suite passed with authorized process execution, and the README includes an in-process test-runner alternative.
- An initial browser test caught an assigned-report list that did not repaint when download finished after navigation. The refresh handler now updates that screen; the scenario passed afterward.
- The first dependency audit found high-severity vulnerabilities in sharp's bundled native libraries. Updating to sharp 0.35.6 produced an audit with zero known vulnerabilities.
- A screenshot showed stale network-error text after successful synchronization. The app now replaces it with a confirmed server-check/outstanding-work message.

## Not performed / requires team environment

- The **official airplane-mode test on an actual Android phone with all ten reports visibly present in the real admin site**. Browser offline emulation plus database assertions is a useful precursor, not that acceptance test.
- Live RDS/PostgreSQL credentials, permissions, backups, migrations, multi-instance sessions and load balancer verification.
- Real staff MFA enrollment, recovery processes and Facebook credentials/integration.
- Admin approval/rejection and photo review through the separate website UI.
- Approved/public entries updating the real headline results, business metrics, impact map and as-of dates.
- Android PWA installation, app upgrade on installed devices, camera permission behavior on low-cost phones, and device storage eviction/quota stress.
- Full WCAG 2.2 AA/manual screen-reader evaluation, real staff usability sessions, and all authenticated first-load screens using representative data.
- AWS costs, infrastructure compliance, deployment, push/merge, or a course-required merged PR.

## Implementation-phase handoff

| Phase | Files / delivered work | Remaining dependency |
| --- | --- | --- |
| Foundation | `server/auth.js`, `server/index.js`, UI shell and brand assets; real staff authentication, MFA, dashboard/navigation | Configure existing database/accounts/MFA and approved roles |
| Field reporting | `client/app.js`, `client/photos.js`, shared validation; assignments, metrics, GPS, consent, photos, drafts/review status | Real project/contact assignments and feedback data |
| Offline | `client/storage.js`, manifest, service worker; encrypted persistent vault and app shell | Actual device installation/eviction tests |
| API/sync | `server/entries.js`, `client/sync.js`, proposed migration; transactions, receipts, media persistence/completion | Database team migration/storage approval |
| Conflicts | Version checks/history, comparison/selection/preview, stale-resolution protection | Admin must version its parent rows when editing child data |
| Team integration | `docs/INTEGRATION.md`; schema/API/admin/public/deployment contracts | Website and infrastructure owners implement their handoff items |
| Validation | `tests/`, `scripts/check.js`, this document | Integrated real-phone/admin/public acceptance and manual accessibility |

Run instructions are the same for all phases: `npm.cmd ci`, configure `.env`, `npm.cmd start`. With no configured database, the shell remains runnable and reports the missing connection rather than inventing successful authentication or synchronization.
