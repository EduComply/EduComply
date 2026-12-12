import { apiGet, apiRequest } from '@/lib/api';

/** SCRUM-20: GET /me/courses: the signed-in learner's assigned courses. */
export type EnrolmentStatus = 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'WITHDRAWN';

export interface PersonSummary {
  id: string;
  displayName: string;
  email: string;
}

export interface MyCourse {
  enrolmentId: string;
  status: EnrolmentStatus;
  assignedAt: string;
  assignedBy: PersonSummary | null;
  /** Title and description of the exact version the learner was assigned. */
  course: { id: string; courseCode: string; title: string; description: string | null };
  version: { id: string; versionNumber: number; publishedAt: string | null };
}

export interface Page<T> {
  data: T[];
  page: { nextCursor: string | null; limit: number };
}

export interface LearnerNotification {
  id: string;
  type: 'COURSE_ASSIGNED';
  title: string;
  body: string;
  courseId: string | null;
  createdAt: string;
  readAt: string | null;
}

export const getMyCourses = (signal?: AbortSignal) =>
  apiGet<Page<MyCourse>>('/me/courses?limit=100', signal);

export const getNotifications = (signal?: AbortSignal) =>
  apiGet<Page<LearnerNotification> & { unreadCount: number }>('/me/notifications?limit=20', signal);

export const markNotificationRead = (id: string, csrfToken: string) =>
  apiRequest<LearnerNotification>('POST', `/me/notifications/${id}/read`, { csrfToken });

/** Card status of a real enrolment, in the Figma badge vocabulary. */
export function enrolmentLabel(status: EnrolmentStatus): string {
  switch (status) {
    case 'IN_PROGRESS':
      return 'In progress';
    case 'COMPLETED':
      return 'Completed';
    case 'WITHDRAWN':
      return 'Withdrawn';
    default:
      return 'Not started';
  }
}

export function countByStatus(courses: MyCourse[]) {
  return {
    total: courses.length,
    inProgress: courses.filter((c) => c.status === 'IN_PROGRESS').length,
    notStarted: courses.filter((c) => c.status === 'ASSIGNED').length,
    completed: courses.filter((c) => c.status === 'COMPLETED').length,
  };
}
