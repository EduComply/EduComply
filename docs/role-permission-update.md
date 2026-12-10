# Role and permission update: Phase 1 and Phase 2

Branch `feature/role-permission-update`. This builds on Sprint 1 and does not replace it. The sources were:

- the client feedback summary (reviewed 9 Nov 2026)
- Architecture V2.1 A/B
- ER Diagram v4
- Initial API Design v0.1
- the Figma Admin (343:3), Teacher (314:2), Course Creator (355:3) and Learner (242:5) portals

**Status key**

- **Implemented**: code, migration and tests exist.
- **Policy only**: the authorization rule exists and is tested, but the business module does not.
- **Planned**: not built.

## 1. Repository analysis (before the change)

| Area     | Found                                                                                                                                        | Consequence                                                                |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Auth     | OIDC + PKCE via Keycloak, BFF session in Redis, CSRF, rate limits, audit. `resolveSession` reloads the user from PostgreSQL on every request | Role changes and deactivation already applied to the next request. Kept    |
| Roles    | `LEARNER`, `ADMIN`, `REVIEWER`; one role per user; never taken from the IdP                                                                  | Extended to four roles; REVIEWER kept as legacy                            |
| AUDITOR  | Only in the API design and OpenAPI, never in code or the DB                                                                                  | Removed from the contract; nothing to migrate                              |
| REVIEWER | Read-only admin portal (dashboard, monitoring, reports, audit). Sprint 1 notes say no REVIEWER users exist                                   | Not reassigned automatically (see §9)                                      |
| Users    | Search, detail, audited role change, locked last-admin check; no activate/deactivate                                                         | Added account status management                                            |
| Data     | `role`, `user`, `user_identity`, `audit_event` (append-only trigger)                                                                         | Phase 2 tables added; nothing altered                                      |
| Frontend | Learner portal (Figma 1:2–1:11), admin portal built on the learner shell, `RequireAuth` guard, `useResource`                                 | Teacher and Creator portals added; staff shell restyled from the new Figma |
| Contract | `docs/openapi.yaml` 1.0.0 had course authoring under ADMIN                                                                                   | Updated first, to 1.1.0 (commit `7df02b6`)                                 |

The new Figma frames introduce a white staff sidebar with a role chip. The learner portal keeps its verified gradient sidebar (see §11).

## 2. Role and permission matrix (implemented in `backend/src/modules/access/domain/policies.ts`)

| Capability                                            | ADMIN                 | TEACHER                                     | COURSE_CREATOR                            | LEARNER              |
| ----------------------------------------------------- | --------------------- | ------------------------------------------- | ----------------------------------------- | -------------------- |
| Manage users, roles, account status                   | ✓                     | —                                           | —                                         | —                    |
| Authorize / activate / revoke entitlements            | ✓                     | —                                           | —                                         | —                    |
| View audit log                                        | ✓ (+ legacy REVIEWER) | —                                           | —                                         | —                    |
| Payments, compliance, monitoring review, certificates | policy only           | —                                           | —                                         | —                    |
| Create course                                         | —                     | own, with entitlement                       | own, with entitlement (independent)       | —                    |
| Update course, new version, add module                | —                     | owner + entitlement                         | owner + entitlement                       | —                    |
| Publish                                               | —                     | owner + publish entitlement                 | owner + publish entitlement               | —                    |
| View course                                           | —                     | owner                                       | owner, or delegate with `can_view`        | — (enrolments later) |
| View or edit module content (videos / quizzes)        | —                     | owner + entitlement                         | owner, or delegate in scope with the flag | —                    |
| Submit content for review                             | —                     | —                                           | delegate in scope with `can_submit`       | —                    |
| Review delegated content                              | —                     | owner                                       | — (own courses need no review)            | —                    |
| Grant / update delegation                             | —                     | owner + entitlement                         | — (cannot delegate)                       | —                    |
| Revoke delegation                                     | —                     | owner (always, even without an entitlement) | —                                         | —                    |
| Assign learners                                       | —                     | owner, published, entitlement (policy only) | own courses (policy only)                 | —                    |
| Learner progress and results                          | —                     | own courses (policy only)                   | own courses only; never as a delegate     | own records          |

