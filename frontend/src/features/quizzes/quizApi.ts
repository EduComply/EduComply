import { apiRequest } from '@/lib/api';

/** Shapes of the SCRUM-59 lesson quiz and SCRUM-18 question bank API (docs/openapi.yaml). */

export type QuizKind = 'PRE' | 'POST';
export type QuestionType = 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE' | 'TRUE_FALSE';

export interface QuestionOption {
  id: string;
  text: string;
  isCorrect: boolean;
  feedback: string | null;
}

export interface QuizItem {
  questionId: string;
  order: number;
  revision: number;
  retired: boolean;
  content: {
    type: QuestionType;
    prompt: string;
    topic: string | null;
    difficulty: 'EASY' | 'MEDIUM' | 'HARD';
    explanation: string | null;
    options: QuestionOption[];
  };
}

export interface LessonQuizzes {
  videoId: string;
  pre: QuizItem[];
  post: QuizItem[];
}

export interface LearnerQuestion {
  id: string;
  revision: number;
  type: QuestionType;
  prompt: string;
  options: Array<{ id: string; text: string }>;
}

export interface QuizPreview {
  videoId: string;
  pre: LearnerQuestion[];
  post: LearnerQuestion[];
}

export interface QuestionBank {
  id: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  questionCount: number;
}

export interface BankQuestion {
  id: string;
  prompt: string;
  type: QuestionType;
  topic: string | null;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  status: 'ACTIVE' | 'RETIRED';
}

/** Most questions in one quiz (the server enforces the same). */
export const MAX_QUIZ_QUESTIONS = 20;

export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  SINGLE_CHOICE: 'Single choice',
  MULTIPLE_CHOICE: 'Multiple choice',
  TRUE_FALSE: 'True / false',
};

const opts = (signal?: AbortSignal) => (signal ? { signal } : {});
const video = (id: string) => `/videos/${encodeURIComponent(id)}`;

export const getLessonQuizzes = (videoId: string, signal?: AbortSignal) =>
  apiRequest<LessonQuizzes>('GET', `${video(videoId)}/quizzes`, opts(signal));

export const getQuizPreview = (videoId: string, signal?: AbortSignal) =>
  apiRequest<QuizPreview>('GET', `${video(videoId)}/quizzes?view=learner`, opts(signal));

export const saveQuiz = (
  videoId: string,
  kind: QuizKind,
  questionIds: string[],
  csrfToken: string,
) =>
  apiRequest<LessonQuizzes>('PUT', `${video(videoId)}/quizzes/${kind.toLowerCase()}`, {
    body: { questionIds },
    csrfToken,
  });

export const listQuestionBanks = (courseId: string, signal?: AbortSignal) =>
  apiRequest<{ data: QuestionBank[] }>(
    'GET',
    `/courses/${encodeURIComponent(courseId)}/question-banks?limit=100`,
    opts(signal),
  );

export const listBankQuestions = (courseId: string, bankId: string, signal?: AbortSignal) =>
  apiRequest<{ data: BankQuestion[] }>(
    'GET',
    `/courses/${encodeURIComponent(courseId)}/question-banks/${encodeURIComponent(bankId)}/questions?limit=100`,
    opts(signal),
  );
