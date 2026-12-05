// @vitest-environment jsdom
/**
 * Admin portal (MOCKED fetch with the real API contracts; real routes and components).
 * The backend authorisation itself is covered by backend/tests (auth, db and live suites).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/auth/session';
import { json, ME, mockFetch, renderApp, unauthorized, type RouteHandler } from '@/test/harness';
import type { AdminUser, AuditEvent } from './adminApi';

const ADMIN: Me = {
  ...ME,
  id: 'admin-0001',
  displayName: 'Ada Admin',
  email: 'ada@uni.test',
  roles: ['ADMIN'],
  portals: ['admin'],
  homePath: '/admin/dashboard',
};
const REVIEWER: Me = { ...ADMIN, id: 'rev-0001', displayName: 'Rae Reviewer', roles: ['REVIEWER'] };

const user = (over: Partial<AdminUser>): AdminUser => ({
  id: '0190f0a0-0000-7000-8000-00000000000a',
  displayName: 'Lea Learner',
  email: 'learner1@educomply.test',
  roles: ['LEARNER'],
  userType: 'STUDENT',
  department: null,
  institutionalId: 'LIT-2026-0148',
  isActive: true,
  lastLoginAt: '2026-11-04T08:30:00.000Z',
  createdAt: '2026-11-01T09:00:00.000Z',
  updatedAt: '2026-11-04T08:30:00.000Z',
  ...over,
});
const LEA = user({});
const BO = user({
  id: '0190f0a0-0000-7000-8000-00000000000b',
  displayName: 'Bo Inactive',
  email: 'bo@uni.test',
  roles: ['REVIEWER'],
  isActive: false,
  lastLoginAt: null,
});
const page = <T,>(data: T[], nextCursor: string | null = null) => ({
  data,
  page: { nextCursor, limit: 25 },
});
const EVENTS: AuditEvent[] = [
  {
    id: '12',
    at: '2026-11-04T09:00:00.000Z',
    actorId: ADMIN.id,
    action: 'user.role_changed',
    targetType: 'user',
    targetId: LEA.id,
    reason: 'Sprint 1 reviewer',
    metadata: { from: 'LEARNER', to: 'REVIEWER' },
    requestId: 'r1',
    ipHash: 'x',
  },
  {
    id: '11',
    at: '2026-11-04T08:30:00.000Z',
    actorId: LEA.id,
    action: 'auth.login',
    targetType: 'user',
    targetId: LEA.id,
    reason: null,
    metadata: null,
    requestId: 'r0',
    ipHash: 'x',
  },
];

function setup(me: Me, extra: Record<string, RouteHandler> = {}) {
  return mockFetch({
    '/api/v1/me': () => json(200, me),
    '/api/v1/users': () => json(200, page([LEA, BO])),
    '/api/v1/audit-events': () => json(200, page(EVENTS)),
    [`/api/v1/users/${LEA.id}`]: () => json(200, LEA),
    ...extra,
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('access control', () => {
  it('learners are rejected from every admin route', async () => {
    setup(ME);
    renderApp('/admin/dashboard');
    expect(
      await screen.findByRole('heading', { name: "You don't have access to this area" }),
    ).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Admin portal' })).toBeNull();
  });

  it('anonymous users must sign in', async () => {
    mockFetch({ '/api/v1/me': unauthorized });
    renderApp('/admin/users');
    expect(await screen.findByRole('heading', { name: 'Sign in to continue' })).toBeTruthy();
  });

  it('reviewers get the reviewer navigation and cannot open ADMIN-only pages', async () => {
    const fetch = setup(REVIEWER);
    renderApp('/admin/dashboard');
    const nav = await screen.findByRole('navigation', { name: 'Admin portal' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Dashboard', 'Monitoring', 'Reports', 'Activity Logs', 'Profile']);
    expect(screen.getAllByText('Reviewer (legacy)').length).toBeGreaterThan(0);
    // Reviewers never call the ADMIN-only users API from the dashboard.
    expect(fetch.mock.calls.some(([u]) => String(u).startsWith('/api/v1/users'))).toBe(false);
  });

  it('a reviewer opening /admin/users directly sees the access-denied screen', async () => {
    setup(REVIEWER);
    renderApp('/admin/users');
    expect(await screen.findByText('This section requires the ADMIN role.')).toBeTruthy();
  });
});

describe('admin dashboard', () => {
  it('shows live user and role figures, real recent activity and shortcuts (no demo data)', async () => {
    setup(ADMIN);
    renderApp('/admin/dashboard');
    expect(await screen.findByRole('heading', { name: 'Welcome, Ada' })).toBeTruthy();
    expect(screen.getAllByText('Admin').length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(screen.getByText('Registered users').nextSibling?.textContent).toBe('2'),
    );
    expect(screen.getByText('Active learners').nextSibling?.textContent).toBe('1');
    expect(screen.queryByText('Courses (demo)')).toBeNull();
    expect(
      screen.queryAllByRole('note').some((n) => n.textContent?.includes('Demonstration data')),
    ).toBe(false);
    expect(await screen.findByText('Role changed: LEARNER → REVIEWER')).toBeTruthy();
    expect(screen.getByText(/Ada Admin ·/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /User management/ }).getAttribute('href')).toBe(
      '/admin/users',
    );
    expect(screen.getByRole('link', { name: /Access entitlements/ }).getAttribute('href')).toBe(
      '/admin/entitlements',
    );
    expect(screen.getByRole('link', { name: /Access control/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Training management/ })).toBeNull();
  });

  it('shows an error state with retry when activity cannot load', async () => {
    let fail = true;
    setup(ADMIN, {
      '/api/v1/audit-events': () =>
        fail
          ? json(500, { code: 'INTERNAL_ERROR', status: 500, title: 'x' })
          : json(200, page(EVENTS)),
    });
    renderApp('/admin/dashboard');
    expect(await screen.findByRole('heading', { name: 'Activity unavailable' })).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Role changed: LEARNER → REVIEWER')).toBeTruthy();
  });
});

describe('users', () => {
  it('lists real users with roles and account status', async () => {
    setup(ADMIN);
    renderApp('/admin/users');
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Lea Learner')).toBeTruthy();
    expect(within(table).getByText('learner1@educomply.test')).toBeTruthy();
    expect(within(table).getByText('Reviewer (legacy)')).toBeTruthy();
    expect(within(table).getByText('Inactive')).toBeTruthy();
    expect(within(table).getByText('Never')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View Lea Learner' }).getAttribute('href')).toBe(
      `/admin/users/${LEA.id}`,
    );
  });

  it('offers the four roles and the legacy role as filters, plus an account status filter', async () => {
    const fetch = setup(ADMIN);
    renderApp('/admin/users');
    await screen.findByRole('table');
    const options = within(screen.getByRole('combobox', { name: 'Filter by role' }))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual([
      'All roles',
      'Admin',
      'Teacher',
      'Course Creator',
      'Learner',
      'Reviewer (legacy)',
    ]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by account status' }), {
      target: { value: 'inactive' },
    });
    await waitFor(() =>
      expect(fetch.mock.calls.map(([u]) => String(u))).toContain(
        '/api/v1/users?status=inactive&limit=25',
      ),
    );
  });

  it('sends search and role filters to GET /users', async () => {
    const fetch = setup(ADMIN);
    renderApp('/admin/users');
    await screen.findByRole('table');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search by name or email' }), {
      target: { value: 'lea' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by role' }), {
      target: { value: 'ADMIN' },
    });
    await waitFor(() =>
      expect(fetch.mock.calls.map(([u]) => String(u))).toContain(
        '/api/v1/users?q=lea&role=ADMIN&limit=25',
      ),
    );
  });

  it('shows an empty state and an error state', async () => {
    let mode: 'empty' | 'error' = 'empty';
    setup(ADMIN, {
      '/api/v1/users': () =>
        mode === 'empty'
          ? json(200, page([]))
          : json(503, { code: 'SERVICE_UNAVAILABLE', status: 503, title: 'x', detail: 'Down' }),
    });
    const view = renderApp('/admin/users');
    expect(await screen.findByRole('heading', { name: 'No users found' })).toBeTruthy();
    view.unmount();
    mode = 'error';
    renderApp('/admin/users');
    expect(await screen.findByRole('heading', { name: 'Users could not be loaded' })).toBeTruthy();
  });

  it('a 401 from the API (expired session) shows the session-expired screen', async () => {
    let meStatus = 200;
    mockFetch({
      '/api/v1/me': () => (meStatus === 200 ? json(200, ADMIN) : unauthorized()),
      '/api/v1/users': () => {
        meStatus = 401;
        return unauthorized();
      },
    });
    renderApp('/admin/users');
    expect(await screen.findByRole('heading', { name: 'Your session has expired' })).toBeTruthy();
  });

  it('learners page lists only learners with learner columns', async () => {
    const fetch = setup(ADMIN, { '/api/v1/users': () => json(200, page([LEA])) });
    renderApp('/admin/learners');
    const table = await screen.findByRole('table');
    expect(within(table).getByText('LIT-2026-0148')).toBeTruthy();
    expect(within(table).getByText('Enrolments arrive in Sprint 2')).toBeTruthy();
    expect(fetch.mock.calls.map(([u]) => String(u))).toContain(
      '/api/v1/users?role=LEARNER&limit=25',
    );
    expect(screen.queryByRole('combobox', { name: 'Filter by role' })).toBeNull();
  });
});

describe('user detail and role changes', () => {
  it('shows real user details and account activity', async () => {
    setup(ADMIN);
    renderApp(`/admin/users/${LEA.id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'User details' })).toBeTruthy();
    expect(await screen.findByText('Lea Learner')).toBeTruthy();
    expect(screen.getByText('LIT-2026-0148')).toBeTruthy();
    expect(screen.getByText('Student')).toBeTruthy();
    expect(await screen.findByText('“Sprint 1 reviewer”', { exact: false })).toBeTruthy();
  });

  it('changes a role after confirmation, sending the CSRF token and reason', async () => {
    const patched = { ...LEA, roles: ['TEACHER'], updatedAt: '2026-11-04T10:00:00.000Z' };
    const fetch = setup(ADMIN, {
      [`/api/v1/users/${LEA.id}/roles`]: () => json(200, patched),
    });
    renderApp(`/admin/users/${LEA.id}`);
    await screen.findByText('Lea Learner');

    const submit = screen.getByRole('button', { name: 'Change role…' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('radio', { name: /Reviewer/ })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /^Teacher/ }));
    fireEvent.change(screen.getByLabelText(/Reason for the change/), {
      target: { value: 'Wellbeing teacher' },
    });
    fireEvent.click(submit);

    const dialog = screen.getByRole('alertdialog', { name: 'Confirm role change' });
    expect(dialog.textContent).toContain('from Learner to Teacher');
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make Teacher' }));

    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByText(/Role changed from Learner to Teacher/)).toBeTruthy();
    const [, init] = fetch.mock.calls.find(([, i]) => i?.method === 'PATCH')!;
    expect(init).toMatchObject({ method: 'PATCH', credentials: 'include' });
    expect(init!.headers).toMatchObject({
      'X-CSRF-Token': 'csrf-token-123',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(init!.body))).toEqual({
      roles: ['TEACHER'],
      reason: 'Wellbeing teacher',
    });
  });

  it('cancelling the confirmation sends nothing; ADMIN grants show a warning', async () => {
    const fetch = setup(ADMIN);
    renderApp(`/admin/users/${LEA.id}`);
    await screen.findByText('Lea Learner');
    fireEvent.click(screen.getByRole('radio', { name: /^Admin/ }));
    fireEvent.change(screen.getByLabelText(/Reason for the change/), {
      target: { value: 'Needs admin' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change role…' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('Grant only to trusted staff');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });

  it.each([
    ['CSRF_INVALID', 403, 'Your security token expired'],
    ['LAST_ADMIN', 409, 'last active administrator'],
    ['FORBIDDEN', 403, 'You do not have permission'],
  ])(
    'shows the API error %s without changing the displayed role',
    async (code, status, message) => {
      setup(ADMIN, {
        [`/api/v1/users/${LEA.id}/roles`]: () => json(status, { code, status, title: 'x' }),
      });
      renderApp(`/admin/users/${LEA.id}`);
      await screen.findByText('Lea Learner');
      fireEvent.click(screen.getByRole('radio', { name: /^Course Creator/ }));
      fireEvent.change(screen.getByLabelText(/Reason for the change/), {
        target: { value: 'Valid reason' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Change role…' }));
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Make Course Creator',
        }),
      );
      expect((await screen.findByRole('alert')).textContent).toContain(message);
      expect(screen.getByText('(current)').closest('label')?.textContent).toContain('Learner');
    },
  );

  it('administrators cannot change their own role', async () => {
    const SELF = user({ id: ADMIN.id, displayName: 'Ada Admin', roles: ['ADMIN'] });
    setup(ADMIN, { [`/api/v1/users/${ADMIN.id}`]: () => json(200, SELF) });
    renderApp(`/admin/users/${ADMIN.id}`);
    expect(await screen.findByText(/You cannot change your own role/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change role…' })).toBeNull();
  });

  it('a legacy REVIEWER account is flagged and can be moved to one of the four roles', async () => {
    setup(ADMIN, { [`/api/v1/users/${BO.id}`]: () => json(200, BO) });
    renderApp(`/admin/users/${BO.id}`);
    expect(await screen.findByText(/holds the legacy REVIEWER role/)).toBeTruthy();
    expect(screen.getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual([
      'ADMIN',
      'TEACHER',
      'COURSE_CREATOR',
      'LEARNER',
    ]);
  });

  it('deactivates an account after confirmation with a reason (CSRF, audited)', async () => {
    const fetch = setup(ADMIN, {
      [`/api/v1/users/${LEA.id}/status`]: () => json(200, { ...LEA, isActive: false }),
    });
    renderApp(`/admin/users/${LEA.id}`);
    await screen.findByText('Lea Learner');
    const submit = screen.getByRole('button', { name: 'Deactivate account…' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^Reason \(required/), {
      target: { value: 'Left the course' },
    });
    fireEvent.click(submit);
    const dialog = screen.getByRole('alertdialog', { name: 'Deactivate account' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));
    expect(await screen.findByText(/Account deactivated/)).toBeTruthy();
    const [, init] = fetch.mock.calls.find(([u]) => String(u).endsWith('/status'))!;
    expect(init!.headers).toMatchObject({ 'X-CSRF-Token': 'csrf-token-123' });
    expect(JSON.parse(String(init!.body))).toEqual({ isActive: false, reason: 'Left the course' });
  });

  it('administrators cannot deactivate themselves', async () => {
    const SELF = user({ id: ADMIN.id, displayName: 'Ada Admin', roles: ['ADMIN'] });
    setup(ADMIN, { [`/api/v1/users/${ADMIN.id}`]: () => json(200, SELF) });
    renderApp(`/admin/users/${ADMIN.id}`);
    expect(await screen.findByText('You cannot deactivate your own account.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Deactivate account…' })).toBeNull();
  });

  it('shows not found for an unknown user', async () => {
    setup(ADMIN, {
      '/api/v1/users/missing': () =>
        json(404, { code: 'NOT_FOUND', status: 404, title: 'Not Found' }),
    });
    renderApp('/admin/users/missing');
    expect(await screen.findByRole('heading', { name: 'User not found' })).toBeTruthy();
  });
});

describe('admin shell', () => {
  it('sidebar lists all admin sections for ADMIN and marks the active page', async () => {
    setup(ADMIN);
    renderApp('/admin/dashboard');
    const nav = await screen.findByRole('navigation', { name: 'Admin portal' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual([
      'Dashboard',
      'User Management',
      'Access Entitlements',
      'Access Control',
      'Learner Management',
      'Monitoring',
      'Certificates',
      'Payments',
      'Reports',
      'Activity Logs',
      'Profile',
    ]);
    fireEvent.click(within(nav).getByRole('link', { name: 'Monitoring' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Monitoring' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'Monitoring' }).getAttribute('aria-current')).toBe(
      'page',
    );
  });

  it('responsive menu toggles and the avatar opens the administrator profile', async () => {
    setup(ADMIN);
    renderApp('/admin/dashboard');
    const menu = await screen.findByRole('button', { name: 'Open menu' });
    fireEvent.click(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Close menu' }));
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('link', { name: /Ada Admin \(ADMIN\)/ }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Administrator profile' }),
    ).toBeTruthy();
    expect(screen.getAllByText('ada@uni.test').length).toBeGreaterThan(0);
  });

  it('logs out with the CSRF token', async () => {
    const idpLogoutUrl = 'http://localhost:8080/realms/educomply/protocol/openid-connect/logout';
    const fetch = setup(ADMIN, { '/api/v1/auth/logout': () => json(200, { idpLogoutUrl }) });
    const { navigate } = renderApp('/admin/dashboard');
    fireEvent.click(await screen.findByRole('button', { name: 'Log out' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(idpLogoutUrl));
    const [, init] = fetch.mock.calls.find(([u]) => u === '/api/v1/auth/logout')!;
    expect(init!.headers).toMatchObject({ 'X-CSRF-Token': 'csrf-token-123' });
  });
});

describe('audit events', () => {
  const OLDER: AuditEvent = {
    ...EVENTS[1]!,
    id: '10',
    at: '2026-11-03T08:00:00.000Z',
    actorId: null,
    action: 'user.created',
  };
  /** Two cursor pages: the first links to "c2", the second is the last page. */
  const pagedEvents: RouteHandler = (url) =>
    url.searchParams.get('cursor') === 'c2'
      ? json(200, page([OLDER]))
      : json(200, page(EVENTS, 'c2'));
  const auditCalls = (fetch: ReturnType<typeof setup>) =>
    fetch.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/api/v1/audit-events'));

  it('pages forward and back with the API cursor', async () => {
    const fetch = setup(ADMIN, { '/api/v1/audit-events': pagedEvents });
    renderApp('/admin/audit');
    const pager = await screen.findByRole('navigation', { name: 'Pagination' });
    const previous = within(pager).getByRole('button', { name: 'Previous' }) as HTMLButtonElement;
    const next = within(pager).getByRole('button', { name: 'Next' }) as HTMLButtonElement;
    expect(pager.textContent).toContain('Page 1 · 2 shown');
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(false);

    fireEvent.click(next);
    expect(await screen.findByRole('cell', { name: 'Account created' })).toBeTruthy();
    const pager2 = screen.getByRole('navigation', { name: 'Pagination' });
    expect(pager2.textContent).toContain('Page 2 · 1 shown');
    expect(auditCalls(fetch)).toContain('/api/v1/audit-events?limit=25&cursor=c2');
    expect(
      (within(pager2).getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    // A null actor is a system event.
    expect(screen.getByText('System')).toBeTruthy();

    fireEvent.click(within(pager2).getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Role changed: LEARNER → REVIEWER')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Pagination' }).textContent).toContain(
      'Page 1 · 2 shown',
    );
  });

  it('changing the action filter restarts from the first page', async () => {
    const fetch = setup(ADMIN, {
      '/api/v1/audit-events': (url, init) =>
        url.searchParams.get('action') === 'auth.login'
          ? json(200, page([]))
          : pagedEvents(url, init),
    });
    renderApp('/admin/audit');
    fireEvent.click(
      within(await screen.findByRole('navigation', { name: 'Pagination' })).getByRole('button', {
        name: 'Next',
      }),
    );
    await screen.findByRole('cell', { name: 'Account created' });

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by action' }), {
      target: { value: 'auth.login' },
    });
    expect(await screen.findByRole('heading', { name: 'No audit events' })).toBeTruthy();
    expect(screen.getByText('No events match this filter.')).toBeTruthy();
    expect(auditCalls(fetch).at(-1)).toBe('/api/v1/audit-events?limit=25&action=auth.login');
  });

  it('admins see names with links to the target user', async () => {
    setup(ADMIN);
    renderApp('/admin/audit');
    const table = await screen.findByRole('table', { name: 'Audit events' });
    expect(within(table).getByText('Ada Admin')).toBeTruthy();
    const targets = within(table).getAllByRole('link', { name: 'Lea Learner' });
    expect(targets[0]!.getAttribute('href')).toBe(`/admin/users/${LEA.id}`);
    expect(within(table).getByText('Sprint 1 reviewer')).toBeTruthy();
  });

  it('reviewers see short ids, no user links and never call the users API', async () => {
    const fetch = setup(REVIEWER);
    renderApp('/admin/audit');
    const table = await screen.findByRole('table', { name: 'Audit events' });
    expect(within(table).getAllByText('0190f0a0…').length).toBeGreaterThan(0);
    expect(within(table).queryByRole('link')).toBeNull();
    expect(fetch.mock.calls.some(([u]) => String(u).startsWith('/api/v1/users'))).toBe(false);
  });

  it('shows an error state with retry', async () => {
    let fail = true;
    setup(ADMIN, {
      '/api/v1/audit-events': () =>
        fail
          ? json(503, { code: 'SERVICE_UNAVAILABLE', status: 503, title: 'x' })
          : json(200, page(EVENTS)),
    });
    renderApp('/admin/audit');
    expect(
      await screen.findByRole('heading', { name: 'Audit events could not be loaded' }),
    ).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Audit events' })).toBeTruthy();
  });
});

describe('later-sprint modules are clearly unavailable (no fabricated data)', () => {
  it.each(['/admin/courses', '/admin/videos', '/admin/question-banks'])(
    '%s is not part of the Admin portal (Admins do not author courses)',
    async (path) => {
      setup(ADMIN);
      renderApp(path);
      expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    },
  );

  it.each([
    ['/admin/monitoring', 'No monitoring flags'],
    ['/admin/certificates', 'No certificates issued'],
  ])('%s shows an empty state', async (path, empty) => {
    setup(ADMIN);
    renderApp(path);
    expect(await screen.findByRole('heading', { name: empty })).toBeTruthy();
  });

  it('reports show no statistics and disabled exports', async () => {
    setup(REVIEWER);
    renderApp('/admin/reports');
    expect(await screen.findByRole('heading', { name: 'Training completion' })).toBeTruthy();
    const exports = screen.getAllByRole('button', { name: /Export (CSV|PDF)/ });
    expect(exports.every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.queryByText(/\d+%/)).toBeNull();
  });
});
