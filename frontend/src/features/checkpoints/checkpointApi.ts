import { apiRequest } from '@/lib/api';

/** Shapes of the SCRUM-60 checkpoint API and what the editor needs from SCRUM-17/18. */

export type QuestionType = 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE' | 'TRUE_FALSE';

export interface Checkpoint {
  id: string;
  videoId: string;
  timestampSeconds: number;
  replayFromSeconds: number;
  questionId: string;
  question: {
    revision: number;
    retired: boolean;
    content: { type: QuestionType; prompt: string };
  } | null;
}

export interface CheckpointInput {
  timestampSeconds: number;
  replayFromSeconds: number;
  questionId: string;
}

export interface Lesson {
  id: string;
  title: string;
  durationSeconds: number | null;
}

export interface CheckpointBank {
  id: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
}

export interface CheckpointBankQuestion {
  id: string;
  prompt: string;
  type: QuestionType;
  status: 'ACTIVE' | 'RETIRED';
}

const opts = (signal?: AbortSignal) => (signal ? { signal } : {});
const base = (videoId: string) => `/videos/${encodeURIComponent(videoId)}`;

export const getLesson = (videoId: string, signal?: AbortSignal) =>
  apiRequest<Lesson>('GET', base(videoId), opts(signal));

export const listCheckpoints = (videoId: string, signal?: AbortSignal) =>
  apiRequest<{ data: Checkpoint[] }>('GET', `${base(videoId)}/checkpoints`, opts(signal));

export const createCheckpoint = (videoId: string, body: CheckpointInput, csrfToken: string) =>
  apiRequest<Checkpoint>('POST', `${base(videoId)}/checkpoints`, { body, csrfToken });

export const updateCheckpoint = (
  videoId: string,
  id: string,
  body: Partial<CheckpointInput>,
  csrfToken: string,
) =>
  apiRequest<Checkpoint>('PATCH', `${base(videoId)}/checkpoints/${encodeURIComponent(id)}`, {
    body,
    csrfToken,
  });

export const deleteCheckpoint = (videoId: string, id: string, csrfToken: string) =>
  apiRequest<void>('DELETE', `${base(videoId)}/checkpoints/${encodeURIComponent(id)}`, {
    csrfToken,
  });

export const listCourseBanks = (courseId: string, signal?: AbortSignal) =>
  apiRequest<{ data: CheckpointBank[] }>(
    'GET',
    `/courses/${encodeURIComponent(courseId)}/question-banks?limit=100`,
    opts(signal),
  );

export const listCourseBankQuestions = (courseId: string, bankId: string, signal?: AbortSignal) =>
  apiRequest<{ data: CheckpointBankQuestion[] }>(
    'GET',
    `/courses/${encodeURIComponent(courseId)}/question-banks/${encodeURIComponent(bankId)}/questions?limit=100`,
    opts(signal),
  );
