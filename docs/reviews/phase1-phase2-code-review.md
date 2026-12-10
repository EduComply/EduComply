# EduComply — Phase 1 and Phase 2 Code Review

| Item                | Value                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Branch under review | `feature/role-permission-update` @ `9faeec4728140a1f160ac534eab6852b5c0d19e3` (7 commits)                                                              |
| Baseline            | `main` @ `d391d09ea9e883293cd0cf78750bc9feff0144ca` ("Baseline: EduComply-main as uploaded" = GitHub `EduComply-main.zip`, archive comment `897bd18…`) |
| Review date         | 6 Dec 2026                                                                                                                                             |
| Reviewer            | Independent review (Claude Code), no implementation files modified                                                                                     |
| Decision            | **CHANGES REQUIRED BEFORE MERGE** (§23)                                                                                                                |

Evidence (logs, scripts, Figma renders) is kept outside the repository in `05_Reviews/2026-12 phase1-phase2/review-runs/` (next to this checkout). All live tests ran against **disposable** containers (PostgreSQL 17 on `127.0.0.1:55432`, Redis 8 on `:56379`, Keycloak 26.4 on `:58080`). Neon was never contacted; no `.env` exists in the review checkout.

---

## 1. Executive summary

The branch is a well-structured, additive implementation of the four-role model, account status management, Admin-authorized access entitlements, Teacher → Course Creator module-level delegation and a minimal course/version/module foundation. Central policies are pure, ownership is always taken from the session, request bodies are strict, and PostgreSQL triggers give a genuine second line of defence. Running it for real confirmed most of the implementation report's claims: **77 of 77 live HTTP checks** with real Keycloak sign-ins for all four roles passed, migrations preserve Sprint 1 data byte-for-byte, and the live OIDC/e2e/Redis suites pass.

It is **not mergeable yet**, for four reasons that were confirmed by execution, not by reading alone:

1. **Race condition (F-01, HIGH).** A delegation grant that runs concurrently with a role change of the Teacher or the Creator survives as an _active_ grant. It was reproduced in **25 of 25** concurrent trials (0 of 25 sequential). The stale grant either stays effective on a course whose owner is no longer a Teacher (and nobody can revoke it), or is silently restored when the Creator role is re-granted.
2. **Development entitlement bypass (F-02, HIGH).** `db:dev-entitlement` (and `db:grant-role`) are protected only by `NODE_ENV !== 'production'`, and `NODE_ENV` defaults to `development`. The documented database is the shared Neon database. Run with `NODE_ENV` unset, the tool created an **ACTIVE, never-expiring, create+publish entitlement with no Admin** in the target database.
3. **CI would fail (F-03, HIGH).** Prettier (1 file), ESLint (3 errors) and one frontend unit test fail. The baseline is fully green.
4. **DB integration test broken on real PostgreSQL (F-04, HIGH).** `tests/db/access.test.ts` aborts with `25P02`. The duplicate-grant database guarantee it claims to test is never exercised.

There is also one important design gap that needs a client decision: courses become permanently unreachable when their owner loses the authoring role (F-05).

No CRITICAL defects were found. No payment, checkout, content, enrolment or certificate functionality was prematurely implemented.

## 2. Reviewed revision and baseline

- **The three artefacts are the same revision** (verified):
  - `EduComply-role-permission-update.zip` matches the bundle's `feature/role-permission-update` tree with zero diff.
  - `EduComply-main.zip` matches the bundle's `main` with zero diff.
  - The 7 patches in `role-permission-update-patches.zip` apply cleanly to `main` (`git am`) and produce a tree identical to the branch.
- **Merge base:** `main` (`d391d09`). Single author, 7 commits, 5 Dec 2026: `290f9b6`, `7df02b6`, `866f16e`, `6065019`, `7932ca3`, `baf617b`, `9faeec4`.
- **Scope of change:** 89 files, +12 179 / −572. No files deleted.
  - Removed content: the Admin "Course catalogue" demo pages (`frontend/src/features/admin/pages/ContentPages.tsx`, −199 lines). This is intentional, because Admin no longer authors courses.
- **Configuration and dependencies:** two `package.json` scripts added (`db:legacy-roles`, `db:dev-entitlement`). Unchanged: `package-lock.json`, `.github/workflows/ci.yml`, `docker-compose.yml`, the Dockerfiles, `infra/keycloak/*` and `.env.example`. No new dependencies.
- **Unexpected changes:** none found outside the stated scope.
- **The `educomply-app/` folder on the Desktop** is an older scaffold, not this codebase, and was not used as the baseline.
- **Missing reference material:**
  - The "Final 37-section Phase 1 and Phase 2 implementation prompt" was **not supplied** (searched the project folders). Traceability (§5) is therefore built from the client feedback summary (reviewed 9 Nov 2026), `role-permission-update.md` and the review brief.
  - The Sprint 1 docs in `docs/` were used for regression context.

## 3. Phase 1 assessment (authentication and foundation)

| Area                                               | Result                                                                                          | Evidence                                                               |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| OIDC + PKCE login, callback, logout, Redis session | ✅ Verified (live)                                                                              | `test:keycloak` 6/6, `test:e2e` 1/1, live run P1-01…P1-04              |
| Portal landing for all four roles                  | ✅ Verified (live, real Keycloak)                                                               | P1-04 ×4: `/admin`, `/teacher`, `/creator`, `/learner` dashboards      |
| Cross-portal / cross-role API denial               | ✅ Verified                                                                                     | P1-05…P1-10 (401/403)                                                  |
| CSRF on unsafe methods                             | ✅ Verified                                                                                     | P1-11 (403 without token)                                              |
| Rate limiting on auth                              | ✅ Observed working (429 + `Retry-After` during the live run)                                   | `rateLimit.ts:94` (20 req/min/IP)                                      |
| Deactivation ends existing sessions                | ✅ Verified                                                                                     | P1-13. `authService.ts:165` destroys the session when `!user.isActive` |
| Role change effective on next request              | ✅ Verified                                                                                     | e2e step 5, P1-15                                                      |
| Identity sync cannot restore privileges            | ✅ By design: role never taken from the IdP; Keycloak realm defines no roles                    | `portal.ts` header, `infra/keycloak/educomply-realm.json`              |
| Tokens not exposed to browser                      | ✅ Unchanged from Sprint 1 (BFF; opaque `ec_session` cookie)                                    | `app.ts:49`, `cookies.ts`                                              |
| Account activate/deactivate (Admin)                | ✅ Verified                                                                                     | P1-12/13, `usersRouter.ts:161-182`                                     |
| Last-admin protection (API + CLI, concurrent)      | ✅ Verified (live concurrent mutual demotion: one 200, one 409)                                 | P1-18/19, `prismaUserAdmin.ts:45-53`                                   |
| Profile management                                 | ⚠ Unchanged Sprint 1 profile page; only a small diff (`ProfilePage.tsx`). Not separately tested | —                                                                      |
| Production cookie settings                         | ✅ `Secure` in production or HTTPS origin                                                       | `env.ts:146`                                                           |
| CLI `db:grant-role` gating                         | ❌ NODE_ENV-only (see F-02)                                                                     | `scripts/grant-role.ts:21`                                             |

