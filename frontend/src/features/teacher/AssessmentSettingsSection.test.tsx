// @vitest-environment jsdom
/**
 * SCRUM-19 — Teacher final-assessment settings (MOCKED fetch with the docs/openapi.yaml
 * contract; real routes and components). Validation and authorization are enforced and
 * tested in the backend; the form mirrors them so mistakes show before saving.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/auth/session';
import { json, ME, mockFetch, renderApp } from '@/test/harness';
import type { AssessmentConfig } from '@/features/access/accessApi';

const TEACHER: Me = {
  ...ME,
  id: 'teacher-1',
  displayName: 'Anjali Weerasinghe',
  roles: ['TEACHER'],
  portals: ['teacher'],
  homePath: '/teacher/dashboard',
};
const COURSE = {
  id: 'course-1',
  ownerId: 'teacher-1',
  createdById: 'teacher-1',
  courseCode: 'CONF-101',
  title: 'Conflict Resolution at Work',
  description: null,
  status: 'DRAFT',
  archivedAt: null,
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
  owner: { id: 'teacher-1', displayName: 'Anjali Weerasinghe', email: 'a@uni.test' },
  access: { relation: 'OWNER', actions: ['course.view', 'course.update', 'module.create'] },
  draftVersionId: 'v1',
  latestVersionNumber: 1,
};
const VERSION = {
  id: 'v1',
  courseId: 'course-1',
  versionNumber: 1,
  title: 'Conflict Resolution at Work',
  status: 'DRAFT',
  publishedAt: null,
  restricted: false,
  modules: [],
};
const SAVED: AssessmentConfig = {
  id: 'ac-1',
  courseVersionId: 'v1',
  passMarkPercent: 80,
  maxAttempts: 2,
  questionCount: 5,
  selectionMode: 'RANDOM',
  questionBankId: null,
  rules: [],
  updatedById: 'teacher-1',
  createdAt: '2026-12-11T10:00:00.000Z',
  updatedAt: '2026-12-11T10:00:00.000Z',
};
const PATH = '/api/v1/courses/course-1/versions/v1/assessment-config';

function routes(config: (init: RequestInit | undefined) => Response) {
  return mockFetch({
    '/api/v1/me': () => json(200, TEACHER),
    '/api/v1/courses/course-1': () => json(200, COURSE),
    '/api/v1/courses/course-1/versions/v1': () => json(200, VERSION),
    '/api/v1/courses/course-1/creator-permissions': () => json(200, { data: [] }),
    [PATH]: (_u, init) => config(init),
  });
}

const input = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Teacher final-assessment settings', () => {
  it('saves the settings with the CSRF token and an exact body, then shows the summary', async () => {
    let saved: AssessmentConfig | null = null;
    const fetch = routes((init) => {
      if (init?.method === 'PUT') {
        saved = { ...SAVED, ...(JSON.parse(String(init.body)) as object) };
        return json(200, saved);
      }
      return json(200, { assessmentConfig: saved, editable: true });
    });
    renderApp('/teacher/courses/course-1');
    expect(await screen.findByText('Not configured yet')).toBeTruthy();

    fireEvent.change(input(/^Pass mark/), { target: { value: '80' } });
    fireEvent.change(input(/^Max attempts/), { target: { value: '2' } });
    fireEvent.change(input(/^Number of questions/), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('switch', { name: /Draw new questions/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    fireEvent.change(input(/Rule 1 topic/), { target: { value: 'De-escalation' } });
    fireEvent.change(screen.getByLabelText(/Rule 1 difficulty/), { target: { value: 'HARD' } });
    fireEvent.change(input(/Rule 1 number of questions/), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save assessment settings' }));

    expect(await screen.findByText('Assessment settings saved.')).toBeTruthy();
    const [, init] = fetch.mock.calls.find(([, i]) => i?.method === 'PUT')!;
    expect(init!.headers).toMatchObject({ 'X-CSRF-Token': 'csrf-token-123' });
    expect(JSON.parse(String(init!.body))).toEqual({
      passMarkPercent: 80,
      maxAttempts: 2,
      questionCount: 5,
      selectionMode: 'FIXED',
      questionBankId: null,
      rules: [{ topic: 'De-escalation', difficulty: 'HARD', questionCount: 5 }],
    });
    await waitFor(() => expect(screen.getByText('5 questions')).toBeTruthy());
    expect(screen.getByText('Fixed set')).toBeTruthy();
  });

  it('shows mistakes before saving: pass mark over 100 and rule totals that do not match', async () => {
    const fetch = routes(() => json(200, { assessmentConfig: null, editable: true }));
    renderApp('/teacher/courses/course-1');
    await screen.findByText('Not configured yet');
    fireEvent.change(input(/^Pass mark/), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    fireEvent.change(input(/Rule 1 topic/), { target: { value: 'Listening' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save assessment settings' }));
    expect(await screen.findByText('Enter a whole number from 0 to 100.')).toBeTruthy();
    expect(screen.getByText(/The rules draw 1 questions; the assessment has 10/)).toBeTruthy();
    expect(fetch.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(false);
  });

  it('a published version (editable: false) is read-only with no save button', async () => {
    routes(() => json(200, { assessmentConfig: SAVED, editable: false }));
    renderApp('/teacher/courses/course-1');
    expect(await screen.findByText('Read-only.')).toBeTruthy();
    expect(input(/^Pass mark/).disabled).toBe(true);
    expect(input(/^Pass mark/).value).toBe('80');
    expect(screen.queryByRole('button', { name: 'Save assessment settings' })).toBeNull();
    expect(screen.getByText('80%')).toBeTruthy();
  });
});