Every decision also requires an active account and the role at request time.

An out-of-scope course or module returns `404`. An in-scope but forbidden action returns `403`. An Admin gets `404` on course resources: Admins do not author courses (client feedback: "operate separately from course creation").

## 3. Data model (migration `20261205010000`, ER v5 proposal)

```
user 1──< course.owner_id / created_by_id          (owner: TEACHER or COURSE_CREATOR, set by the server)
course 1──< course_version (version_number, UNIQUE(course_id, version_number), ≤1 DRAFT, PUBLISHED immutable)
course_version 1──< module (sequence_order, UNIQUE(version, order))
course 1──< course_creator_permission (ER v4 fields + scope_type, course_version_id, revoked_by_id,
                                       revocation_reason, supersedes_id; partial UNIQUE active grant)
course_creator_permission 1──< creator_permission_module (composite FKs carry course_version_id)
user 1──< access_entitlement (PENDING|ACTIVE|EXPIRED|REVOKED, valid_from, expires_at,
                              source ADMIN_AUTHORIZATION|DEVELOPMENT_FIXTURE; partial UNIQUE open per user)
```

Rules enforced by the database, as a second line behind the use cases:

- CHECK constraints: course code format; `can_view` always true; scope matches the pinned version; revocation fields; publish requires create; `expires_at > valid_from`; status matches its timestamps.
- Triggers:
  - Owner role, and ownership is immutable.
  - Only the owner TEACHER grants; only a COURSE_CREATOR receives a grant.
  - The scoped version must belong to the course.
  - Grants are append-only except for revocation.
  - Published versions are immutable; modules can change only in DRAFT versions.
  - Entitlement transitions are restricted and their terms immutable.
  - Nothing is ever deleted.
- A deferred constraint trigger requires at least one module for SELECTED_MODULES.

**Institutional scope (open decision K1).** This assumes a single institution. No `institution` table or `institution_id` was added, because doing so before the client decides would invent rules. Adding them later is additive: a nullable column, a backfill, and one policy check.

**Certificates (ERD correction for later).** Keep multiple rows per enrolment, with:

- `issue_no`
- `supersedes_id`
- `revoked_at`
- `UNIQUE(enrolment_id, issue_no)`
- a partial `UNIQUE(enrolment_id) WHERE revoked_at IS NULL`

This replaces ER v4's `UK enrollment_id`. Not implemented.

**Content review (later).** Review at video-lesson level, tied to an exact content revision: DRAFT → SUBMITTED → APPROVED / CHANGES_REQUESTED. Editing approved content invalidates the approval. Independent creators skip review. Only the permission rules exist today (`content.submit`, `content.review`).

## 4. Workflows

**Teacher-delegated access.**

1. The Teacher, who owns the course and has an entitlement, searches `/course-creators`. It returns only the name and email of active creators.
2. The Teacher grants either ENTIRE_COURSE (every module of every version, now and later) or SELECTED_MODULES (pinned to one version; new modules and new versions are never added automatically).
3. Updating revokes the old row as `SUPERSEDED` and inserts a new one, so history is never rewritten.
4. Revoking works on the creator's next request.

**Admin-authorized independent access.**

1. The Admin authorizes an entitlement: create (+ publish), either ACTIVE now or PENDING, with optional `valid_from` / `expires_at` and a reason.
2. The Course Creator can then create, manage and publish their own courses without Teacher review. They cannot delegate.

Both mechanisms are independent: revoking one leaves the other intact. This is tested at the policy, use-case and HTTP level.

**Entitlement lifecycle.** PENDING → ACTIVE (Admin activation, or the development fixture) → EXPIRED or REVOKED.

- PENDING can also go straight to REVOKED.
- Effectiveness is recomputed at server time on every request. An ACTIVE row past `expires_at` grants nothing, and its status is set to EXPIRED when a new entitlement is authorized.
- At most one PENDING or ACTIVE entitlement per user.

**Role changes.** Leaving COURSE_CREATOR revokes that user's grants. Leaving TEACHER revokes the grants they issued. Leaving either revokes their open entitlements. All of this happens in the same transaction as the role change and is audited, so re-granting the role restores nothing.

