/**
 * DEMONSTRATION DATA for the Sprint 1 learner portal.
 *
 * Course assignment, video progress, assessments and grading are later-sprint features
 * (Sprints 2–5). Until their APIs exist, the learner screens render this fixed sample
 * content, taken from the Figma frames. It is never sent to or stored in PostgreSQL and
 * is always shown under a "Demonstration data" notice. Nothing here is a learner
 * achievement or a compliance record.
 */

import type { IconName } from '@/components/icons';

export type CourseStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED';

export interface DemoLesson {
  id: string;
  title: string;
  durationSec: number;
  description: string;
  /** Module number and running time as listed in the Figma course details. */
  module: number;
  length: string;
  /** Checkpoint quizzes shown in the lesson list. */
  checkpoints: number;
}

/** Thumbnail artwork of a course card (Figma "Course Thumbnail" gradients and icons). */
export type CourseTheme = 'purple' | 'blue' | 'indigo' | 'slate' | 'cyan' | 'teal' | 'orange';

export interface DemoCourse {
  id: string;
  title: string;
  description: string;
  category: string;
  /** Overall course progress shown on cards (Figma values). */
  progress: number;
  lessons: DemoLesson[];
  /** Lessons already watched in the demo (by index). */
  completedLessons: number;
  assessmentId?: string;
  code: string;
  instructor: string;
  /** Due date, or completion date for finished courses (YYYY-MM-DD). */
  dueDate: string;
  completedOn?: string;
  theme: CourseTheme;
  icon: IconName;
  /** Newly assigned (Figma "New" badge). */
  isNew?: boolean;
}

const lesson = (
  id: string,
  title: string,
  description: string,
  module: number,
  length: string,
  checkpoints = 3,
): DemoLesson => ({ id, title, durationSec: 30, description, module, length, checkpoints });

const dataProtectionLessons: DemoLesson[] = [
  lesson(
    'l1',
    'Why data protection matters',
    'Understand why institutions must protect personal information.',
    1,
    '12:40',
  ),
  lesson(
    'l2',
    'Types of personal data',
    'Learn to handle personal information safely.',
    1,
    '18:25',
  ),
  lesson(
    'l3',
    'Collecting data lawfully',
    'Collect only what you need, with a clear purpose and legal basis.',
    2,
    '15:10',
  ),
  lesson(
    'l4',
    'Storing and sharing records',
    'Keep records secure and share them only with authorised people.',
    2,
    '16:45',
  ),
  lesson(
    'l5',
    'Reporting a data breach',
    'Recognise a breach and report it promptly through the right channel.',
    3,
    '11:30',
    2,
  ),
];

const respectLessons: DemoLesson[] = [
  lesson(
    'l1',
    'What respect at work means',
    'Shared expectations for a safe, inclusive workplace.',
    1,
    '08:20',
  ),
  lesson(
    'l2',
    'Recognising workplace harassment',
    'Spot harassment early. One section carries a content notice.',
    1,
    '12:00',
  ),
  lesson(
    'l3',
    'Responding as a bystander',
    'Safe ways to step in and support a colleague.',
    2,
    '09:45',
  ),
  lesson('l4', 'Reporting and support', 'Where to report and the support available.', 2, '07:30'),
];

const PARTS = [
  'Introduction',
  'Key concepts',
  'Applying the rules',
  'Case study',
  'Good practice',
  'Common mistakes',
  'Review',
  'Summary',
];

const lessonsFor = (topic: string, count: number): DemoLesson[] =>
  PARTS.slice(0, count).map((part, i) =>
    lesson(
      `l${i + 1}`,
      `${topic}: ${part}`,
      `Sample lesson ${i + 1} of the ${topic} demonstration course.`,
      Math.floor(i / 2) + 1,
      `${10 + ((i * 3) % 9)}:${String((i * 17) % 60).padStart(2, '0')}`,
    ),
  );

