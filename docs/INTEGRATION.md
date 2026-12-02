# SRCA team integration handoff

## Verified source and architecture decision

Reference: website commit `698241658835b9d861741c533154b5d4b7419b78`, inspected 2026-12-02. Files inspected: `srca_test_schema.sql`, migrations 001–003, `index.js`, `services/auth.js`, `services/mfa.js`, `services/impactService.js`, admin routes, CSS and brand assets. No website files were modified.

The repository's current README says field reports are database-connected, but the inspected `routes/adminSubmissionRoutes.js` contains inquiry/application endpoints, not the needed field synchronization, photo, or conflict APIs. Do not infer route availability from the README. The main login verifies passwords but does not invoke the existing MFA routes. The Field App therefore includes a separate small API, using existing accounts and database tables, and enforces MFA for enrolled accounts rather than inheriting that omission.

## Verified database mapping

| Field App concept | Existing source |
| --- | --- |
| Staff identity | `user_account.accountid`, active account flag; `staff_user.userid`, `staffrole`, `mfa_enabled` |
| Password | `user_account.passwordhash`, website scrypt encoding |
| MFA | `staff_mfa_factor`, AES-GCM format/AAD from website MFA service, replay step |
| Assignment | `task.taskid`, `field_project_id`, `taskname`, `taskduedate`, `taskworkerid`, `taskstatus` |
| Instructions | `task_item.item_text`, ordered by `sort_order` |
| Authorized projects | Assigned task or `project_contact.relationship_type='field worker'` |
| Authorized businesses | `business_contact.relationship_type='field worker'` |
| Project/pillar | `field_project.project_id → project.project_id → pillar.pillarid` |
| Field submission | `field_entry`, unique `client_entry_uuid`, existing pending/approved/rejected values |
| Metrics | `field_entry_metric`; exact `people served` for current impact compatibility; `employees`, `hours`, `monthly revenue`, revenue currency `SBD` |
| Media and consent | Existing `field_entry_photo`, `field_entry_photo_consent`, `field_entry_story_consent` |
| Review feedback | `reviewfeedback`, `reviewedbyuserid`, `reviewedat` |
| Audit | Existing `audit_log` |

“Saved Offline”, “Waiting for sync”, “Uploading”, and “Conflict” are device workflow states, not new values written into the existing review enum. The UI says “Field Report”; SQL retains `task` terminology. Assigned-report status is derived from the linked entry when present; field workers do not directly rewrite `taskstatus`.

## Proposed migration — approval required before applying

`migrations/004_field_app.sql` is additive except that `field_entry.field_project_id` becomes nullable under a new exactly-one-project-or-business constraint. Existing project rows remain valid. Review the migration number with the database owner before integrating it.

It adds:

- A real business FK and exactly-one-subject check; business IDs are never stuffed into `field_project_id`.
- A unique assignment link, parent-row versions/timestamps and upload-completion state.
- Immutable photo UUID/hash, compressed shared image bytes, and withdrawal state on the existing photo table.
- Consent giver, child/guardian/publication/withdrawal fields on the existing consent tables. Existing unknown consent defaults to not publishable.
- Expected-photo manifests, immutable operation receipts, conflict snapshots and revision history. Snapshots are historical evidence, not competing live entry tables.
- Shared session and login-throttle tables.
- A publication trigger preventing approval before uploads complete and blocking public use without the required consent.

It does not delete existing data, create a duplicate production database, grant new database permissions, or run automatically. Stage it against a copy of the latest real schema, inspect existing constraints/data, and coordinate backups/rollback. Do not blindly run it twice. Earlier entries/photos with null client UUIDs are preserved; team-approved UUID backfills are needed before editing those entries in the app. Existing reports are not automatically assigned to tasks because that association cannot be inferred safely.

Business contacts with null pillars must be corrected by the data owner before submission. Confirm `FIELD_ROLES` values with real staff records; the default is the exact role `field worker`.

## API contract

All routes are under `/api/field`. Use same-origin credentials. Fetch `/session` for a CSRF token before login. All mutations require the configured exact `Origin` and `X-CSRF-Token`. Responses are JSON except protected JPEG reads. There is no permissive CORS configuration.

| Method/path | Purpose |
| --- | --- |
| GET `/session` | Anonymous session CSRF bootstrap |
| POST `/login` | `{email,password,code}`; actual existing staff identity and TOTP |
| POST `/logout` | Destroy server session |
| GET `/me` | Revalidate account/role/MFA; returns worker and CSRF |
| GET `/reference` | Authorized projects, businesses and their pillars |
| GET `/reports?after=ID` | Assigned reports and instructions; ascending pages of 50 |
| GET `/entries?after=ID&since=ISO` | Authorized entries; descending pages of 5, optional incremental timestamp |
| GET `/entries/:id` | Full authorized report for opening an older assignment |
| POST `/sync` | `{operationId,entry,resolutionId?}`; accepted receipt or persisted conflict |
| PUT `/entries/:id/photos/:uuid` | JPEG bytes; immutable photo retry identifier |
| POST `/entries/:id/complete` | `{version}`; checks all expected photos and confirms full receipt |
| GET `/photos/:uuid` | Authenticated worker photo read; no public caching |
| POST `/entries/:id/withdraw` | Withdraw public permission for the entry and all its consent items |