Deactivation revokes nothing: it is reversible, and every policy denies inactive accounts anyway. Identity sync never changes a role or a status.

**Payment boundary.** `activatePending(tx, id, activation)` is the only way a PENDING entitlement becomes ACTIVE. The future payment module adds a `{ kind: 'PAYMENT_VERIFIED', paymentId }` variant and a `PAYMENT_VERIFIED` source.

- No payment tables, foreign keys, prices or checkout exist.
- An Admin authorization is never shown as a payment.

**Development fixture.** `npm run db:dev-entitlement -- --email … [--publish] [--days n] --reason "…"`:

- refuses when `NODE_ENV=production`
- refuses unless the **database itself** is marked `development` or `test` (table `deployment_environment`, migration `20261206000000`). Every database starts as `production`, including the shared Neon database, so the tool cannot write there by accident. The `ae_guard` trigger enforces the same rule for any `DEVELOPMENT_FIXTURE` insert, and the marker row cannot be deleted.
- is not reachable over HTTP
- records source `DEVELOPMENT_FIXTURE`
- is audited

Mark a local or throwaway database with `npm run db:set-environment -- --name development --confirm-host <db host> --reason "…"`. You must retype the host. Shared `*.neon.tech` hosts are refused unless you pass `--allow-shared-host` (use it only for a Neon branch you alone use). The change is audited. On a shared database, authorize access as an Admin instead (§8 step 5).

**Delegation and role changes (concurrency).** Granting or updating a delegation locks the Teacher's and the Course Creator's `user` rows (`FOR SHARE`) and re-reads their roles. A concurrent role change therefore either commits first (and the grant is refused), or waits and then revokes the new grant. In addition, a grant only counts while the course owner still holds TEACHER (`isDelegationEffective`).

## 5. API changes (`docs/openapi.yaml` 1.0.0 → 1.1.0; still `/api/v1`)

**Phase 1:**

- `GET /roles`
- `PATCH /users/{id}/status`
- `GET /users?status=`
- `PATCH /users/{id}/roles` (four roles, `maxItems: 1`)
- `GET /me` (portals and homePath now include teacher and creator)

**Phase 2:**

- `GET /me/permissions`, `GET /me/entitlements`
- `GET /entitlements`, `GET|POST /users/{id}/entitlements`, `POST /entitlements/{id}/activate|revoke`
- `GET /course-creators`
- `GET|POST /courses/{id}/creator-permissions`, `PATCH /creator-permissions/{id}`, `POST /creator-permissions/{id}/revoke`
- `GET /me/creator-permissions`, `GET /me/granted-creator-permissions`
- `GET|POST /courses`, `GET /courses/{id}`, `GET /courses/{id}/versions`, `GET /courses/{id}/versions/{vid}`, `POST /courses/{id}/versions/{vid}/modules`

**Every planned operation** now carries `x-authorization` (its policy) and `x-implementation`.

**Breaking changes, documented:**

- AUDITOR is removed.
- Course authoring moves from ADMIN to course owners.
- `CourseStatus.ACTIVE` becomes `PUBLISHED`.

All three affected only _planned_ operations, so the API stays at v1.

New error codes:

- `LAST_ADMIN`, `SELF_DEACTIVATION`
- `ENTITLEMENT_REQUIRED`, `ENTITLEMENT_EXISTS`, `ENTITLEMENT_NOT_ELIGIBLE`
- `INVALID_TERMS`, `INVALID_STATE`
- `PERMISSION_EXISTS`, `PERMISSION_REVOKED`, `RECIPIENT_NOT_ELIGIBLE`, `INVALID_SCOPE`
- `VERSION_NOT_EDITABLE`, `COURSE_CODE_TAKEN`
- `INTEGRITY_RULE` (409, from a DB CHECK constraint or trigger)

Audit actions added:

- `user.activated`, `user.deactivated`
- `entitlement.granted|activated|revoked|expired`
- `course.created`, `module.created`
- `creator_permission.granted|updated|revoked`
- `authz.denied` (a denied state-changing attempt, written outside the rolled-back transaction)

