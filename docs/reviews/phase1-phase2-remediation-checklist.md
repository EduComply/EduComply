# Phase 1 and Phase 2 Remediation Checklist

Companion to [phase1-phase2-code-review.md](phase1-phase2-code-review.md). Reviewed revision: `feature/role-permission-update` @ `9faeec4`.

Nothing here has been implemented. Each item needs approval before code changes start. Tick an item only when its verification step has passed with real dependencies.

## A. Merge-blocking

### A1. CI quality gate (F-03)

- [ ] Run `npx prettier --write frontend/src/features/teacher/pages/TeacherFuturePages.tsx`.
- [ ] Remove the unused `ModuleRecord` and `VersionRecord` imports in `backend/src/modules/access/infrastructure/prismaAccessStore.ts:11,14`.
- [ ] Replace the `this` alias in `backend/tests/support/memoryAccess.ts:78` (an arrow function or a named reference).
- [ ] Fix `frontend/src/navigation.test.ts:31` so `assigned` (My Assigned Courses) does not match. Assert against a list of forbidden paths (`assignments`, `learners`, `progress`, `assessments`, `results`).
- [ ] **Verify:** `npm run format:check && npm run lint && npm run test -w frontend` all exit 0.

### A2. DB integration test (F-04)

- [ ] In `backend/tests/db/access.test.ts:104-160`, wrap each expected constraint violation in a SAVEPOINT / `ROLLBACK TO SAVEPOINT`, or split it into separate `inRollback` blocks.
- [ ] **Verify:** `npm run test:db` passes against a disposable PostgreSQL. All 31 tests pass, including the duplicate-grant assertion.

### A3. Role change vs delegation race (F-01)

- [ ] In `grantPermission` and `updatePermission` (`accessService.ts`), lock the grantor and recipient `user` rows before validating: `FOR SHARE`, in id order. Re-read the roles after the lock.
- [ ] Add an owner-role check: `courseResource` loads the owner's current role and active flag, and `isDelegationEffective` requires owner = active TEACHER.
- [ ] Add an Admin recovery action to revoke a delegation, policy `delegation.admin_revoke`, audited.
- [ ] Add a DB concurrency test: 20 iterations of concurrent `grantPermission` + `changeRole` (Teacher → LEARNER and Creator → LEARNER) in separate transactions. Assert that no active grant has a non-TEACHER grantor or a non-COURSE_CREATOR recipient.
- [ ] **Verify:** the review probe `review-runs/live/race.mts concurrent` reports 0 stale grants in 25 trials.

### A4. Development tools vs shared database (F-02)

- [ ] Add a database-side environment marker, for example a `deployment_environment` single-row table created by migration with value `production` unless explicitly set.
- [ ] Make `ae_guard` reject `source = 'DEVELOPMENT_FIXTURE'` unless the marker is `development`.
- [ ] `db:dev-entitlement` and `db:grant-role`: require `EDUCOMPLY_ALLOW_DEV_FIXTURES=1` **and** a non-production marker. Refuse `*.neon.tech` hosts unless the branch or database is allow-listed. Print a clear refusal message instead of crashing in env validation.
- [ ] Decide whether `db:grant-role` remains needed against shared environments (it is the only way to bootstrap the first Admin). If so, keep it, but require the opt-in plus a typed confirmation of the target host.
- [ ] **Verify:** with `NODE_ENV` unset and the marker `production`, the dev fixture is refused and no row is written. A direct SQL insert of a `DEVELOPMENT_FIXTURE` row fails.

### A5. Client confirmations required before merge

- [ ] **D-7:** ENTIRE_COURSE grants cover future versions. Confirm, or change to pin to the current version.
- [ ] **D-9:** course ownership recovery policy (an Admin transfer to another Teacher?), so F-05 can be designed.

### A6. Re-verification

- [ ] `npm ci && npm run check` passes.
- [ ] `npm run test:db`, `test:redis`, `test:keycloak` and `test:e2e` pass on disposable infrastructure.
- [ ] Re-run the live four-role script (`review-runs/live/phase2.live.test.ts`): 77/77.
- [ ] Open the PR into `main` and confirm the `quality`, `secrets`, `docker` and `integration` jobs are green **in GitHub Actions**.
- [ ] Second review pass on the fixes.

## B. Before Phase 3

- [ ] **F-05:** audited Admin course-ownership transfer (after D-9). Adjust `course_guard`, and add tests for the old owner, the new owner and the audit entry.
- [ ] **F-09:** write `authz.denied` for every denied state-changing request (course create, entitlement admin endpoints, `requireRole` denials on unsafe methods), through one shared helper.
- [ ] **F-08:** authorize `course.create` and delegation changes inside the transaction, after locking the actor row.
- [ ] **F-10:** add `x-implementation` to `/auth/login`, `/auth/oidc/callback`, `/auth/logout`, `/users/{userId}`, `/audit-events`, `/health` and `/ready`. Document `/health/ready`. Add a CI script comparing router paths with the spec.
- [ ] Commit a live four-role e2e test (Teacher and Creator sign-in, delegation, revocation), based on the review script.
- [ ] **F-18:** commit the 57-assertion SQL integrity suite referenced in `docs/role-permission-update.md` §10, or correct that section.
- [ ] Update `docs/role-permission-update.md` §10 with real test results, replacing the substitute-runner results.

## C. Later / low priority

- [ ] **F-07 (with the payment phase, D-3):** a single activation path, or a separate `ADMIN_OVERRIDE` source with `external_reference`.
- [ ] **F-11:** check `holder.isActive` in `activatePending`.
- [ ] **F-12:** limit or audit back-dated `validFrom`.
- [ ] **F-13:** load the actor once and batch versions and owners in `CourseService.listOwned`.
- [ ] **F-14:** move the `grantedByMe` role check into `policies.ts` (`delegation.list_granted`).
- [ ] **F-15:** server-side role counts for the Admin dashboard.
- [ ] **F-16:** document the Course Creators page deviations from Figma 322:225, or align it (table, page-level "Grant Creator Access", info panels).
- [ ] **F-17:** rehearse the rollback runbook on a Neon branch; prefer branch restore.
- [ ] Track pre-existing `npm audit` findings: `cross-spawn` (critical) and `effect` (high), both through Prisma tooling and both also present on the baseline.
- [ ] Refactoring: split `accessService.ts` (887 lines); share one `requestContext` helper; move the shared access helpers used by `courses` into their own module.

## D. Client decisions to obtain

| ID  | Question                                       | Needed by                    |
| --- | ---------------------------------------------- | ---------------------------- |
| D-1 | REVIEWER accounts → ADMIN or LEARNER?          | Any time                     |
| D-2 | Single institution vs multi-tenant (SaaS)      | Before a second organisation |
| D-3 | Entitlement activation and payment model       | Payment phase                |
| D-4 | Admin read-only course oversight?              | Any time                     |
| D-5 | Per-video delegation?                          | Content phase                |
| D-6 | Learner notification on assignment?            | Assignment phase             |
| D-7 | ENTIRE_COURSE covers future versions?          | **Before merge**             |
| D-8 | Retention and erasure of never-deleted records | Before production data       |
| D-9 | Course ownership recovery when an owner leaves | **Before merge** (design)    |