/** The seven Figma courses, in the order of the "My Courses" grid. */
export const demoCourses: DemoCourse[] = [
  {
    id: 'respect-at-work',
    title: 'Respect at Work',
    description: 'Recognise, prevent and respond to harassment at work.',
    category: 'Workplace conduct',
    progress: 30,
    lessons: respectLessons,
    completedLessons: 1,
    code: 'EC-RW101',
    instructor: 'Dr. Anjali Weerasinghe',
    dueDate: '2026-11-20',
    theme: 'purple',
    icon: 'heart',
    isNew: true,
  },
  {
    id: 'machine-learning',
    title: 'Machine Learning',
    description:
      'Use personal data responsibly — from collecting it lawfully to reporting a breach.',
    category: 'Data protection',
    progress: 80,
    lessons: dataProtectionLessons,
    completedLessons: 4,
    assessmentId: 'ml-assignment-1',
    code: 'EC-ML201',
    instructor: 'Dr. Shehan Fonseka',
    dueDate: '2026-10-28',
    theme: 'blue',
    icon: 'brain',
  },
  {
    id: 'software-project',
    title: 'Software Project',
    description: 'Plan, build and review a team software project from start to finish.',
    category: 'IT security',
    progress: 62,
    lessons: lessonsFor('Software Project', 6),
    completedLessons: 3,
    code: 'EC-SP202',
    instructor: 'Ms. Kaushalya Bandara',
    dueDate: '2026-11-14',
    theme: 'indigo',
    icon: 'gitBranch',
  },
  {
    id: 'computer-architecture',
    title: 'Computer Architecture',
    description: 'Processors, memory hierarchy and how instructions are executed.',
    category: 'IT security',
    progress: 0,
    lessons: lessonsFor('Computer Architecture', 8),
    completedLessons: 0,
    assessmentId: 'computer-architecture-quiz-02',
    code: 'EC-CA203',
    instructor: 'Dr. Nuwan Rathnayake',
    dueDate: '2026-11-30',
    theme: 'slate',
    icon: 'cpu',
  },
  {
    id: 'web-application',
    title: 'Web Application',
    description: 'Build secure, accessible web applications from front end to deployment.',
    category: 'IT security',
    progress: 0,
    lessons: lessonsFor('Web Application', 7),
    completedLessons: 0,
    assessmentId: 'web-application-quiz-01',
    code: 'EC-WA204',
    instructor: 'Mr. Isuru Gamage',
    dueDate: '2026-11-05',
    theme: 'cyan',
    icon: 'globe',
  },
  {
    id: 'workplace-safety-essentials',
    title: 'Workplace Safety Essentials',
    description: 'Hazard awareness, safe work practices and how to report incidents.',
    category: 'Health and safety',
    progress: 100,
    lessons: lessonsFor('Workplace Safety', 6),
    completedLessons: 6,
    code: 'EC-WS101',
    instructor: 'Mr. Ruwan Jayawardena',
    dueDate: '2026-09-30',
    completedOn: '2026-09-14',
    theme: 'teal',
    icon: 'shield',
  },
  {
    id: 'fire-safety-and-evacuation',
    title: 'Fire Safety and Evacuation',
    description: 'Fire prevention, alarms and safe evacuation procedures.',
    category: 'Health and safety',
    progress: 100,
    lessons: lessonsFor('Fire Safety', 4),
    completedLessons: 4,
    code: 'EC-FS102',
    instructor: 'Ms. Dilani Perera',
    dueDate: '2026-10-15',
    completedOn: '2026-10-03',
    theme: 'orange',
    icon: 'flame',
  },
];

export function courseStatus(course: { progress: number }): CourseStatus {
  if (course.progress >= 100) return 'COMPLETED';
  if (course.progress > 0) return 'IN_PROGRESS';
  return 'NOT_STARTED';
}

export const statusLabel: Record<CourseStatus, string> = {
  NOT_STARTED: 'Not started',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
};

export function findCourse(id: string | undefined): DemoCourse | undefined {
  return demoCourses.find((c) => c.id === id);
}

// ── Assessments ──────────────────────────────────────────────────────

export interface DemoQuestion {
  id: string;
  text: string;
  options: string[];
  /** Index of the correct option — demo only; real answer keys never reach the browser. */
  correct: number;
}

export interface DemoAssessment {
  id: string;
  title: string;
  courseId: string;
  minutes: number;
  passMark: number;
  status: 'PENDING' | 'PASSED';
  questions: DemoQuestion[];
  /** Pre-recorded demo answers shown by "View Result". */
  demoAnswers?: number[];
}

const q = (id: string, text: string, options: string[], correct: number): DemoQuestion => ({
  id,
  text,
  options,
  correct,
});

