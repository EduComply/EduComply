// @vitest-environment jsdom
/**
 * SCRUM-59 lesson quiz editor (MOCKED fetch with the docs/openapi.yaml contracts; real routes,
 * guards and components). Permissions and rules are enforced and tested in the backend.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/auth/session';
import { json, ME, mockFetch, renderApp } from '@/test/harness';
import type { LessonQuizzes, QuizItem } from './quizApi';

const TEACHER: Me = {
  ...ME,
  id: 'teacher-1',
  displayName: 'Anjali Weerasinghe',
  roles: ['TEACHER'],
  portals: ['teacher'],
  homePath: '/teacher/dashboard',
};

const item = (questionId: string, prompt: string, order: number): QuizItem => ({
  questionId,
  order,
  revision: 1,
  retired: false,
  content: {
    type: 'TRUE_FALSE',
    prompt,
    topic: null,
    difficulty: 'EASY',
    explanation: 'Secret explanation',
    options: [
      { id: 'o1', text: 'True', isCorrect: true, feedback: null },
      { id: 'o2', text: 'False', isCorrect: false, feedback: null },
    ],
  },
});

const BANKS = {
  data: [{ id: 'bank-1', name: 'Main bank', status: 'ACTIVE', questionCount: 2 }],
};
const QUESTIONS = {
  data: [
    {
      id: 'q1',
      prompt: 'Is respect expected?',
      type: 'TRUE_FALSE',
      topic: 'Respect',
      difficulty: 'EASY',
      status: 'ACTIVE',
    },
    {
      id: 'q2',
      prompt: 'Who handles complaints?',
      type: 'SINGLE_CHOICE',
      topic: null,
      difficulty: 'MEDIUM',
      status: 'ACTIVE',
    },
  ],
};
const PAGE = '/teacher/courses/course-1/lessons/video-1/quizzes';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('lesson quiz editor', () => {
  it('adds questions from a bank, reorders and saves the pre-video quiz with CSRF', async () => {
    let saved: LessonQuizzes = { videoId: 'video-1', pre: [], post: [] };
    const fetch = mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/videos/video-1/quizzes': () => json(200, saved),
      '/api/v1/videos/video-1/quizzes/pre': (_u, init) => {
        const ids = (JSON.parse(String(init!.body)) as { questionIds: string[] }).questionIds;
        const prompts: Record<string, string> = {
          q1: 'Is respect expected?',
          q2: 'Who handles complaints?',
        };
        saved = { ...saved, pre: ids.map((id, i) => item(id, prompts[id]!, i + 1)) };
        return json(200, saved);
      },
      '/api/v1/courses/course-1/question-banks': () => json(200, BANKS),
      '/api/v1/courses/course-1/question-banks/bank-1/questions': () => json(200, QUESTIONS),
    });
    renderApp(PAGE);
    expect(await screen.findByRole('heading', { name: 'Quizzes' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Pre-video quiz/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add: Is respect expected?' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add: Who handles complaints?' }));
    expect(screen.getByRole('button', { name: 'Added: Is respect expected?' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move question 2 up' }));
    const list = screen.getByRole('list', { name: 'Pre-video quiz questions' });
    expect(within(list).getAllByRole('listitem')[0]!.textContent).toContain(
      'Who handles complaints?',
    );
    expect(screen.getByText('Unsaved changes')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save pre-video quiz' }));
    expect(await screen.findByText('Pre-video quiz saved.')).toBeTruthy();
    const [, init] = fetch.mock.calls.find(([, i]) => i?.method === 'PUT')!;
    expect(init!.headers).toMatchObject({ 'X-CSRF-Token': 'csrf-token-123' });
    expect(JSON.parse(String(init!.body))).toEqual({ questionIds: ['q2', 'q1'] });
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
  });

  it('the learner preview shows prompts and options from the learner view only', async () => {
    mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/videos/video-1/quizzes': () =>
        json(200, { videoId: 'video-1', pre: [], post: [item('q1', 'Is respect expected?', 1)] }),
      '/api/v1/videos/video-1/quizzes?view=learner': () =>
        json(200, {
          videoId: 'video-1',
          pre: [],
          post: [
            {
              id: 'q1',
              revision: 1,
              type: 'TRUE_FALSE',
              prompt: 'Is respect expected?',
              options: [
                { id: 'o1', text: 'True' },
                { id: 'o2', text: 'False' },
              ],
            },
          ],
        }),
      '/api/v1/courses/course-1/question-banks': () => json(200, BANKS),
      '/api/v1/courses/course-1/question-banks/bank-1/questions': () => json(200, QUESTIONS),
    });
    renderApp(PAGE);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview as learner' }));
    expect(await screen.findByText('1. Is respect expected?')).toBeTruthy();
    expect(screen.getByText('True')).toBeTruthy();
    expect(screen.queryByText('Secret explanation')).toBeNull();
  });

  it('a lesson the caller cannot see shows "Lesson not found" (server 404)', async () => {
    mockFetch({
      '/api/v1/me': () => json(200, TEACHER),
      '/api/v1/videos/video-1/quizzes': () =>
        json(404, { code: 'NOT_FOUND', status: 404, title: 'Not Found' }),
    });
    renderApp(PAGE);
    expect(await screen.findByRole('heading', { name: 'Lesson not found' })).toBeTruthy();
  });
});
