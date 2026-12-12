import type { IconName } from '@/components/icons';
import { formatDate } from '@/lib/format';
import type { CourseCardData, PillTone } from './components';
import { courseStatus, statusLabel, type CourseTheme, type DemoCourse } from './demoData';
import { enrolmentLabel, type MyCourse } from './learnerApi';

const THEMES: CourseTheme[] = ['blue', 'indigo', 'purple', 'cyan', 'teal', 'orange', 'slate'];

/** Stable thumbnail colour for a real course (the API has no course artwork yet). */
export function themeFor(id: string): CourseTheme {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return THEMES[hash % THEMES.length]!;
}

/** Badge tone for a course status label. */
export function statusTone(label: string): PillTone {
  if (label === 'In progress') return 'blue';
  if (label === 'Completed') return 'green';
  return 'grey';
}

const NEW_DAYS = 7;

/** Card for a real assignment (GET /me/courses). Progress is not tracked until Sprint 3. */
export function realCourseCard(c: MyCourse, now = new Date()): CourseCardData {
  const status = enrolmentLabel(c.status);
  const ageDays = (now.getTime() - new Date(c.assignedAt).getTime()) / 86_400_000;
  return {
    id: c.course.id,
    title: c.course.title,
    instructor: c.assignedBy?.displayName ?? null,
    description: c.course.description,
    theme: themeFor(c.course.id),
    icon: 'bookOpen' satisfies IconName,
    status,
    isNew: c.status === 'ASSIGNED' && ageDays <= NEW_DAYS,
    meta: [
      { icon: 'calendar', text: `Assigned ${formatDate(c.assignedAt)}` },
      { icon: 'flag', text: c.course.courseCode },
    ],
    action: {
      label: c.status === 'COMPLETED' ? 'Review Course' : 'Open Course',
      to: `/learner/courses/${c.course.id}`,
    },
  };
}

/** Card for a demonstration course (Figma sample content). */
export function demoCourseCard(c: DemoCourse): CourseCardData {
  const status = statusLabel[courseStatus(c)];
  return {
    id: c.id,
    title: c.title,
    instructor: c.instructor,
    description: c.description,
    theme: c.theme,
    icon: c.icon,
    status,
    isNew: c.isNew,
    meta: [
      { icon: 'video', text: `${c.lessons.length} videos` },
      {
        icon: 'clock',
        text: c.completedOn
          ? `Completed ${formatDate(`${c.completedOn}T00:00:00`)}`
          : `Due ${formatDate(`${c.dueDate}T00:00:00`)}`,
      },
    ],
    progress: c.progress,
    action: {
      label:
        status === 'Completed'
          ? 'Review Course'
          : status === 'In progress'
            ? 'Continue Learning'
            : 'Start Course',
      to: `/learner/courses/${c.id}`,
    },
  };
}