## 4. Phase 2 assessment (roles and permissions)

| Area                                                 | Result                                                                                                                      |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Central deny-by-default policies                     | ✅ `access/domain/policies.ts` is pure; every Phase 2 use case calls `authorizeSystem`/`authorizeCourse` before data access |
| Course ownership from session, `ownerId` rejected    | ✅ Verified live (P2-06, P2-07)                                                                                             |
| Admin has no course access                           | ✅ Verified (P1-10, P2-10)                                                                                                  |
| Entitlement lifecycle and duplicate prevention       | ✅ Verified incl. concurrency (P2-03, P2-05)                                                                                |
| Delegation scopes, validation, history, revocation   | ✅ Verified live (P2-14…P2-29)                                                                                              |
| Independent creator; both mechanisms independent     | ✅ Verified live (P2-30…P2-36)                                                                                              |
| Role change revokes grants/entitlements (sequential) | ✅ Verified (P1-15/16)                                                                                                      |
| Role change vs concurrent grant                      | ❌ **F-01** (confirmed race)                                                                                                |
| Ownership after owner loses role                     | ❌ **F-05** (courses orphaned)                                                                                              |
| Publishing, content review, learner assignment       | Policy only. No endpoints, by design                                                                                        |

## 5. Requirements Traceability Matrix

The 37-section implementation prompt was not available, so requirement IDs refer to the client feedback (CF-n), the implementation report (IR §n) and this review brief (RB §n).

| ID   | Requirement                                                                                               | Expected                                                   | Actual / evidence                                                                                     | Tests                                                       | Status                                                                                     | Gap / action                                             |
| ---- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| R-01 | CF-1 Four roles (ADMIN, TEACHER, COURSE_CREATOR, LEARNER)                                                 | Roles in DB, API, UI, portals                              | `roles.ts:13`, migration `20261205000000`, `session.ts:5`, `portal.ts:77-89`                          | live P1-02/04; `portalRedirect`, `portalRouting`            | Fully Implemented and Verified                                                             | —                                                        |
| R-02 | REVIEWER legacy, non-assignable, not auto-promoted                                                        | Kept, read-only, never assigned                            | `usersRouter.ts:36` (`Role` enum excludes REVIEWER); migration only re-describes; `legacy-roles.ts`   | live P1-03 (400); migration test on Sprint 1 data           | Fully Implemented and Verified                                                             | Client decision on mapping (D-1)                         |
| R-03 | AUDITOR removal non-breaking                                                                              | No code/DB references                                      | Only docs/tests mention it (`database-unit.test.ts:84-88`)                                            | unit                                                        | Fully Implemented and Verified                                                             | —                                                        |
| R-04 | Admin: users, roles, account status                                                                       | Search, detail, role change, activate/deactivate, audited  | `usersRouter.ts`, `prismaUserAdmin.ts`                                                                | `accountAdmin.test.ts` (16), live P1-02/12/13/17-19         | Fully Implemented and Verified                                                             | —                                                        |
| R-05 | Admin "payment and maintenance" (handwritten note)                                                        | Payment boundary, no payment yet                           | `payment.*` actions policy only; entitlements are authorizations                                      | policy tests                                                | Policy Only / Deferred by Design                                                           | Decide activation model (F-07, D-3)                      |
| R-06 | Admin operates separately from course creation                                                            | No authoring rights                                        | `policies.ts:148-163, 259-261`                                                                        | live P1-10, P2-10                                           | Fully Implemented and Verified                                                             | Oversight read access is a client decision (D-4)         |
| R-07 | CF-1 Teacher creates and manages courses                                                                  | Create course, versions, modules                           | `courseService.ts` create/get/list/createModule. **No** update, archive or new-version endpoint       | live P2-07/08/09                                            | Partially Implemented                                                                      | Update/archive/new version deferred to the content phase |
| R-08 | CF-1/2 Teacher delegates to creators                                                                      | Grant / update / revoke, entire course or selected modules | `accessService.ts:526-684`                                                                            | live P2-14…P2-29; `accessService.test.ts`                   | Implemented, but defective under concurrency                                               | **F-01**                                                 |
| R-09 | CF-2 Delegation per **video**                                                                             | Selected modules **or videos**                             | Modules only (no video model exists)                                                                  | —                                                           | Requires Client Confirmation                                                               | D-5; implement with the content module                   |
| R-10 | CF-2 Configure allowed activities                                                                         | View/edit videos/edit quizzes/submit flags                 | Flags stored and enforced in `authorizeDelegate`; `can_view` forced true                              | P2-15, P2-21                                                | Implemented but Not Verified (edit actions have no endpoints yet)                          | Verify when content endpoints exist                      |
| R-11 | CF-1/2 Teacher reviews and approves creator content                                                       | Review workflow                                            | `content.submit` / `content.review` policies only                                                     | policy tests                                                | Policy Only                                                                                | Next phase                                               |
| R-12 | CF-1 Publish courses                                                                                      | Publish with entitlement                                   | `course.publish` policy only; `CourseStatus.PUBLISHED` in schema                                      | policy tests                                                | Policy Only                                                                                | Next phase                                               |
| R-13 | CF-3 Assign courses to learners, auto-appear, notify                                                      | Assignment + notification                                  | `learner.assign` policy only; no notification                                                         | —                                                           | Policy Only / Requires Client Confirmation (notification, D-6)                             | Later phase                                              |
| R-14 | CF-1 Course Creator cannot see learner data / unrelated courses                                           | Out-of-scope → 404, no learner endpoints                   | `authorizeDelegate` denies `learner.*`; out of scope → 404                                            | live P2-11/12/23/24                                         | Fully Implemented and Verified (for existing endpoints)                                    | Re-verify when learner endpoints land                    |
| R-15 | Independent (Admin-authorized) course creators                                                            | Entitlement-gated own courses; cannot delegate             | `policies.ts:279-284`, entitlement module                                                             | live P2-30…P2-36                                            | Fully Implemented and Verified                                                             | —                                                        |
| R-16 | Entitlement lifecycle PENDING/ACTIVE/EXPIRED/REVOKED                                                      | Server-time evaluation, transitions enforced               | `entitlements.ts:65-89`, `ae_guard` trigger                                                           | `accessPolicies`, live P2-03/05/34                          | Fully Implemented and Verified                                                             | F-07/F-11 refinements                                    |
| R-17 | Development fixture cannot run in production                                                              | Hard guard                                                 | NODE_ENV-only guard, default `development`                                                            | live probe (created ACTIVE entitlement with NODE_ENV unset) | **Incorrectly Implemented**                                                                | **F-02**                                                 |
| R-18 | Revocation on next request                                                                                | No permission caching                                      | `loadActor` and `getActivePermission` per request; nothing in Redis                                   | live P2-29, P1-13, P1-15                                    | Fully Implemented and Verified                                                             | —                                                        |
| R-19 | Role change revokes access and does not restore it                                                        | Hook in the same transaction                               | `revokeAccessOnRoleChange` (`accessService.ts:801-857`)                                               | live P1-15/16 (sequential)                                  | Incorrectly Implemented under concurrency                                                  | **F-01**                                                 |
| R-20 | Course versioning, published immutability                                                                 | Unique version numbers, ≤1 draft, immutable published      | Migration lines 117, 191-192, 234-260, 263-285                                                        | DB tests (4 of 5 files pass); live P2-09                    | Implemented but Not Verified (no publish endpoint, so immutability is only trigger-tested) | Test when publishing exists                              |
| R-21 | Audit of sensitive operations                                                                             | Same-transaction audit, denied attempts                    | All mutations audited in-transaction; `authz.denied` only on delegation mutations and module creation | live A-01, A-02                                             | Partially Implemented                                                                      | **F-09**                                                 |
| R-22 | API contract accurate                                                                                     | Every implemented route marked; no phantom routes          | 25/25 `x-implementation` routes exist; 8 live routes unmarked                                         | route cross-check script                                    | Partially Implemented                                                                      | **F-10**                                                 |
| R-23 | Figma alignment of staff portals                                                                          | Tokens + layouts per Figma                                 | Tokens verified against renders; several layout deviations                                            | §12                                                         | Partially Implemented                                                                      | **F-16**                                                 |
| R-24 | CF-4…CF-9 (pre/post quizzes, embedded quizzes, sensitive segments, backgrounds, learner UX, achievements) | Later phases                                               | Not built                                                                                             | —                                                           | Deferred by Design                                                                         | Phase 3+                                                 |
| R-25 | CF-10 Multi-tenant foundation                                                                             | Design for later tenancy                                   | Single institution; no `institution_id`                                                               | —                                                           | Requires Client Confirmation                                                               | D-2, §17                                                 |
| R-26 | CI green with real dependencies                                                                           | All quality gates pass                                     | Format, lint, frontend test, `test:db` fail                                                           | §16                                                         | **Incorrectly Implemented**                                                                | **F-03, F-04**                                           |

