// @vitest-environment jsdom
/**
 * Learner portal screens (Figma 242:5). MOCKED GET /api/v1/me, /me/courses and
 * /me/notifications; real routes, components and demo data.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, ME, mockFetch, renderApp, stubMedia, type RouteHandler } from '@/test/harness';

const COURSE_ID = '0190f0a0-0000-7000-8000-0000000000c1';

const myCourse = (overrides: Record<string, unknown> = {}) => ({
  enrolmentId: '0190f0a0-0000-7000-8000-0000000000e1',
  status: 'IN_PROGRESS',
  assignedAt: '2026-10-25T09:00:00.000Z',
  assignedBy: {
    id: '0190f0a0-0000-7000-8000-0000000000t1',
    displayName: 'Dr. Anjali Weerasinghe',
    email: 't@educomply.test',
  },
  course: {
    id: COURSE_ID,
    courseCode: 'RW-101',
    title: 'Data Privacy Basics',
    description: 'How we keep personal data safe.',
  },
  version: { id: '0190f0a0-0000-7000-8000-0000000000v1', versionNumber: 2, publishedAt: null },
  ...overrides,
});

const COURSES = [
  myCourse(),
  myCourse({
    enrolmentId: '0190f0a0-0000-7000-8000-0000000000e2',
    status: 'ASSIGNED',
    course: {
      id: '0190f0a0-0000-7000-8000-0000000000c2',
      courseCode: 'FS-102',
      title: 'Lab Safety',
      description: null,
    },
  }),
];

const page = (data: unknown[]) => ({ data, page: { nextCursor: null, limit: 100 } });

const NOTE = {
  id: '0190f0a0-0000-7000-8000-0000000000n1',
  type: 'COURSE_ASSIGNED',
  title: 'Course assigned',
  body: 'You have been assigned Data Privacy Basics',
  courseId: COURSE_ID,
  createdAt: '2026-10-25T09:00:00.000Z',
  readAt: null,
};

function mockLearner(
  courses: unknown[] = COURSES,
  notes: unknown[] = [],
  extra: Record<string, RouteHandler> = {},
) {
  return mockFetch({
    '/api/v1/me': () => json(200, ME),
    '/api/v1/me/courses': () => json(200, page(courses)),
    '/api/v1/me/notifications': () => json(200, { ...page(notes), unreadCount: notes.length }),
    ...extra,
  });
}

beforeEach(() => {
  mockLearner();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.localStorage.clear();
});

const pageTitle = (name: string) => screen.findByRole('heading', { level: 1, name });

describe('dashboard', () => {
  it('welcomes the real user, counts real assigned courses and labels the sample panel', async () => {
    renderApp('/learner/dashboard');
    expect(await screen.findByRole('heading', { name: 'Welcome back, Lea!' })).toBeTruthy();
    expect(await screen.findByText('0 of 2')).toBeTruthy();
    expect(screen.getByText('Courses in progress').previousSibling?.textContent).toBe('1');
    expect(screen.getByText('Courses not started').previousSibling?.textContent).toBe('1');
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'View all 2 courses' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Resume Respect at Work' })).toBeTruthy();
    expect(screen.getAllByRole('note').some((n) => n.textContent?.includes('Demonstration'))).toBe(
      true,
    );
  });

  it('shows an empty state when no course is assigned', async () => {
    mockLearner([]);
    renderApp('/learner/dashboard');
    expect(await screen.findByText(/No courses have been assigned to you yet/)).toBeTruthy();
  });
});

describe('navigation shell', () => {
  it('lists the Figma sidebar items in order and marks the active page', async () => {
    renderApp('/learner/dashboard');
    const nav = await screen.findByRole('navigation', { name: 'Learner portal' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual([
      'Dashboard',
      'My Courses',
      'Assessments',
      'My Progress',
      'My Achievements',
      'My Certificates',
      'Calendar',
      'Profile',
      'Settings',
    ]);
    expect(within(nav).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBe(
      'page',
    );

    fireEvent.click(within(nav).getByRole('link', { name: 'My Courses' }));
    expect(await pageTitle('My Courses')).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'My Courses' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(
      within(nav).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current'),
    ).toBeNull();
  });

  it('shows the learner user card and collapses the sidebar to an icon rail', async () => {
    const { container } = renderApp('/learner/dashboard');
    const collapse = await screen.findByRole('button', { name: 'Collapse sidebar' });
    expect(screen.getByText('Learner · Student')).toBeTruthy();
    fireEvent.click(collapse);
    expect(container.querySelector('.shell')!.classList.contains('sidebar-collapsed')).toBe(true);
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
    expect(window.localStorage.getItem('ec.sidebarCollapsed')).toBe('1');
  });

  it('mobile menu button toggles the drawer and Escape closes it', async () => {
    renderApp('/learner/dashboard');
    const button = await screen.findByRole('button', { name: 'Open menu' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('mobile drawer returns focus to the menu button when closed', async () => {
    const { container } = renderApp('/learner/dashboard');
    const button = await screen.findByRole('button', { name: 'Open menu' });
    const shell = container.querySelector('.shell')!;

    fireEvent.click(button);
    expect(shell.classList.contains('nav-open')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close menu' }));
    expect(shell.classList.contains('nav-open')).toBe(false);
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    (screen.getByRole('link', { name: 'Calendar' }) as HTMLElement).focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
  });

  it('mobile drawer closes on a backdrop click and after navigating', async () => {
    const { container } = renderApp('/learner/dashboard');
    const button = await screen.findByRole('button', { name: 'Open menu' });

    fireEvent.click(button);
    fireEvent.click(container.querySelector('.sidebar-backdrop')!);
    expect(button.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(button);
    const nav = screen.getByRole('navigation', { name: 'Learner portal' });
    fireEvent.click(within(nav).getByRole('link', { name: 'My Courses' }));
    expect(await pageTitle('My Courses')).toBeTruthy();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-controls')).toBe(
      container.querySelector('.sidebar')!.getAttribute('id'),
    );
  });

  it('has a skip link and an honest notifications panel', async () => {
    renderApp('/learner/dashboard');
    expect(await screen.findByRole('link', { name: 'Skip to main content' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    const panel = screen.getByRole('dialog', { name: 'Notifications' });
    await waitFor(() => expect(panel.textContent).toContain('No notifications'));
  });

  it('lists real notifications with a link to the course', async () => {
    mockLearner(COURSES, [NOTE]);
    renderApp('/learner/dashboard');
    await screen.findByRole('heading', { name: 'Welcome back, Lea!' });
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    const panel = screen.getByRole('dialog', { name: 'Notifications' });
    expect(
      await within(panel).findByText('You have been assigned Data Privacy Basics'),
    ).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'Open course' }).getAttribute('href')).toBe(
      `/learner/courses/${COURSE_ID}`,
    );
  });

  it('shows a 404 inside the portal for unknown learner pages', async () => {
    renderApp('/learner/nope');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
  });

  it('the old My Training address opens My Courses', async () => {
    renderApp('/learner/training');
    expect(await pageTitle('My Courses')).toBeTruthy();
  });
});

describe('demonstration labelling', () => {
  it.each([
    '/learner/dashboard',
    '/learner/courses',
    '/learner/courses/machine-learning',
    '/learner/training/machine-learning',
    '/learner/assessments',
    '/learner/assessments/ml-assignment-1',
    '/learner/progress',
    '/learner/calendar',
    '/learner/achievements',
    '/learner/certificates',
  ])('%s shows sample content under a "Demonstration data" notice', async (path) => {
    stubMedia();
    renderApp(path);
    const notes = await screen.findAllByRole('note');
    expect(notes.some((n) => n.textContent?.startsWith('Demonstration data.'))).toBe(true);
  });
});

describe('My Courses', () => {
  it('shows real assigned courses with a status summary, then the seven sample courses', async () => {
    renderApp('/learner/courses');
    const assigned = (await screen.findByRole('heading', { name: 'Assigned courses' })).closest(
      'section',
    )!;
    expect(await within(assigned).findAllByRole('article')).toHaveLength(2);
    expect(within(assigned).getByText('1 in progress')).toBeTruthy();
    expect(within(assigned).getByText('1 not started')).toBeTruthy();
    expect(within(assigned).getAllByText('Dr. Anjali Weerasinghe')).toHaveLength(2);
    expect(
      within(assigned)
        .getByRole('link', { name: 'Open Course: Data Privacy Basics' })
        .getAttribute('href'),
    ).toBe(`/learner/courses/${COURSE_ID}`);

    const samples = screen.getByRole('heading', { name: 'Sample courses' }).closest('section')!;
    expect(within(samples).getAllByRole('article')).toHaveLength(7);
    expect(
      within(samples)
        .getByRole('progressbar', { name: 'Software Project progress' })
        .getAttribute('aria-valuenow'),
    ).toBe('62');
    expect(
      within(samples).getByRole('link', { name: 'Review Course: Workplace Safety Essentials' }),
    ).toBeTruthy();
    expect(
      within(samples).getByRole('link', { name: 'Start Course: Web Application' }),
    ).toBeTruthy();
  });

  it('shows the new-assignment banner and marks the notification read on Open Course', async () => {
    const read = vi.fn(() => json(200, { ...NOTE, readAt: '2026-10-26T09:00:00.000Z' }));
    mockLearner(COURSES, [NOTE], { [`/api/v1/me/notifications/${NOTE.id}/read`]: read });
    renderApp('/learner/courses');
    expect(await screen.findByText('New course assigned: Data Privacy Basics')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Course' }));
    expect(await pageTitle('Course Details')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Data Privacy Basics' })).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('explains when no course is assigned', async () => {
    mockLearner([]);
    renderApp('/learner/courses');
    expect(await screen.findByText(/No courses have been assigned to you yet/)).toBeTruthy();
  });
});

describe('Course Details', () => {
  it('a sample course lists its videos, the locked final assessment and how it works', async () => {
    renderApp('/learner/courses/machine-learning');
    expect(await pageTitle('Course Details')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Machine Learning' })).toBeTruthy();
    const videos = screen.getByRole('heading', { name: 'Training videos' }).closest('section')!;
    expect(within(videos).getAllByRole('listitem')).toHaveLength(5);
    expect(within(videos).getAllByText('Completed')).toHaveLength(4);
    expect(within(videos).getByText('Up next')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Start Video 05' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Locked' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByText('Skipping ahead is disabled; rewinding is allowed')).toBeTruthy();
  });

  it('a real assigned course shows its details from GET /me/courses', async () => {
    renderApp(`/learner/courses/${COURSE_ID}`);
    expect(await screen.findByRole('heading', { name: 'Data Privacy Basics' })).toBeTruthy();
    expect(screen.getByText('RW-101')).toBeTruthy();
    expect(screen.getByText('v2')).toBeTruthy();
    expect(screen.getByText(/open here when video playback is released/)).toBeTruthy();
  });

  it('an unknown course is not found', async () => {
    renderApp('/learner/courses/0190f0a0-0000-7000-8000-0000000000ff');
    expect(await screen.findByRole('heading', { name: 'Course not found' })).toBeTruthy();
  });
});

describe('Course Player (prototype)', () => {
  it('renders the Video Learning layout with outline, controls and prototype labels', async () => {
    stubMedia();
    renderApp('/learner/training/machine-learning');
    expect(await pageTitle('Video Learning')).toBeTruthy();
    expect(screen.getByText('Prototype video · progress not tracked')).toBeTruthy();
    expect(
      screen.getByText(/Server-validated viewing progress is implemented in Sprint 3/i),
    ).toBeTruthy();

    const outline = screen.getByRole('complementary', { name: 'Course content' });
    expect(within(outline).getAllByRole('button')).toHaveLength(5);
    // Resumes at the first unwatched lesson.
    expect(screen.getByRole('heading', { level: 2, name: 'Reporting a data breach' })).toBeTruthy();
    expect(screen.getByText('Machine Learning · Lesson 5 of 5')).toBeTruthy();

    fireEvent.click(within(outline).getByRole('button', { name: /Types of personal data/ }));
    expect(screen.getByRole('heading', { level: 2, name: 'Types of personal data' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next lesson' }));
    expect(screen.getByText('Machine Learning · Lesson 3 of 5')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy());
    expect(screen.getByRole('slider', { name: 'Seek' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Captions' }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    expect(screen.getByRole('link', { name: 'Take assessment' }).getAttribute('href')).toBe(
      '/learner/assessments/ml-assignment-1',
    );
  });

  it('shows an error state for an unknown course', async () => {
    renderApp('/learner/training/unknown-course');
    expect(await screen.findByRole('heading', { name: 'Course not found' })).toBeTruthy();
  });
});

describe('Assessments, Quiz and Result (demonstration)', () => {
  it('lists the four Figma assessments with status and actions', async () => {
    renderApp('/learner/assessments');
    expect(await screen.findByRole('heading', { name: 'Your assessments' })).toBeTruthy();
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(screen.getByRole('link', { name: 'Start assessment: ML Assignment 1' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View result: Web Application Quiz 01' })).toBeTruthy();
    expect(screen.getAllByText('Pending')).toHaveLength(3);
  });

  it('takes the demo quiz with navigation, blocks incomplete submission and shows the result', async () => {
    renderApp('/learner/assessments/ml-assignment-1');
    expect(await pageTitle('Interactive Assessment')).toBeTruthy();
    expect(screen.getByText('Question 1 of 5')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Which of these is personal data?' })).toBeTruthy();

    // Correct answers for the demo set: B, B, C, B, B
    const correct = [1, 1, 2, 1, 1];
    fireEvent.click(screen.getAllByRole('radio')[correct[0]!]!);
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    expect(screen.getByText('Question 2 of 5')).toBeTruthy();

    // Jump to the last question and try to submit with gaps.
    fireEvent.click(screen.getByRole('button', { name: 'Question 5' }));
    fireEvent.click(screen.getByRole('button', { name: /Submit/ }));
    expect(screen.getByRole('alert').textContent).toContain('Question 2 is unanswered');
    expect(screen.getByText('Question 2 of 5')).toBeTruthy();

    for (let i = 1; i < 5; i++) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Question ${i + 1}`) }));
      fireEvent.click(screen.getAllByRole('radio')[correct[i]!]!);
    }
    expect(screen.getByRole('button', { name: 'Question 1, answered' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Submit \(5\/5 answered\)/ }));

    expect(await pageTitle('Assessment Results')).toBeTruthy();
    expect(screen.getByText('100%')).toBeTruthy();
    expect(screen.getByText('PASSED')).toBeTruthy();
    expect(screen.getByText(/5 correct\s+·\s+0 incorrect\s+·\s+Pass mark 60%/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Review Answers' }));
    expect(screen.getAllByText('(correct)')).toHaveLength(5);
    expect(screen.getByRole('link', { name: 'Back to Dashboard' })).toBeTruthy();
  });

  it('a failing demo attempt shows NOT PASSED with the correct answers', async () => {
    renderApp('/learner/assessments/computer-architecture-quiz-02');
    await pageTitle('Interactive Assessment');
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Question ${i + 1}`) }));
      fireEvent.click(screen.getAllByRole('radio')[0]!);
    }
    fireEvent.click(screen.getByRole('button', { name: /Submit/ }));
    expect(await screen.findByText('NOT PASSED')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review Answers' }));
    expect(screen.getAllByText(/Correct answer:/).length).toBeGreaterThan(0);
  });

  it('the result page without an attempt shows an empty state', async () => {
    renderApp('/learner/assessments/ml-assignment-1/result');
    expect(await screen.findByRole('heading', { name: 'No result to show' })).toBeTruthy();
  });
});

describe('My Progress', () => {
  it('shows summary tiles, course progress and the quiz marks table', async () => {
    renderApp('/learner/progress');
    expect(await screen.findByText('Overall learning progress')).toBeTruthy();
    expect(screen.getByText('53%')).toBeTruthy();
    expect(screen.getByText('18 of 40')).toBeTruthy();
    expect(screen.getByText('2 of 7')).toBeTruthy();
    expect(
      screen
        .getByRole('progressbar', { name: 'Machine Learning progress' })
        .getAttribute('aria-valuenow'),
    ).toBe('80');
    expect(screen.getByRole('table')).toBeTruthy();
    expect(
      screen.getByRole('rowheader', { name: 'Machine Learning · video 05 (live)' }),
    ).toBeTruthy();
    expect(screen.getByText('Passed · 90%')).toBeTruthy();
  });
});

describe('Achievements and Certificates', () => {
  it('shows 6 of 10 achievements with progress on locked ones', async () => {
    renderApp('/learner/achievements');
    expect(
      await screen.findByRole('heading', { name: '6 of 10 achievements unlocked' }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('list', { name: 'Achievements' })).getAllByRole('listitem'),
    ).toHaveLength(10);
    expect(
      screen
        .getByRole('progressbar', { name: 'Certified Learner progress' })
        .getAttribute('aria-valuenow'),
    ).toBe('2');
    expect(screen.getByRole('heading', { name: 'Recent achievements' })).toBeTruthy();
  });

  it('shows the two sample certificates, a locked one and a preview dialog', async () => {
    renderApp('/learner/certificates');
    expect(await screen.findByRole('heading', { name: 'Earned certificates' })).toBeTruthy();
    // en-GB writes September as "Sep" or "Sept" depending on the ICU version.
    expect(screen.getByText(/^EC-CERT-2026-00412 · Issued 14 Sept? 2026$/)).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Download certificate: Fire Safety and Evacuation (available in Sprint 5)',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(
      screen.getByRole('button', { name: 'View certificate: Workplace Safety Essentials' }),
    );
    expect(
      screen.getByRole('dialog', { name: 'Certificate preview: Workplace Safety Essentials' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Certificate availability' })).toBeTruthy();
  });
});

describe('Profile and Settings', () => {
  it('profile shows real /me details, real course counts and marks unavailable fields', async () => {
    renderApp('/learner/profile');
    expect(await pageTitle('Profile')).toBeTruthy();
    expect(screen.getAllByText('Lea Learner').length).toBeGreaterThan(0);
    expect(screen.getAllByText('learner1@educomply.test').length).toBeGreaterThan(0);
    expect(screen.getByText('Student')).toBeTruthy();
    expect(screen.getAllByText('Not provided by your institution')).toHaveLength(2);
    expect(
      (screen.getByRole('button', { name: 'Edit Profile' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await waitFor(() =>
      expect(screen.getByText('Assigned courses').nextSibling?.textContent).toBe('2'),
    );
    expect(screen.getByRole('link', { name: 'Manage in Settings' })).toBeTruthy();
  });

  it('settings toggles are accessible switches and clearly not saved', async () => {
    renderApp('/learner/settings');
    expect(await screen.findByRole('heading', { name: 'Notification preferences' })).toBeTruthy();
    expect(screen.getByText(/Preferences are not saved yet/)).toBeTruthy();
    const toggle = screen.getByRole('switch', { name: 'Deadline reminders' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(
      screen.getByRole('switch', { name: 'Weekly progress summary' }).getAttribute('aria-checked'),
    ).toBe('false');
    expect(screen.getByText(/EduComply never sees or stores your password/)).toBeTruthy();
    // No password field: passwords belong to the institution's sign-in service.
    expect(screen.queryByLabelText(/password/i, { selector: 'input' })).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });
});

describe('Calendar', () => {
  it('shows the current month with demo events, navigation and an empty month', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-04T10:00:00'));
    renderApp('/learner/calendar');

    expect(await screen.findByRole('heading', { name: 'November 2026' })).toBeTruthy();
    expect(
      screen.getByLabelText(/Thursday 5 November: Deadline — Web Application course due/),
    ).toBeTruthy();
    expect(screen.getByLabelText(/Wednesday 4 November, today/)).toBeTruthy();
    const upcoming = screen
      .getByRole('heading', { name: 'Upcoming deadlines' })
      .closest('section')!;
    expect(within(upcoming).getByText('Web Application')).toBeTruthy();
    expect(within(upcoming).getByText(/Course due · 0 of 7 videos · tomorrow/)).toBeTruthy();
    expect(within(upcoming).queryByText('ML Assignment 1')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(screen.getByRole('heading', { name: 'October 2026' })).toBeTruthy();
    expect(
      screen.getByLabelText(/Wednesday 28 October: Deadline — ML Assignment 1 due/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByRole('heading', { name: 'December 2026' })).toBeTruthy();
    expect(screen.getByText('No scheduled training or deadlines in December 2026.')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'December 2026 days' })).toBeTruthy();
  });
});