## 6. Migrations, rollback and recovery

| Migration                                     | Kind                  | Notes                                                                                                                                         |
| --------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261205000000_four_role_model`              | data only, idempotent | Adds TEACHER and COURSE_CREATOR rows and refreshes descriptions. Never touches users. REVIEWER is kept                                        |
| `20261205010000_course_access_foundation`     | additive DDL          | New enums, tables, indexes, constraints and triggers only                                                                                     |
| `20261206000000_deployment_environment_guard` | additive DDL          | Single-row `deployment_environment` marker (default `production`); `ae_guard` refuses `DEVELOPMENT_FIXTURE` unless it is `development`/`test` |

**Apply:**

```
npm run db:migrate:deploy
npm run db:seed
npm run db:legacy-roles
```

Take a Neon branch or backup first. Never run `migrate reset` against Neon.

**Rollback (recovery only):** `docs/runbooks/rollback-role-permission-update.sql`. It aborts if any course or entitlement exists, or if any user holds TEACHER or COURSE_CREATOR. After it succeeds:

1. Run `DELETE FROM _prisma_migrations WHERE migration_name IN ('20261205000000_four_role_model','20261205010000_course_access_foundation','20261206000000_deployment_environment_guard');`
2. Deploy the previous build.

If Phase 2 data must be kept, restore from the Neon branch instead.

**Next migration:** when you author it with `prisma migrate dev --create-only`, keep the hand-written objects (partial indexes, CHECK constraints, triggers). Delete any generated `DROP` of them before committing.

## 7. Security controls (verified where §10 says so)

- **Authorization** is enforced on the backend for every route, deny by default, in central policies. The frontend guards only decide what is shown.
- **Ownership** is always taken from the session. Request bodies are strict, so `ownerId` is rejected with 400.
- **Scope filters** are applied in queries: owned courses, the creator's own grants, own entitlements.
- **Revocation** applies on the next request: every request reloads the role and active flag, and every policy check reloads the entitlement and grants from PostgreSQL. Nothing about permissions is cached in Redis or in the session.
- **Last active Admin** is protected against demotion and deactivation by `SELECT … FOR UPDATE` on the admin rows. This covers the API and the `db:grant-role` CLI.
- **Row locks** serialise permission and entitlement changes, with unique indexes as the final guarantee. Every change and its audit event share one transaction.
- **Existing controls** are kept: CSRF on all unsafe methods, the existing rate limits, and no tokens in the browser.

## 8. How to verify the four roles locally

1. Run `npm run dev:deps`, `npm run db:migrate:deploy`, `npm run db:seed`, then `npm run dev`.
2. Create test identities, one per person, with `npm run kc:user -- create --username …`.
3. Sign each one in once.
4. Grant roles:
   ```
   npm run db:grant-role -- --email admin1@educomply.test --role ADMIN --reason "local admin"
   npm run db:grant-role -- --email teacher1@educomply.test --role TEACHER --reason "local teacher"
   npm run db:grant-role -- --email creator1@educomply.test --role COURSE_CREATOR --reason "local creator"
   ```
   The fourth account stays LEARNER.
5. Give course creation access, either:
   - as ADMIN: open the Teacher in **User Management** and use **Course creation access → Authorize access**, or
   - from the CLI, only on a database you have marked `development` (see §4): `npm run db:dev-entitlement -- --email teacher1@educomply.test --publish --reason "local testing"`.
6. Sign in as each user. Each lands on `/admin`, `/teacher`, `/creator` or `/learner` and is refused the other portals.
7. As the Teacher:
   1. **My Courses → Create new course**, then add modules.
   2. **Course Creator permissions → Grant access** to `creator1`, choosing selected modules.
   3. As the creator, check **My Assigned Courses**: only those modules appear.
   4. Revoke the grant: the creator's next request returns "Course not available".

## 9. Legacy roles: decision needed

`npm run db:legacy-roles` lists every REVIEWER account (it is read-only). Until the client decides:

- those accounts keep their Sprint 1 read-only access (dashboard, monitoring, reports, audit)
- they cannot be newly assigned
- they are never auto-promoted

Suggested mapping, which needs confirmation: REVIEWER → ADMIN if they really need oversight, otherwise LEARNER. Make the change through the audited role change.

## 10. Verification results

These are the actual results in this environment. The environment had **no npm registry access**: `node_modules` could not be installed, and the developer laptop was not reachable.

| Check                                                                                                                                                                        | Result                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migrations applied to PostgreSQL 16, on a fresh DB and on a DB seeded with Sprint 1 data (users with each Sprint 1 role, identities, audit)                                  | ✅ every pre-existing row unchanged; migration 1 re-run idempotent                                                                                                                                                      |
| DB integrity suite (`57` SQL assertions: constraints, triggers, partial uniques, composite FKs, deferred check, immutability, transitions)                                   | ✅ 57 / 57                                                                                                                                                                                                              |
| Concurrent last-admin demotion (two `psql` sessions using the app's lock query)                                                                                              | ✅ one refused, one admin left                                                                                                                                                                                          |
| Rollback script                                                                                                                                                              | ✅ succeeds on a clean DB; aborts when Phase 2 data exists                                                                                                                                                              |
| `tests/accessPolicies.test.ts` + `tests/accessService.test.ts` (87 tests)                                                                                                    | ✅ 87 / 87. Run on Node 22 with a minimal Vitest-compatible runner, not Vitest itself. A mutation check confirmed the tests fail when a policy is broken                                                                |
| TypeScript, backend + frontend                                                                                                                                               | ✅ 0 new errors vs. the baseline commit. Run with TypeScript 6.0.2, real `@types/node` and zod v4 types, and **stubbed** types for Express, Prisma Client, React and testing libraries (internal consistency only)      |
| Frontend rendering                                                                                                                                                           | ✅ the real `App` bundled with esbuild and rendered in Chrome against a fake API: Teacher dashboard, course detail, grant dialog, Creator assigned/own, Admin user detail, access matrix, 390 px mobile. No page errors |
| Prettier                                                                                                                                                                     | ✅ new/changed files formatted (local Prettier 3.8; union layout adjusted to the repo's 3.9 style)                                                                                                                      |
| **Not run:** Vitest/Supertest suites (`npm test`), `tests/db`, live Keycloak/Redis/e2e, ESLint, `tsc` with real dependencies, `prisma validate/generate`, Vite build, Docker | ⚠ Blocked: no dependencies installed. Run `npm ci && npm run check && npm run test:db` locally or in CI before merging                                                                                                  |

New or updated automated tests:

| File                                        | Tests         | Coverage                                                |
| ------------------------------------------- | ------------- | ------------------------------------------------------- |
| backend `accountAdmin.test.ts`              | 16            | four roles, account status, last admin, session effects |
| backend `accessHttp.test.ts`                | 11            | HTTP, CSRF, Problem Details, 401/403/404                |
| backend `db/access.test.ts`                 | 4             |                                                         |
| backend `portalRedirect.test.ts`            | 10 (extended) |                                                         |
| backend `auth.test.ts`, `database*.test.ts` | updated       | REVIEWER is no longer assignable                        |
| frontend `portals.test.tsx`                 | 7             |                                                         |
| frontend `portalRouting.test.tsx`           | 12 (extended) |                                                         |
| frontend `admin.test.tsx`                   | 32 (updated)  |                                                         |

### 10.1 Independent review and fixes (6 Dec 2026)

An independent review (`docs/reviews/phase1-phase2-code-review.md`, kept with the review evidence) ran the real suites with real dependencies. It found four merge-blocking defects, which branch `fix/role-permission-blockers` fixes:

| Finding | Problem                                                                                                        | Fix                                                                                                                                                                                |
| ------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-01    | A delegation grant racing a role change left an active grant (25/25 concurrent trials)                         | Row locks on both users plus a role re-read in grant and update; grants count only while the owner is a TEACHER; new committed-data DB test (`tests/db/accessConcurrency.test.ts`) |
| F-02    | `db:dev-entitlement` relied on NODE_ENV only (default `development`) and wrote ACTIVE fixtures to any database | Database-side `deployment_environment` marker (default `production`) enforced by `ae_guard` and the CLI; `db:set-environment` tool; clear refusal under NODE_ENV=production        |
| F-03    | Prettier, ESLint and one frontend test failed                                                                  | Formatting fixed, unused imports and the `this` alias removed, navigation test matches whole paths                                                                                 |
| F-04    | `tests/db/access.test.ts` failed on real PostgreSQL (25P02)                                                    | `expectDbError` helper runs each expected violation inside a SAVEPOINT                                                                                                             |

Results after the fixes, with real dependencies and disposable PostgreSQL 17, Redis 8 and Keycloak 26.4 (never Neon):

| Check                                                             | Result                                                                        |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `format:check`, `lint`, `db:validate`, `typecheck`, both builds   | ✅ all pass                                                                   |
| `npm run test -w backend` / `-w frontend` / `test:tools`          | ✅ 265 / 108 / 34 passed                                                      |
| `npm run test:db` (database marked `test`)                        | ✅ 34/34, including 2 race tests (4 repeated runs, 0 stale grants out of 120) |
| `test:redis` / `test:keycloak` / `test:e2e`                       | ✅ 4 / 6 / 1 passed                                                           |
| Live four-role HTTP run (real Keycloak sign-ins)                  | ✅ 76/76 checks                                                               |
| Dev fixture with NODE_ENV unset on a `production`-marked database | ✅ refused by the CLI, and a direct SQL insert is refused by the trigger      |
| `prisma migrate diff` (database vs schema)                        | ✅ empty: no drift                                                            |
| GitHub Actions on the PR                                          | Not yet run: must be green before merging                                     |

## 11. Figma alignment and deliberate deviations

- **Tokens.** The staff tokens (white sidebar, `#3478c0` accent, `#eaf4ff` active item, `#173b78` titles and logo tile, role chip colours) were **sampled from rendered Figma frames**. The file has no Figma variables. Learner tokens are unchanged.
- **Kept from Sprint 1:**
  - the learner gradient sidebar
  - the shared top bar (Search, Notifications, avatar), instead of the new search box and avatar menu
  - the Figma sidebar has nav icons; they are not added yet because the icon set has no matching glyphs