## 6. Architecture review

- **Modular monolith / Clean Architecture: respected.** A new `access` module has `domain` / `application` / `infrastructure` / `presentation` layers, and a thin `courses` module uses the access ports.
  - The domain files import only types (`policies.ts:14-15`, `entitlements.ts:5`).
  - Express, Prisma and Redis do not appear in `domain/` or `application/` (checked by grep).
- **Dependency inversion.** `AccessStore` / `AccessTx` ports with a Prisma adapter (`prismaAccessStore.ts`) and an in-memory test double (`tests/support/memoryAccess.ts`).
- **Controllers stay thin.** The routers only validate (zod strict), call a use case and map errors (`accessRouter.ts:19-26`).
- **Centralized authorization.** Mostly yes. Exceptions (LOW, F-14):
  - `grantedByMe` checks the role inline (`accessService.ts:698-704`).
  - `myEntitlements` has no policy call (it is harmless, because it reads only the caller's own rows).
- **Coupling.**
  - `courses` imports helpers from `access/application/accessService.ts` (`loadActor`, `courseResource`, `summary`, `AccessAudit`). The modules are tightly coupled but have no cycles. Extracting these helpers into `access/application/shared.ts` would be cleaner.
  - `users/infrastructure` reaches `access` only through the injected `AccessLossHandler`. Good.
- **PostgreSQL vs Redis.** All durable permission data is in PostgreSQL. Redis holds only sessions, login state and rate-limit counters (unchanged). Verified: no permission or entitlement keys in `redis/keys.ts`.
- **Overengineering.** None of significance. The trigger layer is extensive but justified as defence in depth.

## 7. Authentication review

See §3. No regressions. The live Keycloak tests and e2e pass on an isolated Keycloak with the committed realm. Teacher and Course Creator authentication was verified through real OIDC form sign-ins and portal landing (P1-04). Session and cookie configuration is unchanged from Sprint 1 and correct for production.

## 8. Role and permission review

- **Role catalogue** is consistent across DB, backend (`roles.ts`), frontend (`session.ts:5-21`, `adminApi.ts:39-43`) and OpenAPI (`openapi.yaml:17,24-29`).
  - REVIEWER can be filtered but not assigned (verified 400).
  - REVIEWER keeps `audit.view`, `report.compliance` and `monitoring.review` (`policies.ts:153-157`). No escalation path found.
- **Role-change side effects** are correct when serialized (P1-15/16) but **not under concurrency (F-01)**.
  - Leaving TEACHER revokes the grants that Teacher issued, but the Teacher's **courses stay owned by a non-author** and become unreachable (F-05).
- **ENTIRE_COURSE grants cover all current and future versions** (`policies.ts:205-211`). The Figma "Grant Course Creator access" dialog (node 331:968) states "All modules, now and in future", but the same dialog is labelled "Proposed workflow — pending client confirmation". **Treat this as a client decision (D-7).**
- **`can_view` always true** (`ccp_can_view_chk`, `accessRouter.ts:68`).
  - Removes no useful capability: edit or submit without view is meaningless.
  - Narrows the ER v4 model, so document it in ER v5.
  - INFORMATIONAL.

## 9. Database and migration review

**Executed on disposable PostgreSQL 17:**

1. Applied the baseline migration and seed, then inserted Sprint 1 data: 4 users (ADMIN, LEARNER, REVIEWER, inactive LEARNER), identities and an audit event.
2. Applied the branch migrations with `prisma migrate deploy` (exit 0, 3 s).
3. MD5 fingerprints of `user`, `user_identity` and `audit_event` before and after were **identical**. Role ids 1–3 were unchanged; TEACHER (4) and COURSE_CREATOR (5) were added.
4. Migration 1 re-run manually: idempotent. `migrate status`: up to date.
5. `prisma migrate diff --from-config-datasource --to-schema` → **empty migration**. With Prisma 7.10.1, a future `migrate dev --create-only` would not drop the hand-written partial indexes. Triggers and CHECKs are outside Prisma's model, so still review generated SQL.

**Integrity design:** composite FKs, partial uniques, immutability triggers and a deferred module check. Behaviour observed live:

- Concurrent entitlement grants → one 409.
- Concurrent identical grants → one 409.
- Concurrent module creation → unique order.

**Issues:**

- **F-05 (MEDIUM, client decision).** `course_guard` makes ownership immutable (migration lines 215-218). There is no transfer path and no Admin access.
- **Trigger checks read roles without locking** (`ec_user_role`, lines 203-206). This is part of the root cause of F-01.
- **"Never deleted."** `course`, `course_creator_permission`, `creator_permission_module` and `access_entitlement` refuse DELETE. Together with `ON DELETE RESTRICT` to `user`, a user who owns or received anything can never be erased. This conflicts with any future right-to-erasure obligation (for example Sri Lanka PDPA No. 9 of 2022). INFORMATIONAL / client and legal decision (D-8). A pseudonymisation path would be needed.
- **Rollback runbook** (`docs/runbooks/rollback-role-permission-update.sql`):
  - It is safe by design (it aborts if any Phase 2 data or TEACHER/COURSE_CREATOR user exists) and transactional.
  - The documented follow-up `DELETE FROM _prisma_migrations …` edits migration history manually. That is acceptable only as recovery on a Neon branch and should be rehearsed.
  - The runbook was **not** executed in this review. LOW (F-17).
- **Unverifiable claim.** The "57 SQL assertions" integrity suite cited in IR §10 is **not in the repository**, so it cannot be reproduced (F-18).

## 10. Payment entitlement security review

- **Activation paths found:**
  1. `POST /users/{id}/entitlements` with `activate: true` inserts an ACTIVE row directly (`accessService.ts:408-420`). This bypasses `activatePending`, so the comment "the only entry point that turns an entitlement ACTIVE" (`accessService.ts:740`) is accurate only "after creation".
  2. `POST /entitlements/{id}/activate` → `activatePending`.
  3. `createDevelopmentEntitlement` (CLI) → PENDING then `activatePending`.
  4. Direct SQL: the DB permits inserting ACTIVE rows with source `DEVELOPMENT_FIXTURE` and no `granted_by_id` (`ae_admin_source_chk` applies only to ADMIN_AUTHORIZATION).
- **Is there a production payment bypass today?** No. No payment model exists, and Admin authorization is recorded honestly as `ADMIN_AUTHORIZATION`, never as a payment (verified P2-03). Learners cannot receive entitlements (P2-02, and the `ae_guard` trigger).
- **Is there a production bypass of Admin authorization?** **Yes (F-02).** The dev CLI runs whenever `NODE_ENV ≠ production`, the default is `development`, and the documented database is the shared Neon database. Confirmed live: an ACTIVE, no-expiry, create+publish entitlement with `granted_by_id = NULL` was created with NODE_ENV unset.
- **Future payment integration.** The `TrustedActivation` union plus an `external_reference` column give a clear application-layer boundary, and policies consume only `EffectiveEntitlement`, so payment integration will not require rewriting policies. ✅
- **Recommended production activation strategy** (not implemented):
  - (a) Database-enforced environment marker: a one-row `deployment_environment` table, or a check against `current_database()`. Both `DEVELOPMENT_FIXTURE` inserts and the CLI refuse unless the marker says `development`.
  - (b) An explicit opt-in variable (`EDUCOMPLY_ALLOW_DEV_FIXTURES=1`) in addition to NODE_ENV, plus a refusal when the host matches `*.neon.tech` unless the branch is allow-listed.
  - (c) After payments exist, restrict `activate: true` to a distinct `ADMIN_OVERRIDE` source that requires a reason and an `external_reference`, optionally with dual approval.
  - (d) `PAYMENT_VERIFIED` activation only from the payment module's verified webhook path.

## 11. API contract review

- **Implemented routes.** All 25 operations marked `x-implementation: phase-1|phase-2` exist in code (script cross-check of `docs/openapi.yaml` against every `router.*` call).
- **Undocumented implementation (F-10, LOW).** Implemented but marked planned: `GET /auth/login`, `GET /auth/oidc/callback`, `POST /auth/logout`, `GET /users/{userId}`, `GET /audit-events`, `GET /health`, `GET /ready`. `GET /health/ready` is in code but absent from the spec.
- **Mass assignment.** All bodies use `z.strictObject` (`ownerId` → 400, verified).
- **Versioning.** Staying on `/api/v1` with 1.1.0 is defensible: every breaking change (AUDITOR removal, course authoring moved off Admin, `ACTIVE`→`PUBLISHED`) affected only operations that were never implemented. No existing client breaks.
- **Error model.** Problem Details with stable codes. 404 is used for out of scope and 403 for in scope but forbidden, consistently (verified P2-10…P2-13, P2-22/23).
- **Frontend types.** `features/access/accessApi.ts` is hand-written; typecheck passes, but there is no contract test against the OpenAPI schema (recommendation).

## 12. Frontend and Figma comparison

Figma was accessible: file `G4Tydev3HmM7kr5yGXpogo`, frames 314:2, 343:3, 355:3 (frame inventories read). Visual comparison was done for the **Teacher** portal: Dashboard 318:57, Course Creators 322:225 and the Grant dialog 331:968, against the real app running on the isolated stack and signed in through Keycloak. **Admin and Creator portals were compared by frame inventory and code only, not pixel-compared.** The Learner portal (242:5) was not changed by this branch and was not re-compared.

**Tokens** (sampled from the Figma renders vs `frontend/src/styles/tokens.css`):

| Token                 | Figma sample                         | Code      | Result |
| --------------------- | ------------------------------------ | --------- | ------ |
| Staff sidebar         | `#FFFFFF`                            | `#ffffff` | ✅     |
| Primary accent        | `#3478C0` (Create New Course button) | `#3478c0` | ✅     |
| Active nav background | `#EAF4FF`                            | `#eaf4ff` | ✅     |
| Titles                | `#173B78` (page, hero, card titles)  | `#173b78` | ✅     |
| Canvas                | `#F7F9FC`                            | `#f7f9fc` | ✅     |

**Screens:**

| Screen                  | Expected (Figma)                                                                                                                                                                           | Actual                                                                                                                                     | Deviation                                                                                                                                                                                   | Severity |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Teacher Dashboard       | Sidebar with icons, Notifications and Settings items, "Collapse sidebar"; search box and user menu; hero with illustration; 6 stat tiles; Recent courses; Learner progress; activity cards | White sidebar, role chip, real counts (2 courses, 1 active creator), "—" for unavailable figures, entitlement status card, Sprint 3 notice | No nav icons; no Notifications or Settings; Sprint 1 top bar instead of search box; no illustration; 4 tiles instead of 6; no recent-courses or progress cards. Mostly documented in IR §11 | LOW      |
| Teacher Course Creators | Table (creator, courses, status, last activity), "Grant Creator Access" button, access-request banner, "What creators can't see" and "Permission levels" panels                            | Card list of active grants with revoke; granting only from the course page                                                                 | Layout differs; no page-level grant action; no info panels. **Not documented** in IR §11                                                                                                    | LOW      |
| Grant dialog            | Creator dropdown, course, scope radio cards, 4 permission checkboxes, privacy note                                                                                                         | Same structure; creator search field + button; course fixed; same privacy note                                                             | Minor; dialog closes on Escape and returns focus (checked)                                                                                                                                  | LOW      |
| Responsive (375 px)     | —                                                                                                                                                                                          | Hamburger menu, single column, no horizontal overflow (checked)                                                                            | Hero card touches the first stat card (no gap)                                                                                                                                              | LOW      |

**Data source.** All values seen in the Teacher portal came from the backend (courses, grants, entitlement), and dashboard numbers that have no backend yet show "—". The Admin dashboard counts roles from the **first 100 users** client-side, which it labels ("Counts cover the first 100 users") but which is misleading at scale (F-15).

## 13. Security findings

See §21 for the full list. Security-relevant: F-01, F-02, F-07, F-08, F-09, F-12. Additional checks:

- **SQL injection.** Raw SQL only in parameterised `$queryRaw` tagged templates (`prismaAccessStore.ts:238-257`, `prismaUserAdmin.ts:46-51`). No injection found.
- **XSS.** React escaping; no `dangerouslySetInnerHTML` in the new files.
- **IDOR.** Every id-based route loads scope then authorizes. Cross-teacher access returns 404 (verified P2-12/13).
- **Secrets.** None committed. `.env` absent; CI has a gitleaks step (not run here).
- **Information leakage.** `GET /course-creators` reveals the name and email of every active creator to any entitled Teacher. This is acceptable for a single institution and is a tenancy concern (§17).
- **Dependencies.** `npm audit --omit=dev`: 1 critical + 3 high, all transitive through Prisma tooling (`cross-spawn`, `effect`). **Identical on baseline**, so pre-existing and not introduced by this branch. Track separately.

## 14. Code quality findings

- **ESLint errors:**
  - unused imports `ModuleRecord`, `VersionRecord` (`prismaAccessStore.ts:11,14`)
  - `no-this-alias` (`tests/support/memoryAccess.ts:78`)
- **Prettier:** `frontend/src/features/teacher/pages/TeacherFuturePages.tsx` is not formatted.
- `accessService.ts` is 887 lines; splitting entitlement and delegation use cases into two services would improve readability.
- Duplicate `requestContext` helpers: `usersRouter.ts:65-68` and `accessRouter.ts:28-31`.
- Type assertions are limited and justified (`as StoredRoleName` at the adapter boundary).

## 15. Performance findings (theoretical; nothing measured under load)

- **`GET /courses` is N+1.** `CourseService.listOwned` calls `toView` per course, and each call runs `loadActor` (entitlements), `getActivePermission`, `getUser` and `listVersions`. That is about 4 queries per course, around 100 queries at `limit=25` (`courseService.ts:136-147, 245-257`). Load the actor once and batch the versions (F-13).
- **Per-request reload** of role, entitlement and grants costs 1–3 indexed queries per protected call. This is acceptable and must not be replaced by caching.
- **Indexes.** The partial indexes cover the hot paths (`course_creator_permission_active_*`, `access_entitlement_open_key`).
- **Lock contention.** `lockActiveAdmins` locks every active admin row on every role or status change, which is fine at institutional scale.

## 16. Automated test results (actual execution, real dependencies)

Environment: Windows 11, Node 26.3.0, npm 11.16.0, `npm ci` from the lockfile (exit 0, 69 s). Baseline was run identically in a separate worktree.

| Command                                      | Branch exit | Branch result                                       | Baseline result      | Duration |
| -------------------------------------------- | ----------- | --------------------------------------------------- | -------------------- | -------- |
| `npm run format:check`                       | **1**       | 1 file unformatted                                  | pass                 | 6 s      |
| `npm run lint`                               | **1**       | 3 errors                                            | pass                 | 6 s      |
| `npm run db:validate`                        | 0           | valid                                               | valid                | 2 s      |
| `npm run typecheck`                          | 0           | pass (real types)                                   | pass                 | 9 s      |
| `npm run build -w backend`                   | 0           | pass                                                | pass                 | 5 s      |
| `npm run build -w frontend`                  | 0           | pass (395 kB JS, 117 kB gzip)                       | pass                 | 3 s      |
| `npm run test -w backend` (Vitest/Supertest) | 0           | **264 passed**, 0 failed, 0 skipped (12 files)      | 139 passed (8 files) | 5 s      |
| `npm run test -w frontend`                   | **1**       | 107 passed, **1 failed** (`navigation.test.ts:31`)  | 82 passed            | 5 s      |
| `npm run test:tools`                         | 0           | 34 passed                                           | 34 passed            | 4 s      |
| `npm run test:db` (disposable PG 17)         | **1**       | 30 passed, **1 failed** (`tests/db/access.test.ts`) | not run              | 22 s     |
| `npm run test:redis` (disposable Redis)      | 0           | 4 passed                                            | —                    | <10 s    |
| `npm run test:keycloak` (isolated Keycloak)  | 0           | 6 passed                                            | —                    | 16 s     |
| `npm run test:e2e` (isolated stack)          | 0           | 1 passed (Learner/Admin only)                       | —                    | 5 s      |
| `docker compose config --quiet` (deps, app)  | 0 / 0       | valid                                               | —                    | —        |
| Docker image build, gitleaks, coverage       | NOT RUN     | —                                                   | —                    | —        |

**Failure details:**

- **`navigation.test.ts:31`.** The regex `/learner|assign|progress|results/` matches the creator nav path `assigned` (`navigation.ts:81`). The test is wrong, not the navigation, but CI fails either way.
- **`tests/db/access.test.ts:119-133`.**
  - After the expected unique-violation, PostgreSQL aborts the surrounding transaction, so the next statement fails with `25P02`. The test needs a SAVEPOINT (or separate transactions).
  - The duplicate **grant** assertion never ran on real PostgreSQL, so this test was evidently never executed against a database.

**Test quality.**

- **Strengths:**
  - Good negative coverage at the policy and service level (`accessPolicies` 35, `accessService` 40 cases).
  - HTTP tests cover CSRF and Problem Details.
- **Gaps:**
  - No test for concurrent role change and grant (F-01).
  - No test that the dev fixture refuses against a non-dev database (F-02).
  - No live test for Teacher or Creator sign-in (the live review script covers it, but it is not in the repo).
  - Concurrency is tested only with the in-memory store, which cannot show database races.

## 17. Manual functional verification (live, isolated stack)

Script: `review-runs/live/phase2.live.test.ts`, run through Vitest against the real `createApp()`, real Keycloak form sign-in, real Redis sessions and real PostgreSQL, without rollback. **77/77 checks passed** (`review-runs/live/results.json`). Highlights:

- **Admin:**
  - sign-in and portal ✓
  - role assignment ✓
  - REVIEWER refused ✓
  - entitlement authorize and revoke ✓
  - activate/deactivate ✓
  - concurrent last-admin protection ✓
  - audit actions present ✓
- **Teacher:**
  - sign-in and portal ✓
  - create course rejected without entitlement ✓, allowed with one ✓
  - modules ✓
  - SELECTED_MODULES and ENTIRE_COURSE delegation ✓
  - update with history ✓
  - revoke applies on next request ✓
- **Course Creator:**
  - sign-in and portal ✓
  - only the assigned module is visible ✓
  - no publish, delegate or assign rights ✓
  - independent creation with entitlement ✓
  - revoking the entitlement leaves the delegation intact ✓
  - deactivation revokes nothing ✓
  - role removed and re-granted restores nothing (sequential) ✓
- **Learner:**
  - sign-in lands on the learner portal ✓
  - staff APIs refused ✓
  - Sprint 1 learner pages render (demo data, unchanged) ✓
- **Orphaned course confirmed** (P2-37…P2-40): the former owner is still recorded as owner, the owner gets 403 and the Admin 404, and the DB blocks a transfer.

**Additional probes:**

- **Race probe** `review-runs/live/race.mts`: concurrent 25/25 stale grants (13 with a non-Teacher grantor, 12 with a non-Creator recipient); sequential 0/25.
- **NODE_ENV probe:**
  - `db:grant-role` and `db:dev-entitlement` with NODE_ENV unset both succeeded; the result was ACTIVE, `DEVELOPMENT_FIXTURE`, `granted_by_id` NULL.
  - With `NODE_ENV=production` the tool refused, but by crashing in env validation rather than with the intended message.

Publishing, content review and enrolment were **not** tested as workflows, because only their policies exist.

## 18. Regression assessment

- No Sprint 1 test was removed or disabled.
- The baseline suites (139 backend, 82 frontend, 34 tools) are all contained in the branch's larger passing suites. The exception is the modified `navigation.test.ts`, which now fails for a test-only reason.
- The live e2e (Learner→Admin role change, logout, re-login) passes.
- Sprint 1 data is preserved by the migrations (verified).
- The intentional change: the Admin "Course catalogue" demo pages were removed.

## 19. CI/CD and Docker assessment

- `ci.yml` is unchanged and still runs every gate. It triggers on PRs to `main`, so this branch would be checked on PR.
- **Predicted CI outcome** from the executed equivalents: the `quality` job **fails** (format, lint, frontend test), and the `integration` job **fails** at `test:db`.
- Compose files are valid. Image builds and the gitleaks scan were not run locally. **CI must actually run green before approval.**
- **Dev/prod separation:** env validation refuses production without required secrets. The dev CLIs rely only on NODE_ENV (F-02).

## 20. Remaining client decisions

| ID  | Decision                                                                                                                              | Blocking?                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| D-1 | REVIEWER accounts: map to ADMIN or LEARNER                                                                                            | No                                                                             |
| D-2 | Single institution vs multi-tenant now (SaaS direction, CF-10)                                                                        | No for a single-institution pilot; yes before onboarding a second organisation |
| D-3 | Entitlement activation: may Admin activate directly once payments exist? Payment frequency, renewal, manual vs automatic verification | Before the payment phase                                                       |
| D-4 | Admin read-only oversight of course catalogues (currently 404)                                                                        | No                                                                             |
| D-5 | Per-video delegation (CF-2 says "modules/videos")                                                                                     | Before the content phase                                                       |
| D-6 | Learner notification on assignment (handwritten note on CF-3)                                                                         | Before the assignment phase                                                    |
| D-7 | ENTIRE_COURSE covers future versions (Figma marks it "pending client confirmation")                                                   | Before merge (confirm or change)                                               |
| D-8 | Data retention and erasure for never-deleted Phase 2 records                                                                          | Before production data                                                         |
| D-9 | **Course ownership recovery** when an owner leaves (transfer to another Teacher by Admin?)                                            | Yes, needed to fix F-05                                                        |

## 21. Prioritized defect list

> **Confidence:** Confirmed = reproduced by execution; Plausible = reasoned from code, not reproduced.

### F-01 — Concurrent role change and delegation grant leaves an effective stale grant

- **Severity:** HIGH · **Phase:** 2 · **Requirement:** R-08, R-19 · **Merge-blocking:** Yes · **Confidence:** Confirmed
- **Location:** `backend/src/modules/access/application/accessService.ts:526-573` (`grantPermission`), `:706-715` (`checkRecipient`), `:801-857` (`revokeAccessOnRoleChange`); `backend/src/modules/users/infrastructure/prismaUserAdmin.ts:98-143` (`changeRole`); `backend/src/modules/access/domain/policies.ts:186-200` (`isDelegationEffective`); migration lines 203-206 and 321-328 (`ec_user_role`, `ccp_guard`).
- **Evidence:**
  - `grantPermission` reads the Teacher and the recipient without row locks (`tx.getUser`), and the trigger reads roles without locks.
  - `changeRole` lists the "active grants" before the concurrent grant commits, so it never revokes that grant.
  - `isDelegationEffective` never re-checks that the course owner is still a Teacher.
- **Problem:** Under READ COMMITTED, the two transactions interleave: the grant inserts while the role is still valid, the role change scans grants without seeing the uncommitted insert, and both commit.
- **Impact:**
  - **(a) Grantor demoted:** the Creator keeps edit/submit rights on a course whose owner is no longer a Teacher, and no one can revoke them. The owner is not a Teacher, and Admins have no delegation endpoint.
  - **(b) Recipient demoted:** a stale grant is silently restored if COURSE_CREATOR is re-granted. This violates IR §4 ("re-granting the role restores nothing").
- **Reproduction:** `npx tsx ../../review-runs/live/race.mts concurrent` (from `backend/`, disposable DB). Result: 25/25 trials stale; the sequential control gives 0/25.
- **Fix:**
  - In `grantPermission` and `updatePermission`, lock both user rows (`SELECT … FROM "user" WHERE id IN (teacher, creator) ORDER BY id FOR SHARE`) before validating. `changeRole`'s `UPDATE` then serialises with them. Re-check roles after the lock.
  - Defence in depth: make `isDelegationEffective` require that the course owner currently holds TEACHER and is active (load the owner role in `courseResource`).
  - Add an Admin "revoke delegation" capability for recovery.
- **Regression test:** a DB integration test that runs `grantPermission` and `changeRole` concurrently in separate transactions, 20 iterations, and asserts there is no active grant whose grantor is not a TEACHER or whose recipient is not a COURSE_CREATOR.

### F-02 — Development entitlement and role tools can write to the shared/production database

- **Severity:** HIGH · **Phase:** 1 and 2 · **Requirement:** R-17 · **Merge-blocking:** Yes · **Confidence:** Confirmed
- **Location:** `backend/src/modules/access/application/devFixtures.ts:23-25` (`assertDevelopmentFixturesAllowed`); `backend/scripts/dev-entitlement.ts:22-27`; `backend/scripts/grant-role.ts:21-26`; `backend/src/config/env.ts:33` (`NODE_ENV … .default('development')`); `.env.example:8,17-22` (NODE_ENV=development plus Neon URLs); migration `ae_admin_source_chk` (line 186) allows DEVELOPMENT_FIXTURE without an Admin.
- **Problem:** The only safeguard is `NODE_ENV !== 'production'`, which is also the default. The documented and only database is the shared Neon database.
- **Impact:** Any developer or operator with `DATABASE_URL` can mint ACTIVE, non-expiring create+publish entitlements without Admin authorization (`granted_by_id` NULL). Once paid entitlements exist, this becomes a paid-feature bypass. The audit trail records it, but with `actor_id` NULL.
- **Reproduction:** with NODE_ENV unset against the disposable DB: `npx tsx scripts/dev-entitlement.ts --email <teacher> --publish --reason "probe"`. Result: ACTIVE, DEVELOPMENT_FIXTURE, no Admin.
- **Fix:** add a database-side environment marker checked by the `ae_guard` trigger for `DEVELOPMENT_FIXTURE` and by the CLIs; require an explicit opt-in variable; refuse known production hosts. See §10.
- **Regression test:** the fixture is refused when the DB marker is not `development`, even with `NODE_ENV=development`.

### F-03 — CI quality gate fails (format, lint, frontend test)

- **Severity:** HIGH · **Requirement:** R-26 · **Merge-blocking:** Yes · **Confidence:** Confirmed
- **Location:**
  - `frontend/src/features/teacher/pages/TeacherFuturePages.tsx` (Prettier)
  - `backend/src/modules/access/infrastructure/prismaAccessStore.ts:11,14` (unused imports)
  - `backend/tests/support/memoryAccess.ts:78` (`no-this-alias`)
  - `frontend/src/navigation.test.ts:31` vs `navigation.ts:81` (`assigned` matches `/assign/`)
- **Impact:** The PR cannot pass `ci.yml` `quality`. The baseline was green.
- **Fix:** run `prettier --write` on the file, remove the two imports, refactor the alias, and change the test to match whole path segments (for example `/\b(learners?|assignments?|progress|results)\b/` against paths, or an explicit forbidden list).
- **Regression test:** the existing suites.

### F-04 — `tests/db/access.test.ts` fails on real PostgreSQL; the duplicate-grant guarantee is untested

- **Severity:** HIGH · **Requirement:** R-26 · **Merge-blocking:** Yes · **Confidence:** Confirmed
- **Location:** `backend/tests/db/access.test.ts:104-160`, failing at line 133 with `25P02`.
- **Problem:** The test continues inside a transaction that PostgreSQL has already aborted.
- **Impact:** The `integration` CI job fails, and IR §10's "db/access.test.ts (4)" was evidently never run against PostgreSQL.
- **Fix:** wrap each expected violation in `tx.$executeRaw\`SAVEPOINT s\``…`ROLLBACK TO SAVEPOINT s`, or use a separate `inRollback` per assertion.

### F-05 — Courses are orphaned when their owner loses the authoring role; no recovery path

- **Severity:** MEDIUM · **Requirement:** R-07, D-9 · **Merge-blocking:** No, but a client decision is required before Phase 3 · **Confidence:** Confirmed (live P2-37…P2-40)
- **Location:** `policies.ts:254` (`isOwner` requires an authoring role); `accessService.ts:834-836` (revokes the grants only); migration lines 215-218 (`course_guard` blocks owner change); Admin gets 404 by design (`policies.ts:259-261`).
- **Impact:** All course content and history become unreachable through the application once a Teacher leaves or is reassigned, for example when a staff member departs.
- **Fix (after decision):** an audited Admin "transfer ownership" use case. Relax the trigger with a session-local flag set only by that use case, or record transfers in a `course_ownership_transfer` table and keep `course.owner_id` updatable only through it.
- **Regression test:** after a transfer, the new owner has access, the old owner does not, and the audit entry exists.

### F-07 — Two activation paths; direct ACTIVE creation by Admin

- **Severity:** MEDIUM (client decision) · **Requirement:** R-05, R-16, D-3 · **Merge-blocking:** No · **Confidence:** Confirmed
- **Location:** `accessService.ts:414-419` vs `:740-745` (comment claims a single entry point).
- **Impact:** Not a bypass today. After payments exist, an Admin could grant paid capability without payment, which may be intended ("Payment and maintenance" note).
- **Fix:** route all activations through `activatePending`, or document the two paths. Gate direct activation as `ADMIN_OVERRIDE` once payments exist.

### F-08 — Entitlement check outside the write transaction (TOCTOU)

- **Severity:** MEDIUM · **Requirement:** R-18 · **Merge-blocking:** No · **Confidence:** Plausible (not reproduced)
- **Location:** `courseService.ts:84-88` (`loadActor` + `authorizeSystem` before `store.transaction`); `accessService.ts:537` (entitlement read in the transaction but not locked).
- **Impact:** A course create or grant racing an entitlement revoke may commit just after the revoke. The window is narrow, the impact is low (one extra draft course), and there is no privilege persistence, because the next request is denied.
- **Fix:** authorize inside the transaction after `lockUser(user.id)` (`FOR SHARE`).

### F-09 — Denied-attempt auditing is incomplete

- **Severity:** MEDIUM · **Requirement:** R-21 · **Merge-blocking:** No · **Confidence:** Confirmed (code)
- **Location:** `authz.denied` is written only by `accessService.ts:169-187` (grant, update and revoke delegation) and `courseService.ts:202-212` (module create). It is not written for course creation, the entitlement Admin endpoints (`system()` at `accessService.ts:189-193`), or `requireRole` denials in `usersRouter`.
- **Fix:** emit `authz.denied` from a shared helper used by every state-changing use case, or from the guard for `requireRole` on unsafe methods.

### F-10 — OpenAPI `x-implementation` markers incomplete

- **Severity:** LOW · **Confidence:** Confirmed
- **Location:** `docs/openapi.yaml`: `/auth/login` (60), `/auth/oidc/callback` (76), `/auth/logout` (119), `/users/{userId}` (252), `/audit-events` (2272), `/health` (2301), `/ready` (2309) are unmarked; `/health/ready` is missing entirely.
- **Fix:** add the markers (`phase-1` / `sprint-1`) and add a CI script that diffs router paths against the spec.

### F-11 — `activatePending` does not check that the holder is active

- **Severity:** LOW · **Location:** `accessService.ts:765-772`
- **Problem:** `grantEntitlement` checks `isActive` (`:385`); activation does not. There is no effective access because evaluation denies inactive holders, but the two paths are inconsistent.

### F-12 — Entitlement `validFrom` can be arbitrarily back-dated

- **Severity:** LOW · **Location:** `entitlements.ts:122-138`
- **Fix:** limit back-dating, or record it explicitly in the audit entry.

### F-13 — N+1 queries in `GET /courses`

- **Severity:** LOW · **Location:** `courseService.ts:136-147, 245-257`
- **Status:** theoretical; not measured.

### F-14 — Authorization outside the central policy

- **Severity:** LOW · **Location:** `accessService.ts:698-704` (`grantedByMe`).
- **Fix:** add a `delegation.list_granted` system action.

### F-15 — Admin dashboard role counts limited to the first 100 users

- **Severity:** LOW · **Location:** `AdminDashboardPage.tsx:41-61`
- **Fix:** a server-side count endpoint.

### F-16 — Figma deviations not fully documented

- **Severity:** LOW
- **Detail:** see §12. The Course Creators page layout and missing page-level grant action are not listed in IR §11.

### F-17 — Rollback requires manual `_prisma_migrations` edits; never rehearsed

- **Severity:** LOW
- **Fix:** rehearse on a Neon branch and prefer branch restore.

### F-18 — Claimed SQL integrity suite (57 assertions) and substitute runner not in the repository

- **Severity:** INFORMATIONAL
- **Fix:** commit the suite (for example as a `tests/db` file) or remove the claim.

### F-19 – F-22 — Informational decisions

- F-19: ENTIRE_COURSE covers future versions (D-7).
- F-20: `can_view` fixed true.
- F-21: video-level delegation (D-5).
- F-22: single-institution scope (D-2). Adding tenancy later needs `institution_id` on `user` and `course`, a backfill, policy checks in `authorizeSystem`/`authorizeCourse` and in every directory query (`searchCourseCreators`, `GET /users`), and partial uniques per tenant (course code).

## 22. Recommended remediation plan

1. **Before merge (blocking):**
   - F-03 (formatting, lint, test regex)
   - F-04 (savepoints)
   - F-01 (row locks and owner-role re-check, plus the concurrency DB test)
   - F-02 (DB environment marker and CLI hardening)
   - Get client answers on D-7 and D-9.
   - Re-run `npm run check`, `test:db`, `test:keycloak` and `test:e2e`, and confirm CI is green on the PR.
2. **Before Phase 3:**
   - F-05 (ownership transfer, after D-9)
   - F-09 (denied-audit coverage)
   - F-08 (authorize inside the transaction)
   - F-10 (spec markers and a route/spec CI check)
   - Commit live four-role e2e coverage (Teacher and Creator sign-in plus delegation) based on `review-runs/live/phase2.live.test.ts`.
3. **Later / with the related phase:** F-07 (with payments), F-11–F-17, D-1…D-8.

Detailed steps are in `docs/reviews/phase1-phase2-remediation-checklist.md`.

## 23. Final merge-readiness decision

**CHANGES REQUIRED BEFORE MERGE.**

| Approval criterion                                 | Status                                                    |
| -------------------------------------------------- | --------------------------------------------------------- |
| No unresolved CRITICAL/HIGH merge-blocking defects | ❌ F-01, F-02, F-03, F-04                                 |
| Verified authentication for all four roles         | ✅ live                                                   |
| Verified backend authorization                     | ✅ sequential; ❌ under concurrency (F-01)                |
| Verified permission revocation                     | ✅ sequential; ❌ F-01                                    |
| Verified entitlement security                      | ❌ F-02                                                   |
| Successful database migration checks               | ✅                                                        |
| Successful dependency-based tests                  | ❌ frontend unit, `test:db`                               |
| Successful production builds                       | ✅ (Docker images not built)                              |
| No critical regression                             | ✅                                                        |
| No production payment bypass                       | ✅ today (no payments); F-02 bypasses Admin authorization |
| Accurate API documentation                         | ⚠ F-10                                                    |
| Figma deviations documented                        | ⚠ F-16                                                    |
| Unresolved client requirements handled             | ⚠ D-7, D-9 open                                           |

Per the review rules, no implementation file was modified. Fixes await approval.
