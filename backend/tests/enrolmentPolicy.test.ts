/**
 * SCRUM-20 policies (pure, no database): who may assign learners, pick them from the
 * directory, read "My Courses" and their own notifications.
 */
import { describe, expect, it } from 'vitest';
import { evaluateEntitlement } from '../src/modules/access/domain/entitlements.js';
import {
  authorizeCourse,
  authorizeSystem,
  type Actor,
  type CourseScope,
} from '../src/modules/access/domain/policies.js';
import { assignedNotification } from '../src/modules/enrolments/application/enrolmentService.js';
import type { StoredRoleName } from '../src/modules/users/domain/roles.js';

const NOW = new Date('2026-12-12T10:00:00.000Z');

function actor(id: string, role: StoredRoleName, entitled = false, isActive = true): Actor {
  const ent = entitled
    ? {
        id: `ent-${id}`,
        userId: id,
        status: 'ACTIVE' as const,
        source: 'ADMIN_AUTHORIZATION' as const,
        canCreateCourse: true,
        canPublishCourse: false,
        validFrom: new Date(NOW.getTime() - 1000),
        expiresAt: null,
        grantedAt: NOW,
        grantedById: 'admin',
        grantReason: 'test',
        activatedAt: NOW,
        activatedById: 'admin',
        revokedAt: null,
        revokedById: null,
        revocationReason: null,
      }
    : null;
  return { id, role, isActive, entitlement: evaluateEntitlement(ent, { role, isActive }, NOW) };
}

const published: CourseScope = {
  id: 'c1',
  ownerId: 'teacher',
  ownerRole: 'TEACHER',
  status: 'PUBLISHED',
};

describe('learner.assign', () => {
  it('only the entitled owner of a PUBLISHED course assigns', () => {
    expect(
      authorizeCourse(actor('teacher', 'TEACHER', true), 'learner.assign', { course: published }),
    ).toMatchObject({ allowed: true, relation: 'OWNER' });
    expect(
      authorizeCourse(actor('teacher', 'TEACHER', true), 'learner.assign', {
        course: { ...published, status: 'DRAFT' },
      }),
    ).toMatchObject({ status: 403, reason: 'COURSE_NOT_PUBLISHED' });
    expect(
      authorizeCourse(actor('teacher', 'TEACHER', true), 'learner.assign', {
        course: { ...published, status: 'ARCHIVED' },
      }),
    ).toMatchObject({ status: 403, reason: 'COURSE_ARCHIVED' });
    expect(
      authorizeCourse(actor('teacher', 'TEACHER'), 'learner.assign', { course: published }),
    ).toMatchObject({ status: 403, reason: 'ENTITLEMENT_REQUIRED' });
  });

  it('Admins, Learners and other Teachers: not found; delegates: forbidden', () => {
    for (const who of [
      actor('admin', 'ADMIN'),
      actor('l', 'LEARNER'),
      actor('t2', 'TEACHER', true),
    ]) {
      expect(authorizeCourse(who, 'learner.assign', { course: published })).toMatchObject({
        status: 404,
      });
    }
    expect(
      authorizeCourse(actor('creator', 'COURSE_CREATOR'), 'learner.assign', {
        course: published,
        delegation: {
          id: 'p',
          courseId: 'c1',
          creatorId: 'creator',
          scopeType: 'ENTIRE_COURSE',
          courseVersionId: null,
          moduleIds: [],
          canView: true,
          canEditVideos: true,
          canEditQuizzes: true,
          canSubmit: true,
          revokedAt: null,
        },
      }),
    ).toMatchObject({ status: 403, reason: 'DELEGATE_NOT_PERMITTED' });
  });
});

describe('system actions for assignment and notifications', () => {
  it('learner.directory: entitled Teachers and Course Creators only', () => {
    expect(authorizeSystem(actor('t', 'TEACHER', true), 'learner.directory').allowed).toBe(true);
    expect(authorizeSystem(actor('c', 'COURSE_CREATOR', true), 'learner.directory').allowed).toBe(
      true,
    );
    expect(authorizeSystem(actor('t', 'TEACHER'), 'learner.directory')).toMatchObject({
      reason: 'ENTITLEMENT_REQUIRED',
    });
    for (const role of ['ADMIN', 'LEARNER', 'REVIEWER'] as const) {
      expect(authorizeSystem(actor('x', role), 'learner.directory')).toMatchObject({
        reason: 'ROLE_NOT_ALLOWED',
      });
    }
  });

  it('enrolment.list_own: learners only; notification.list_own: every active account', () => {
    expect(authorizeSystem(actor('l', 'LEARNER'), 'enrolment.list_own').allowed).toBe(true);
    for (const role of ['ADMIN', 'TEACHER', 'COURSE_CREATOR', 'REVIEWER'] as const) {
      expect(authorizeSystem(actor('x', role, true), 'enrolment.list_own').allowed).toBe(false);
    }
    for (const role of ['ADMIN', 'TEACHER', 'COURSE_CREATOR', 'LEARNER', 'REVIEWER'] as const) {
      expect(authorizeSystem(actor('x', role), 'notification.list_own').allowed).toBe(true);
      expect(
        authorizeSystem(actor('x', role, false, false), 'notification.list_own'),
      ).toMatchObject({ reason: 'ACCOUNT_INACTIVE' });
    }
  });

  it('the notification text is exactly what the client asked for', () => {
    expect(assignedNotification('Fire Safety')).toEqual({
      title: 'Course assigned',
      body: 'You have been assigned Fire Safety',
    });
  });
});