export const demoAssessments: DemoAssessment[] = [
  {
    id: 'ml-assignment-1',
    title: 'ML Assignment 1',
    courseId: 'machine-learning',
    minutes: 10,
    passMark: 60,
    status: 'PENDING',
    questions: [
      q(
        'q1',
        'Which of these is personal data?',
        [
          'A public holiday date',
          'A student’s home address',
          'The campus map',
          'The weather forecast',
        ],
        1,
      ),
      q(
        'q2',
        'What should you do first if you suspect a data breach?',
        [
          'Delete the affected files',
          'Report it through the institution’s breach procedure',
          'Email all students',
          'Wait to see if it happens again',
        ],
        1,
      ),
      q(
        'q3',
        'Which training dataset needs the most protection?',
        [
          'Anonymised weather readings',
          'Public course catalogue',
          'Student records with names and grades',
          'Open-source sample images',
        ],
        2,
      ),
      q(
        'q4',
        'When may personal data be shared with a third party?',
        [
          'Whenever it is convenient',
          'Only with a lawful basis and an approved agreement',
          'If the data is older than a year',
          'Never under any circumstances',
        ],
        1,
      ),
      q(
        'q5',
        'What is data minimisation?',
        [
          'Compressing files to save space',
          'Collecting only the data needed for the stated purpose',
          'Deleting all data after one day',
          'Storing data on fewer servers',
        ],
        1,
      ),
    ],
  },
  {
    id: 'web-application-quiz-01',
    title: 'Web Application Quiz 01',
    courseId: 'web-application',
    minutes: 15,
    passMark: 60,
    status: 'PASSED',
    questions: [
      q(
        'q1',
        'Which password is strongest?',
        ['password123', 'Summer2026', 'A long unique passphrase', 'Your student ID'],
        2,
      ),
      q(
        'q2',
        'What does multi-factor authentication add?',
        ['A second proof of identity', 'A longer username', 'Faster sign-in', 'Automatic logout'],
        0,
      ),
      q(
        'q3',
        'A link asks you to re-enter your university password. You should…',
        [
          'Enter it quickly',
          'Check the address and report suspected phishing',
          'Forward it to classmates',
          'Reply with your password',
        ],
        1,
      ),
    ],
    demoAnswers: [2, 0, 1],
  },
  {
    id: 'computer-architecture-quiz-02',
    title: 'Computer Architecture Quiz 02',
    courseId: 'computer-architecture',
    minutes: 20,
    passMark: 60,
    status: 'PENDING',
    questions: [
      q(
        'q1',
        'Before opening a lab computer case you should…',
        [
          'Keep it running',
          'Power it off and unplug it',
          'Remove the battery while on',
          'Ask a classmate to hold it',
        ],
        1,
      ),
      q(
        'q2',
        'Where should damaged equipment be reported?',
        ['Nowhere', 'To the lab technician or IT service desk', 'On social media', 'To a friend'],
        1,
      ),
      q(
        'q3',
        'Shared lab accounts should…',
        [
          'Use one password for everyone',
          'Be avoided in favour of individual accounts',
          'Never be logged out',
          'Store personal files',
        ],
        1,
      ),
    ],
  },
  {
    id: 'control-system-design-assignment-01',
    title: 'Control System Design Assignment 01',
    courseId: 'software-project',
    minutes: 30,
    passMark: 60,
    status: 'PENDING',
    questions: [
      q(
        'q1',
        'A safety-critical control change must be…',
        [
          'Deployed immediately',
          'Reviewed and tested before release',
          'Kept secret',
          'Applied only on weekends',
        ],
        1,
      ),
      q(
        'q2',
        'Who should approve access to production controllers?',
        ['Anyone on the team', 'The system owner', 'External visitors', 'No one needs to'],
        1,
      ),
      q(
        'q3',
        'Logs of control actions are kept to…',
        [
          'Fill the disk',
          'Provide an audit trail',
          'Slow the system down',
          'Replace documentation',
        ],
        1,
      ),
    ],
  },
];

export function findAssessment(id: string | undefined): DemoAssessment | undefined {
  return demoAssessments.find((a) => a.id === id);
}

export interface ScoredAttempt {
  correct: number;
  total: number;
  percent: number;
  passed: boolean;
}

/** Demo-only scoring in the browser. Real grading is server-side (Sprint 4). */
export function scoreAnswers(assessment: DemoAssessment, answers: number[]): ScoredAttempt {
  const total = assessment.questions.length;
  const correct = assessment.questions.filter(
    (question, i) => answers[i] === question.correct,
  ).length;
  const percent = total === 0 ? 0 : Math.round((correct / total) * 100);
  return { correct, total, percent, passed: percent >= assessment.passMark };
}

// ── Progress and calendar ────────────────────────────────────────────

