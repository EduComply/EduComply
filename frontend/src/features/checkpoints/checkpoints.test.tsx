// @vitest-environment jsdom
/**
 * SCRUM-60 checkpoint editor (MOCKED fetch with the docs/openapi.yaml contracts; real routes,
 * guards and components). Permissions and rules are enforced and tested in the backend.
 */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/auth/session';
import { json, ME, mockFetch, renderApp } from '@/test/harness';
import type { Checkpoint } from './checkpointApi';
import { formatTime, parseTime } from './time';

const TEACHER: Me = {
  ...ME,
  id: 'teacher-1',
  displayName: 'Anjali Weerasinghe',
  roles: ['TEACHER'],
  portals: ['teacher'],
  homePath: '/teacher/dashboard',
};
const PAGE = '/teacher/courses/course-1/lessons/video-1/checkpoints';
const LESSON = { id: 'video-1', title: 'Recognising stress signs', durationSeconds: 300 };
const BANKS = { data: [{ id: 'bank-1', name: 'Main bank', status: 'ACTIVE' }] };
const QUESTIONS = {
  data: [{ id: 'q1', prompt: 'Which sign shows stress?', type: 'SINGLE_CHOICE', status: 'ACTIVE' }],
};
const checkpoint = (over: Partial<Checkpoint> = {}): Checkpoint => ({
  id: 'cp-1',
  videoId: 'video-1',
  timestampSeconds: 150,
  replayFromSeconds: 130,
  questionId: 'q1',
  question: {
    revision: 1,
    retired: false,
    content: { type: 'SINGLE_CHOICE', prompt: 'Which sign shows stress?' },
  },
  ...over,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('time helpers', () => {
  it('formats and parses mm:ss', () => {
    expect(formatTime(150)).toBe('02:30');
    expect(formatTime(3750)).toBe('1:02:30');
    expect(parseTime('02:30')).toBe(150);
    expect(parseTime('2:30')).toBe(150);
    expect(parseTime('150')).toBe(150);
    expect(parseTime('1:02:30')).toBe(3750);
    expect(parseTime('2:75')).toBeNull();
    expect(parseTime('abc')).toBeNull();
  });
});

describe('checkpoint editor', () => {
  it('lists checkpoints on the timeline and adds one with the exact request and CSRF', async () => {
    let saved: Checkpoint[] = [];
    const fetch = mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/videos/video-1': () => json(200, LESSON),
      '/api/v1/videos/video-1/checkpoints': (_u, init) => {
        if (init?.method === 'POST') {
          saved = [checkpoint()];
          return json(201, saved[0]);
        }
        return json(200, { data: saved });
      },
      '/api/v1/courses/course-1/question-banks': () => json(200, BANKS),
      '/api/v1/courses/course-1/question-banks/bank-1/questions': () => json(200, QUESTIONS),
    });
    renderApp(PAGE);
    expect(await screen.findByText('No checkpoints yet.')).toBeTruthy();
    expect(screen.getByRole('figure', { name: 'Video timeline, 05:00 long' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Add checkpoint' }));
    const dialog = screen.getByRole('dialog', { name: 'Add checkpoint' });
    fireEvent.change(within(dialog).getByLabelText('Pause at (mm:ss)'), {
      target: { value: '02:30' },
    });
    fireEvent.change(within(dialog).getByLabelText('Replay from (mm:ss)'), {
      target: { value: '02:10' },
    });
    const question = await within(dialog).findByRole('option', {
      name: 'Which sign shows stress?',
    });
    fireEvent.change(within(dialog).getByLabelText('Question'), {
      target: { value: (question as HTMLOptionElement).value },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add checkpoint' }));

    expect(await screen.findByText('Checkpoint added at 02:30.')).toBeTruthy();
    const [, init] = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(init!.headers).toMatchObject({ 'X-CSRF-Token': 'csrf-token-123' });
    expect(JSON.parse(String(init!.body))).toEqual({
      timestampSeconds: 150,
      replayFromSeconds: 130,
      questionId: 'q1',
    });
    const list = await screen.findByRole('list', { name: 'Checkpoints' });
    expect(within(list).getByText('02:30')).toBeTruthy();
    expect(within(list).getByText(/Replay from 02:10/)).toBeTruthy();
  });

  it('checks replay-from < timestamp <= duration before sending', async () => {
    const fetch = mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/videos/video-1': () => json(200, LESSON),
      '/api/v1/videos/video-1/checkpoints': () => json(200, { data: [] }),
      '/api/v1/courses/course-1/question-banks': () => json(200, BANKS),
      '/api/v1/courses/course-1/question-banks/bank-1/questions': () => json(200, QUESTIONS),
    });
    renderApp(PAGE);
    fireEvent.click(await screen.findByRole('button', { name: 'Add checkpoint' }));
    const dialog = screen.getByRole('dialog', { name: 'Add checkpoint' });
    const at = within(dialog).getByLabelText('Pause at (mm:ss)');
    const replay = within(dialog).getByLabelText('Replay from (mm:ss)');
    const submit = within(dialog).getByRole('button', { name: 'Add checkpoint' });

    fireEvent.change(at, { target: { value: '02:00' } });
    fireEvent.change(replay, { target: { value: '02:10' } });
    fireEvent.click(submit);
    expect(within(dialog).getByRole('alert').textContent).toContain('must be before');

    fireEvent.change(at, { target: { value: '05:01' } });
    fireEvent.change(replay, { target: { value: '04:00' } });
    fireEvent.click(submit);
    expect(within(dialog).getByRole('alert').textContent).toContain('within the video (05:00)');
    expect(fetch.mock.calls.some(([, i]) => i?.method === 'POST')).toBe(false);
  });

  it('a lesson without a duration asks for one first; an unknown lesson shows not found', async () => {
    mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/videos/video-1': () => json(200, { ...LESSON, durationSeconds: null }),
      '/api/v1/videos/video-1/checkpoints': () => json(200, { data: [] }),
    });
    renderApp(PAGE);
    expect(
      await screen.findByRole('heading', { name: 'Set the lesson’s duration first' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add checkpoint' })).toBeNull();
    cleanup();
    vi.unstubAllGlobals();
    mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/videos/video-1': () =>
        json(404, { code: 'NOT_FOUND', status: 404, title: 'Not Found' }),
      '/api/v1/videos/video-1/checkpoints': () =>
        json(404, { code: 'NOT_FOUND', status: 404, title: 'Not Found' }),
    });
    renderApp(PAGE);
    expect(await screen.findByRole('heading', { name: 'Lesson not found' })).toBeTruthy();
  });
});
