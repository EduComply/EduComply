import { env } from './config/env.js';
import {
  AccessService,
  revokeAccessOnRoleChange,
} from './modules/access/application/accessService.js';
import { systemClock } from './modules/access/application/ports.js';
import {
  accessTxFor,
  PrismaAccessStore,
} from './modules/access/infrastructure/prismaAccessStore.js';
import { CourseService } from './modules/courses/application/courseService.js';
import { PublishService } from './modules/courses/application/publishService.js';
import { SegmentService } from './modules/courses/application/segmentService.js';
import { ContentReviewService } from './modules/contentReview/application/contentReviewService.js';
import { PrismaContentReviewStore } from './modules/contentReview/infrastructure/prismaContentReviewStore.js';
import { VideoService } from './modules/courses/application/videoService.js';
import { LessonQuizService } from './modules/lessonQuizzes/application/lessonQuizService.js';
import { PrismaLessonQuizStore } from './modules/lessonQuizzes/infrastructure/prismaLessonQuizStore.js';
import { CheckpointService } from './modules/checkpoints/application/checkpointService.js';
import { PrismaCheckpointStore } from './modules/checkpoints/infrastructure/prismaCheckpointStore.js';
import { QuestionBankService } from './modules/questionBanks/application/questionBankService.js';
import { PrismaQuestionBankStore } from './modules/questionBanks/infrastructure/prismaQuestionBankStore.js';
import { EnrolmentService } from './modules/enrolments/application/enrolmentService.js';
import { PrismaEnrolmentStore } from './modules/enrolments/infrastructure/prismaEnrolmentStore.js';
import { PrismaAuditQuery } from './modules/audit/infrastructure/prismaAuditQuery.js';
import type { AuditQueryService } from './modules/audit/application/auditQuery.js';
import { AuthService } from './modules/auth/application/authService.js';
import type { IdentityProvider, UserDirectory } from './modules/auth/application/ports.js';
import {
  OidcIdentityProvider,
  UnconfiguredIdentityProvider,
} from './modules/auth/infrastructure/oidcIdentityProvider.js';
import {
  RedisLoginStateRepository,
  RedisSessionRepository,
} from './modules/auth/infrastructure/redisSessionRepositories.js';
import type { CookiePolicy } from './modules/auth/presentation/cookies.js';
import type { UserAdminService } from './modules/users/application/userAdmin.js';
import {
  PrismaUserAdmin,
  type AccessLossHandler,
} from './modules/users/infrastructure/prismaUserAdmin.js';
import { PrismaUserDirectory } from './modules/users/infrastructure/prismaUserDirectory.js';
import type { RateLimitStore } from './shared/http/rateLimit.js';
import { getPrisma } from './shared/infrastructure/database/prisma.js';
import { getRedis } from './shared/infrastructure/redis/redis.js';
import { createRedisRateLimitStore } from './shared/infrastructure/redis/stores.js';
import type { TtlStoreClient } from './shared/infrastructure/redis/ttlStore.js';

/** Everything the HTTP layer needs. Tests build this with fakes; the app uses real adapters. */
export interface AppModules {
  auth: AuthService;
  userAdmin: UserAdminService;
  auditQuery: AuditQueryService;
  /** Phase 2: entitlements, delegation and effective permissions. */
  access: AccessService;
  /** Phase 2: minimum course ownership, versions and modules. */
  courses: CourseService;
  /** Sprint 2 (SCRUM-17): video lessons inside modules. */
  videos: VideoService;
  /** Sprint 2 (SCRUM-61): sensitive video segments. */
  segments: SegmentService;
  /** Sprint 2 (SCRUM-58): publishing course versions. */
  publishing: PublishService;
  /** Sprint 2 (SCRUM-57): content submission and Teacher review. */
  reviews: ContentReviewService;
  /** Sprint 2 (SCRUM-18): course-owned reusable question banks. */
  questionBanks: QuestionBankService;
  /** Sprint 2 (SCRUM-59): pre-video and post-video quizzes of video lessons. */
  lessonQuizzes: LessonQuizService;
  /** Sprint 2 (SCRUM-60): checkpoint questions at video timestamps. */
  checkpoints: CheckpointService;
  /** Sprint 2 (SCRUM-20): learner assignment, My Courses and notifications. */
  enrolments: EnrolmentService;
  rateLimitStore: RateLimitStore;
  cookiePolicy: CookiePolicy;
  appOrigin: string;
  redirectUri: string;
}

/**
 * Role-change hook for PrismaUserAdmin / grant-role: revokes delegated grants and open
 * entitlements in the same transaction as the role change (audited).
 */
export const revokeOnRoleChange: AccessLossHandler = (tx, input) =>
  revokeAccessOnRoleChange(accessTxFor(tx), input, systemClock, {
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(input.ip ? { ip: input.ip } : {}),
  });

export function createIdentityProvider(): IdentityProvider {
  if (!env.oidcConfigured) return new UnconfiguredIdentityProvider();
  return new OidcIdentityProvider({
    issuer: env.OIDC_ISSUER!,
    clientId: env.OIDC_CLIENT_ID!,
    clientSecret: env.OIDC_CLIENT_SECRET!,
    redirectUri: env.OIDC_REDIRECT_URI!,
    postLogoutRedirectUri: env.postLogoutRedirectUri,
    scopes: env.OIDC_SCOPES,
    ...(env.OIDC_INTERNAL_URL ? { internalUrl: env.OIDC_INTERNAL_URL } : {}),
  });
}

/**
 * Composition root. Nothing connects here: Redis and Prisma clients are resolved on first
 * use, so the app can start (and report readiness) while a dependency is still down.
 */
export function createDefaultModules(
  overrides: { users?: UserDirectory; idp?: IdentityProvider } = {},
): AppModules {
  const redis = (): TtlStoreClient => getRedis();
  const accessStore = new PrismaAccessStore(getPrisma);
  const access = new AccessService(accessStore, systemClock);
  return {
    auth: new AuthService({
      idp: overrides.idp ?? createIdentityProvider(),
      users: overrides.users ?? new PrismaUserDirectory(getPrisma),
      sessions: new RedisSessionRepository(redis),
      loginStates: new RedisLoginStateRepository(redis),
    }),
    userAdmin: new PrismaUserAdmin(getPrisma, revokeOnRoleChange),
    auditQuery: new PrismaAuditQuery(getPrisma),
    access,
    courses: new CourseService(accessStore, systemClock, (db, list) =>
      access.permissionViews(db, list),
    ),
    videos: new VideoService(accessStore, systemClock),
    segments: new SegmentService(accessStore, systemClock),
    publishing: new PublishService(accessStore, systemClock),
    reviews: new ContentReviewService(
      new PrismaContentReviewStore(getPrisma, accessStore),
      systemClock,
    ),
    questionBanks: new QuestionBankService(
      new PrismaQuestionBankStore(getPrisma, accessStore),
      systemClock,
    ),
    lessonQuizzes: new LessonQuizService(
      new PrismaLessonQuizStore(getPrisma, accessStore),
      systemClock,
    ),
    checkpoints: new CheckpointService(
      new PrismaCheckpointStore(getPrisma, accessStore),
      systemClock,
    ),
    enrolments: new EnrolmentService(new PrismaEnrolmentStore(getPrisma, accessStore), systemClock),
    rateLimitStore: createRedisRateLimitStore(),
    cookiePolicy: { secure: env.cookieSecure },
    appOrigin: env.APP_ORIGIN,
    redirectUri: env.OIDC_REDIRECT_URI ?? `${env.APP_ORIGIN}/api/v1/auth/oidc/callback`,
  };
}