/** Monthly average assessment score (demo), as drawn in the Figma chart. */
export const demoPerformance = [
  { month: 'May', score: 45 },
  { month: 'Jun', score: 61 },
  { month: 'Jul', score: 53 },
  { month: 'Aug', score: 78 },
  { month: 'Sep', score: 91 },
  { month: 'Oct', score: 100 },
];

export const demoAverageScore = 73;

export const demoCompletionHistory = [
  { courseId: 'fire-safety-and-evacuation', completedOn: '2026-10-05' },
  { courseId: 'workplace-safety-essentials', completedOn: '2026-09-18' },
];

export type CalendarEventKind = 'training' | 'deadline' | 'completed';

export interface DemoCalendarEvent {
  date: string; // YYYY-MM-DD
  kind: CalendarEventKind;
  title: string;
}

export const demoCalendarEvents: DemoCalendarEvent[] = [
  { date: '2026-10-03', kind: 'completed', title: 'Fire Safety completed' },
  { date: '2026-10-12', kind: 'training', title: 'Software Project · video 3' },
  { date: '2026-10-19', kind: 'training', title: 'Machine Learning · video 4' },
  { date: '2026-10-26', kind: 'training', title: 'Machine Learning · video 5' },
  { date: '2026-10-28', kind: 'deadline', title: 'ML Assignment 1 due' },
  { date: '2026-11-05', kind: 'deadline', title: 'Web Application course due' },
  { date: '2026-11-14', kind: 'deadline', title: 'Software Project course due' },
  { date: '2026-11-30', kind: 'deadline', title: 'Computer Architecture course due' },
];

export const kindLabel: Record<CalendarEventKind, string> = {
  training: 'Training activity',
  deadline: 'Deadline',
  completed: 'Completed course',
};

export function overallProgress(): number {
  const sum = demoCourses.reduce((acc, c) => acc + c.progress, 0);
  return Math.round(sum / demoCourses.length);
}

// ── Figma "Learner Portal Interactive Prototype" (242:5) sample content ──

/** Dashboard "Continue learning" panel (Figma 311:266). */
export const demoContinue = {
  courseId: 'respect-at-work',
  lessonIndex: 1,
  resumeAt: '02:40',
  hasContentNotice: true,
};

/** Dashboard "Up next" list. */
export const demoUpNext = [
  { title: 'Machine Learning · Video 05', detail: 'Pre-video quiz, then watch', icon: 'clipboard' },
  { title: 'ML Assignment 1', detail: 'Final assessment · due 28 Oct', icon: 'clock' },
] as const;

/** Calendar "Upcoming deadlines" (Figma 253:189). */
export const demoDeadlines = [
  { date: '2026-10-28', title: 'ML Assignment 1', detail: 'Final assessment', urgent: true },
  { date: '2026-11-05', title: 'Web Application', detail: 'Course due · 0 of 7 videos' },
  { date: '2026-11-14', title: 'Software Project', detail: 'Course due · 3 of 6 videos' },
  { date: '2026-11-30', title: 'Computer Architecture', detail: 'Course due · 0 of 8 videos' },
];

export type AchievementCategory = 'Milestone' | 'Course' | 'Quiz' | 'Certificate';

export interface DemoAchievement {
  id: string;
  title: string;
  description: string;
  category: AchievementCategory;
  icon: IconName;
  unlockedOn?: string;
  /** Progress towards a locked achievement, e.g. 2 of 3. */
  progress?: { done: number; total: number };
  /** Hint under a locked achievement without progress. */
  hint?: string;
}