- **Restyled:** the Admin portal moved to the staff shell, because the new Admin Figma uses it.
- **Built only partly:** the Create Course wizard. Only "Basic information" is built; steps 2–5 need content management.
- **Not built:** Teacher and Creator screens that need later modules: content editor, reviews, assignments, progress, previews. They appear as labelled future pages or are not linked.
- **Shown as "—", not invented:** dashboard figures that do not exist yet (assigned learners, pending reviews).
- **New screens** with no Figma frame (Access Entitlements list, entitlement panel) extend the design system.

## 12. Remaining client decisions

1. What to do with REVIEWER accounts (§9).
2. Institutional scope, single institution vs. multi-tenant (K1); the SaaS direction makes this pressing.
3. Payment model:
   - frequency
   - automatic vs. manual verification
   - renewal (new entitlement vs. extension)
   - whether delegated Course Creators ever pay
4. Whether Admins should see course catalogues read-only for oversight (currently 404).
5. Whether delegation should also be possible per video (feedback item 2 says "modules/videos"; this phase implements modules).
6. Learner notifications on assignment (handwritten note on the feedback).

## 13. Proposed document updates (drafts for the team)

- **Architecture V2.2 A/B:**
  - four roles
  - an "Access" module (entitlements and delegation) beside Auth and Users
  - policy inputs: role + ownership + delegated scope + entitlement + account status
  - payment-activation boundary
  - Redis still holds no permission data
- **ER v5:** §3 (generalised course ownership, COURSE_VERSION, MODULE, CREATOR_PERMISSION_MODULE, ACCESS_ENTITLEMENT, scope/supersede columns) and the certificate correction.
- **API v0.2:** `docs/openapi.yaml` 1.1.0 is the source. It covers §5, the policy column for every operation, and the 404/403 convention.

## 14. Recommended next phase

Course content management:

- video lessons in modules
- the content revision model
- a submit / review workflow tied to exact revisions
- publishing (content hash, immutable version)

Then learner assignment and enrolment against an exact published version. The policies for these already exist and are tested.