The submitted entry shape is defined by `submission()` in `client/app.js` and `validateEntry()` in `shared/validation.js`. Unknown approval/identity properties are never mapped to SQL. Server-side project/business/assignment authorization and pillar matching are mandatory. A worker can edit their own general entry or the entry of an assignment currently assigned to them; the schema currently supports one assigned worker, not a many-worker assignment. Reassignment is covered by the two-worker service test.

Receipt lookup verifies actor and payload hash. New content requires a new operation UUID. A conflict contains `mine`, `theirs`, version and author information; resolve by submitting another operation with its `resolutionId` and the latest base version. Approved entries cannot be edited through `/sync`. Incomplete uploads must finish before another edit; there is no administrative abandoned-upload recovery UI yet.

## Work required in the separate admin repository

The following changes require the website owner's implementation/approval; none were made here:

1. Ensure assignment creation/reassignment writes real `task` and `task_item` rows, with valid staff ownership and due dates. General-report access uses contact relationships.
2. Query `field_entry` with both project and business joins. Filter or label `upload_complete=false` as waiting for photos. Only complete submissions are eligible for approval; the migration guard enforces this.
3. Render metrics, story consent, photo consent and review feedback from existing child tables plus the new consent fields. Reviewers must see all relevant subjects and guardian/publication/withdrawal choices.
4. Add an **admin-authorized media route** reading `image_data` or a future private object store. The Field App photo endpoint intentionally permits only authorized field workers; do not expose it publicly or weaken it to make admin rendering work. Its `storagepath` is a route on the Field App origin, not an instance-local filename.
5. Approval/rejection must be an authorized transaction setting existing review fields and audit records. Publication is a separate deliberate action; never simply make every approved entry public. Respect withdrawn photos/consent. Never publish consent giver names.
6. When editing metrics, photo selections or consent, lock/touch the parent field entry in the same transaction, save a revision snapshot, and let the version trigger increment it. The trigger sees parent changes, not arbitrary child-table edits by external code. This is necessary for cross-app conflict correctness.
7. Retain pending uploads during reassignment and provide a coordinator recovery process for abandoned uploads. Do not delete expected photos to force completion.
8. Restore/verify the website's MFA route integration. Do not weaken Field App MFA to match an insecure login path.

Field entries land in the shared database's pending workflow now; **their visible appearance and media review in the team's actual admin site have not been verified**.

## Public impact compatibility

The inspected impact service joins field entries → field projects → projects → pillars; filters `reviewstatus='approved'`, `is_public=true`, published project status; and totals `LOWER(metrictype)='people served'`. The new app uses that exact metric name and never self-approves or publishes. Pending, private and duplicate-retry reports cannot contribute through that service.

That service has no business aggregation or as-of date. The website owner must add correct business joins and define aggregation semantics for employees, hours and monthly revenue (these are often snapshots, not additive totals), plus as-of dates based on approved data. Public photo/story routes must apply consent and withdrawal rules, and the impact map must use only approved/public data. No public calculation code was modified here.

## Deployment handoff

- Use the existing PostgreSQL database and infrastructure plan. The default host is loopback for local development; Beanstalk sets `HOST=0.0.0.0`, `PORT`, `NODE_ENV=production`, and the real HTTPS `APP_ORIGIN`.
- Inject database credentials/session secret/MFA key through the team's Secrets Manager → Beanstalk environment configuration. Keep the same MFA encryption key as the website. Use separate least-privilege application credentials, with required table/sequence access only.
- Provide `PGSSL_CA_FILE` with a trusted RDS CA bundle; verification is mandatory in production. Configure the exact trusted proxy hop count; never trust arbitrary forwarded headers. Secure HttpOnly SameSite cookies and HTTPS redirection are implemented.
- Shared PostgreSQL sessions, throttle rows and image bytes survive instance replacement and work across instances. Review image retention, database backup size and migration to private S3 when needed. No instance-local production uploads or in-memory production sessions.
- Same-origin hosting avoids credentialed CORS. Root deployment is tested. A `/field/` reverse-proxy mount requires corresponding Express static/API mounts and cookie-path changes; do not assume it is already tested.
- Infrastructure owner must verify load balancing across Availability Zones, custom DNS/certificate, HTTP→HTTPS, database security groups and VPC CIDR outside `10.10.0.0/16`. No AWS change was performed.
- Produce a cost estimate using the actual existing instance classes, region, RDS storage/backups, image volume and data transfer. A credible monthly number cannot be supplied from this repository alone; no extra resources are authorized.
- Add an approved retention/privacy policy and operational monitoring without logging passwords, beneficiary details, consent names, or full request bodies. The included privacy page is a behavior notice pending team policy.
- After review, open/merge the required feature-branch PR through the team's workflow. This branch is local and uncommitted; no push or merge has been performed.

## Known limits and remaining acceptance

No real SRCA database, enrolled real staff identity, production admin UI, public map, AWS environment or Android installation was exercised. Photo retries are whole-file, not byte-resumable. Closed/locked-app background uploads are unavailable. Local passphrase recovery and online conflict-history recovery UI are not implemented. The legacy prototype database remains unimported. Test coverage uses isolated synthetic records, including real PostgreSQL execution through PGlite, not the team's RDS database. Complete the real 10-entry airplane-mode → admin-review → approved/public-results test before launch.
