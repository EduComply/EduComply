// @vitest-environment jsdom
/**
 * Phase 2 portals (MOCKED fetch with the docs/openapi.yaml v1.1 contracts; real routes, guards
 * and components). Authorization itself is enforced and tested in the backend.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/auth/session';
import { json, ME, mockFetch, renderApp } from '@/test/harness';
import type { CreatorPermission, EffectivePermissions } from './accessApi';

const TEACHER: Me = {
  ...ME,
  id: 'teacher-1',
  displayName: 'Anjali Weerasinghe',
  roles: ['TEACHER'],
  portals: ['teacher'],
  homePath: '/teacher/dashboard',
};
const CREATOR: Me = {
  ...ME,
  id: 'creator-1',
  displayName: 'Ravindu Senanayake',
  roles: ['COURSE_CREATOR'],
  portals: ['creator'],
  homePath: '/creator/dashboard',
};
const ADMIN: Me = {
  ...ME,
  id: 'admin-1',
  roles: ['ADMIN'],
  portals: ['admin'],
  homePath: '/admin/dashboard',
};

const perms = (over: Partial<EffectivePermissions> = {}): EffectivePermissions => ({
  role: 'TEACHER',
  accountActive: true,
  capabilities: ['course.create', 'course.list_owned', 'delegation.directory'],
  entitlement: {
    status: 'ACTIVE',
    effective: true,
    canCreateCourse: true,
    canPublishCourse: true,
    validFrom: '2026-11-01T00:00:00.000Z',
    expiresAt: null,
  },
  independentAccess: false,
  delegatedCourseCount: 0,
  ownedCourseCount: 2,
  ...over,
});
const noEntitlement = perms({
  role: 'COURSE_CREATOR',
  capabilities: ['course.list_owned', 'delegation.list_received'],
  entitlement: {
    status: 'NONE',
    effective: false,
    canCreateCourse: false,
    canPublishCourse: false,
    validFrom: null,
    expiresAt: null,
  },
  ownedCourseCount: 0,
  delegatedCourseCount: 1,
});
const empty = { data: [], page: { nextCursor: null, limit: 50 } };
const GRANT: CreatorPermission = {
  id: 'perm-1',
  courseId: 'course-1',
  courseTitle: 'Inclusive Communication',
  courseCode: 'INCL-201',
  courseStatus: 'DRAFT',
  creator: { id: 'creator-1', displayName: 'Ravindu Senanayake', email: 'r@uni.test' },
  grantedBy: { id: 'teacher-1', displayName: 'Anjali Weerasinghe', email: 'a@uni.test' },
  scopeType: 'SELECTED_MODULES',
  courseVersionId: 'v1',
  modules: [{ id: 'm2', title: 'In practice', sequenceOrder: 2 }],
  canView: true,
  canEditVideos: false,
  canEditQuizzes: true,
  canSubmit: true,
  status: 'ACTIVE',
  grantedAt: '2026-11-20T10:00:00.000Z',
  revokedAt: null,
  revocationReason: null,
  supersedesId: null,
};
const COURSE = {
  id: 'course-1',
  ownerId: 'teacher-1',
  createdById: 'teacher-1',
  courseCode: 'INCL-201',
  title: 'Inclusive Communication',
  description: null,
  status: 'DRAFT',
  archivedAt: null,
  createdAt: '2026-11-01T09:00:00.000Z',
  updatedAt: '2026-11-01T09:00:00.000Z',
  owner: { id: 'teacher-1', displayName: 'Anjali Weerasinghe', email: 'a@uni.test' },
  access: { relation: 'OWNER', actions: ['course.view', 'module.create', 'delegation.manage'] },
  draftVersionId: 'v1',
  latestVersionNumber: 1,
};
const VERSION = {
  id: 'v1',
  courseId: 'course-1',
  versionNumber: 1,
  title: 'Inclusive Communication',
  status: 'DRAFT',
  publishedAt: null,
  restricted: false,
  modules: [
    {
      id: 'm1',
      courseVersionId: 'v1',
      title: 'Understanding',
      description: null,
      sequenceOrder: 1,
    },
    { id: 'm2', courseVersionId: 'v1', title: 'In practice', description: null, sequenceOrder: 2 },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Teacher portal', () => {
  it('dashboard shows real figures and the entitlement status; no simulated learner numbers', async () => {
    mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/me/permissions': () => json(200, perms()),
      '/api/v1/me/granted-creator-permissions': () => json(200, { data: [GRANT] }),
    });
    renderApp('/teacher/dashboard');
    expect(await screen.findByRole('heading', { name: 'Welcome back, Teacher!' })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText('Total courses').nextSibling?.textContent).toBe('2'),
    );
    expect(screen.getByText('Active Course Creators').nextSibling?.textContent).toBe('1');
    expect(screen.getByText('Assigned learners').nextSibling?.textContent).toBe('—');
    expect(screen.getByText('Active')).toBeTruthy();
  });

  it('grants selected-module access with the CSRF token and an exact body', async () => {
    const fetch = mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/courses/course-1': () => json(200, COURSE),
      '/api/v1/courses/course-1/versions/v1': () => json(200, VERSION),
      '/api/v1/courses/course-1/versions/v1/assessment-config': () =>
        json(200, { assessmentConfig: null, editable: true }),
      '/api/v1/courses/course-1/creator-permissions': (_u, init) =>
        init?.method === 'POST' ? json(201, GRANT) : json(200, { data: [] }),
      '/api/v1/course-creators': () =>
        json(200, {
          data: [{ id: 'creator-1', displayName: 'Ravindu Senanayake', email: 'r@uni.test' }],
        }),
    });
    renderApp('/teacher/courses/course-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Grant access' }));
    const dialog = screen.getByRole('dialog', { name: 'Grant Course Creator access' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Search' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Choose' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: /Selected modules/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Module 2: In practice/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Create or edit videos/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Create or edit quizzes/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save permissions' }));
    expect(await screen.findByText(/Access granted to Ravindu Senanayake/)).toBeTruthy();
    const [, init] = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(init!.headers).toMatchObject({ 'X-CSRF-Token': 'csrf-token-123' });
    expect(JSON.parse(String(init!.body))).toEqual({
      creatorId: 'creator-1',
      scopeType: 'SELECTED_MODULES',
      courseVersionId: 'v1',
      moduleIds: ['m2'],
      canView: true,
      canEditVideos: false,
      canEditQuizzes: true,
      canSubmit: true,
    });
  });

  it('My Courses: search and status filters with counts; no invented learner figures', async () => {
    const PUBLISHED = {
      ...COURSE,
      id: 'course-2',
      title: 'Respect at Work',
      courseCode: 'RESP-101',
      status: 'PUBLISHED',
    };
    mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/me/permissions': () => json(200, perms()),
      '/api/v1/courses': () =>
        json(200, { data: [COURSE, PUBLISHED], page: { nextCursor: null, limit: 100 } }),
    });
    renderApp('/teacher/courses');
    const table = await screen.findByRole('table', { name: 'Your courses' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    const filters = screen.getByRole('group', { name: 'Filter by status' });
    expect(within(filters).getByRole('button', { name: 'Published 1' })).toBeTruthy();
    fireEvent.click(within(filters).getByRole('button', { name: 'Draft 1' }));
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText('Inclusive Communication')).toBeTruthy();
    fireEvent.click(within(filters).getByRole('button', { name: 'All 2' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search your courses' }), {
      target: { value: 'resp' },
    });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(
      within(table).getByRole('link', { name: 'View details of Respect at Work' }),
    ).toHaveProperty('pathname', '/teacher/courses/course-2');
    expect(within(table).getAllByText('–').length).toBeGreaterThan(0);
  });

  it('Course Creators page: a table of grants, with "–" for last activity (F-16)', async () => {
    mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/me/granted-creator-permissions': () => json(200, { data: [GRANT] }),
      '/api/v1/courses': () =>
        json(200, { data: [COURSE], page: { nextCursor: null, limit: 100 } }),
    });
    renderApp('/teacher/creators');
    const table = await screen.findByRole('table', { name: /Course Creators with access/ });
    const row = within(table).getAllByRole('row')[1]!;
    expect(within(row).getByText('Ravindu Senanayake')).toBeTruthy();
    expect(within(row).getByText('Inclusive Communication · Module 2')).toBeTruthy();
    expect(within(row).getByText('Active')).toBeTruthy();
    expect(within(row).getByText('–')).toBeTruthy();
    expect(
      within(row).getByRole('link', { name: /View permissions of Ravindu Senanayake/ }),
    ).toHaveProperty('pathname', '/teacher/courses/course-1');
    expect(screen.getByText('What Course Creators can’t see')).toBeTruthy();
  });

  it('grants access from the Course Creators page after choosing a course', async () => {
    const fetch = mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/me/granted-creator-permissions': () => json(200, { data: [] }),
      '/api/v1/courses': () =>
        json(200, { data: [COURSE], page: { nextCursor: null, limit: 100 } }),
      '/api/v1/courses/course-1/versions/v1': () => json(200, VERSION),
      '/api/v1/courses/course-1/creator-permissions': () => json(201, GRANT),
      '/api/v1/course-creators': () =>
        json(200, {
          data: [{ id: 'creator-1', displayName: 'Ravindu Senanayake', email: 'r@uni.test' }],
        }),
    });
    renderApp('/teacher/creators');
    expect(await screen.findByRole('heading', { name: 'No Course Creators yet' })).toBeTruthy();
    const open = screen.getByRole('button', { name: 'Grant Creator Access' });
    await waitFor(() => expect(open).toHaveProperty('disabled', false));
    fireEvent.click(open);
    const dialog = screen.getByRole('dialog', { name: 'Grant Course Creator access' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Search' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Choose' }));
    fireEvent.change(within(dialog).getByLabelText('2. Course'), {
      target: { value: 'course-1' },
    });
    const selected = within(dialog).getByRole('radio', { name: /Selected modules/ });
    await waitFor(() => expect(selected).toHaveProperty('disabled', false));
    fireEvent.click(selected);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Module 1: Understanding/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save permissions' }));
    expect(await screen.findByText(/Access granted to Ravindu Senanayake/)).toBeTruthy();
    const [url, init] = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(url)).toContain('/courses/course-1/creator-permissions');
    expect(JSON.parse(String(init!.body))).toMatchObject({
      creatorId: 'creator-1',
      scopeType: 'SELECTED_MODULES',
      courseVersionId: 'v1',
      moduleIds: ['m1'],
    });
  });

  it('Create Course wizard: basic information, then modules, then review (publish not yet available)', async () => {
    const created = { ...COURSE, id: 'course-new', title: 'Conflict Resolution at Work' };
    const fetch = mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/me/permissions': () => json(200, perms()),
      '/api/v1/courses': (_u, init) =>
        init?.method === 'POST'
          ? json(201, created)
          : json(200, { data: [], page: { nextCursor: null, limit: 100 } }),
      '/api/v1/courses/course-new': () => json(200, created),
      '/api/v1/courses/course-new/versions/v1': () =>
        json(200, { ...VERSION, courseId: 'course-new' }),
    });
    renderApp('/teacher/courses');
    fireEvent.click(await screen.findByRole('link', { name: 'Create new course' }));
    const steps = await screen.findByRole('list', { name: 'Create course steps' });
    expect(
      within(steps).getByText('Basic information').closest('li')!.getAttribute('aria-current'),
    ).toBe('step');
    fireEvent.change(screen.getByLabelText('Course title'), {
      target: { value: 'Conflict Resolution at Work' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next: Course structure' }));
    expect(await screen.findByRole('heading', { name: 'Structure summary' })).toBeTruthy();
    const [, init] = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(JSON.parse(String(init!.body))).toEqual({ title: 'Conflict Resolution at Work' });
    expect(await screen.findByText('2 modules')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Modules' })).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: 'Next: Training content' }));
    expect(await screen.findByText('Training content is not available yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Next: Final assessment' }));
    expect(await screen.findByText('Final assessment is not available yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Next: Review & publish' }));
    expect(await screen.findByRole('heading', { name: 'Review your course' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publish course' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('link', { name: 'Save as draft' }).getAttribute('href')).toBe(
      '/teacher/courses/course-new',
    );
  });

  it('Course Details: hero with real module count and "–" for figures not in the API', async () => {
    mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/courses/course-1': () => json(200, COURSE),
      '/api/v1/courses/course-1/versions/v1': () => json(200, VERSION),
      '/api/v1/courses/course-1/creator-permissions': () => json(200, { data: [] }),
    });
    renderApp('/teacher/courses/course-1');
    expect(await screen.findByRole('heading', { name: 'Inclusive Communication' })).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Modules', { selector: 'dt' })).toBeTruthy());
    const stat = (label: string) =>
      screen.getByText(label, { selector: 'dt' }).parentElement!.querySelector('dd')!.textContent;
    await waitFor(() => expect(stat('Modules')).toBe('2'));
    expect(stat('Assigned learners')).toBe('–');
    expect(stat('Avg. completion')).toBe('–');
    expect(screen.getByText('Module 2 · In practice')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Continue course setup' }).getAttribute('href')).toBe(
      '/teacher/courses/course-1/setup/2',
    );
  });

  it('a course the Teacher cannot see shows "Course not found" (server 404)', async () => {
    mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/courses/other': () =>
        json(404, { code: 'NOT_FOUND', status: 404, title: 'Not Found' }),
    });
    renderApp('/teacher/courses/other');
    expect(await screen.findByRole('heading', { name: 'Course not found' })).toBeTruthy();
  });
});

describe('Course Creator portal', () => {
  it('without an entitlement shows a restricted message and no create button', async () => {
    mockFetch({
      '/api/v1/me': () => json(200, CREATOR),
      '/api/v1/me/permissions': () => json(200, noEntitlement),
      '/api/v1/courses': () => json(200, empty),
    });
    renderApp('/creator/courses');
    expect(await screen.findByText('Course creation is not available.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Create new course' })).toBeNull();
  });

  it('lists delegated courses separately from independent access', async () => {
    mockFetch({
      '/api/v1/me': () => json(200, CREATOR),
      '/api/v1/me/creator-permissions': () => json(200, { data: [GRANT] }),
    });
    renderApp('/creator/assigned');
    expect(await screen.findByRole('link', { name: 'Inclusive Communication' })).toBeTruthy();
    expect(screen.getByText(/Module 2: In practice/)).toBeTruthy();
    expect(screen.getByText('Create or edit quizzes')).toBeTruthy();
    expect(screen.queryByText('Create or edit videos')).toBeNull();
  });

  it('assigned course detail lists only shared modules and what the creator may not do', async () => {
    const DELEGATED = {
      ...COURSE,
      access: { relation: 'DELEGATED', actions: ['course.view'], permission: GRANT },
    };
    mockFetch({
      '/api/v1/me': () => json(200, CREATOR),
      '/api/v1/courses/course-1': () => json(200, DELEGATED),
      '/api/v1/courses/course-1/versions/v1': () =>
        json(200, { ...VERSION, restricted: true, modules: [VERSION.modules[1]] }),
    });
    renderApp('/creator/assigned/course-1');
    expect(await screen.findByText('Module 2 · In practice', { exact: false })).toBeTruthy();
    expect(screen.queryByText(/Understanding/)).toBeNull();
    expect(screen.getByText(/Other modules of this course are not shared/)).toBeTruthy();
    const rows = within(screen.getByRole('list', { name: 'Your permissions' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent?.trim());
    expect(rows).toContain('Allowed: View content');
    expect(rows).toContain('Not allowed: Create or edit videos');
    expect(rows).toContain('Not allowed: Publish the course');
  });

  it('assigned course cards show the Teacher and filter by search', async () => {
    const OTHER = {
      ...GRANT,
      id: 'perm-2',
      courseId: 'course-9',
      courseTitle: 'Respect at Work',
      courseCode: 'RESP-101',
      scopeType: 'ENTIRE_COURSE' as const,
      modules: [],
    };
    mockFetch({
      '/api/v1/me': () => json(200, CREATOR),
      '/api/v1/me/creator-permissions': () => json(200, { data: [GRANT, OTHER] }),
    });
    renderApp('/creator/assigned');
    const list = await screen.findByRole('list', { name: 'Assigned courses' });
    expect(within(list).getAllByText('Teacher: Anjali Weerasinghe', { exact: false })).toHaveLength(
      2,
    );
    expect(within(list).getByText('Entire course')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search your assigned courses' }), {
      target: { value: 'respect' },
    });
    expect(screen.queryByRole('link', { name: 'Inclusive Communication' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Respect at Work' })).toBeTruthy();
  });
});

describe('Admin entitlement management', () => {
  it('authorizes course creation for a Course Creator (no payment fields)', async () => {
    const creatorUser = {
      ...CREATOR,
      roles: ['COURSE_CREATOR'],
      userType: 'STAFF',
    };
    const fetch = mockFetch({
      '/api/v1/me': () => json(200, ADMIN),
      '/api/v1/users/creator-1': () => json(200, creatorUser),
      '/api/v1/audit-events': () => json(200, empty),
      '/api/v1/users/creator-1/entitlements': (_u, init) =>
        init?.method === 'POST' ? json(201, {}) : json(200, { data: [] }),
    });
    renderApp('/admin/users/creator-1');
    expect(await screen.findByText(/Independent access/)).toBeTruthy();
    fireEvent.change(
      screen.getByLabelText(/^Reason \(required, recorded/, { selector: '#ent-reason' }),
      {
        target: { value: 'Annual plan approved' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Authorize access' }));
    await waitFor(() => expect(fetch.mock.calls.some(([, i]) => i?.method === 'POST')).toBe(true));
    const [, init] = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(JSON.parse(String(init!.body))).toEqual({
      canCreateCourse: true,
      canPublishCourse: true,
      activate: true,
      expiresAt: null,
      reason: 'Annual plan approved',
    });
  });

  it('Teachers, Creators and Learners cannot open the entitlement pages', async () => {
    for (const me of [TEACHER, CREATOR, ME]) {
      cleanup();
      mockFetch({ '/api/v1/me': () => json(200, me) });
      renderApp('/admin/entitlements');
      expect(
        await screen.findByRole('heading', { name: "You don't have access to this area" }),
      ).toBeTruthy();
    }
  });
});