/** My Achievements (Figma 294:3): 6 of 10 unlocked. */
export const demoAchievements: DemoAchievement[] = [
  {
    id: 'first-lesson',
    title: 'First Lesson Completed',
    description: 'Watch your first training video',
    category: 'Milestone',
    icon: 'play',
    unlockedOn: '2026-09-02',
  },
  {
    id: 'course-explorer',
    title: 'Course Explorer',
    description: 'Start 4 different courses',
    category: 'Milestone',
    icon: 'compass',
    unlockedOn: '2026-10-12',
  },
  {
    id: 'consistent-learner',
    title: 'Consistent Learner',
    description: 'Learn 5 weeks in a row',
    category: 'Milestone',
    icon: 'flame',
    unlockedOn: '2026-10-26',
  },
  {
    id: 'first-course',
    title: 'First Course Completed',
    description: 'Complete your first assigned course',
    category: 'Course',
    icon: 'flag',
    unlockedOn: '2026-09-14',
  },
  {
    id: 'course-finisher',
    title: 'Course Finisher',
    description: 'Complete 3 assigned courses',
    category: 'Course',
    icon: 'bookOpen',
    progress: { done: 2, total: 3 },
  },
  {
    id: 'knowledge-builder',
    title: 'Knowledge Builder',
    description: 'Pass 25 checkpoint quizzes',
    category: 'Quiz',
    icon: 'sparkle',
    unlockedOn: '2026-10-10',
  },
  {
    id: 'improvement-star',
    title: 'Improvement Star',
    description: 'Raise your score from a pre-video to a post-video quiz',
    category: 'Quiz',
    icon: 'trending',
    hint: 'Complete a pre & post quiz',
  },
  {
    id: 'early-bird',
    title: 'Early Bird',
    description: 'Finish a course 2 weeks before its due date',
    category: 'Course',
    icon: 'clock',
    hint: 'Locked',
  },
  {
    id: 'safety-champion',
    title: 'Safety Champion',
    description: 'Earn both safety certificates',
    category: 'Certificate',
    icon: 'shield',
    unlockedOn: '2026-10-03',
  },
  {
    id: 'certified-learner',
    title: 'Certified Learner',
    description: 'Earn 3 course certificates',
    category: 'Certificate',
    icon: 'award',
    progress: { done: 2, total: 3 },
  },
];

export interface DemoCertificate {
  id: string;
  courseId: string;
  number: string;
  issuedOn: string;
  score: number;
  issuedBy: string;
}

/** My Certificates (Figma 252:1218). */
export const demoCertificates: DemoCertificate[] = [
  {
    id: 'cert-ws',
    courseId: 'workplace-safety-essentials',
    number: 'EC-CERT-2026-00412',
    issuedOn: '2026-09-14',
    score: 90,
    issuedBy: 'Kasun Wijesinghe',
  },
  {
    id: 'cert-fs',
    courseId: 'fire-safety-and-evacuation',
    number: 'EC-CERT-2026-00468',
    issuedOn: '2026-10-03',
    score: 85,
    issuedBy: 'Kasun Wijesinghe',
  },
];

/** "Certificate availability" hints for courses without a certificate yet. */
export const certificateHints: Record<string, string> = {
  'machine-learning': 'Pass ML Assignment 1',
  'software-project': '62% of training complete',
  'respect-at-work': '30% of training complete',
  'computer-architecture': 'Not started',
  'web-application': 'Not started',
};

/** My Progress "Quiz & assessment marks" table (Figma 253:2). */
export interface DemoMarkRow {
  label: string;
  pre: string;
  checkpoints: string;
  post: string;
  final: string;
  passed?: boolean;
  live?: boolean;
}

export const demoMarks: DemoMarkRow[] = [
  {
    label: 'Workplace Safety Essentials',
    pre: '58% avg',
    checkpoints: '15 / 15',
    post: '92% avg',
    final: '90% · Passed',
    passed: true,
  },
  {
    label: 'Fire Safety and Evacuation',
    pre: '50% avg',
    checkpoints: '8 / 8',
    post: '88% avg',
    final: '85% · Passed',
    passed: true,
  },
  {
    label: 'Machine Learning · videos 1–4',
    pre: '54% avg',
    checkpoints: '12 / 12',
    post: '86% avg',
    final: 'Locked',
  },
  {
    label: 'Machine Learning · video 05 (live)',
    pre: '— not taken',
    checkpoints: '0 / 2',
    post: '— not taken',
    final: 'Locked',
    live: true,
  },
  {
    label: 'Software Project',
    pre: '47% avg',
    checkpoints: '7 / 7',
    post: '81% avg',
    final: 'Locked',
  },
  { label: 'Respect at Work', pre: '67% avg', checkpoints: '1 / 1', post: '—', final: 'Locked' },
];

/** Final assessment state per course (Figma "Final assessments & certificates"). */
export const demoFinalStates: Record<
  string,
  { state: 'passed' | 'locked'; note: string; score?: number }
> = {
  'workplace-safety-essentials': { state: 'passed', note: 'Certificate earned', score: 90 },
  'fire-safety-and-evacuation': { state: 'passed', note: 'Certificate earned', score: 85 },
  'machine-learning': { state: 'locked', note: 'Unlocks after video 05' },
  'software-project': { state: 'locked', note: '3 of 6 videos left' },
  'respect-at-work': { state: 'locked', note: '3 of 4 videos left' },
};

export const demoLearningStreakWeeks = 5;
