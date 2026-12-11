import { describe, expect, it } from 'vitest';
import { adminNav, creatorNav, learnerNav, teacherNav } from './navigation';

describe.each([
  ['learner', learnerNav],
  ['admin', adminNav],
  ['teacher', teacherNav],
  ['creator', creatorNav],
])('%s navigation', (_name, nav) => {
  it('has unique, URL-safe paths', () => {
    const paths = nav.map((n) => n.path);
    expect(new Set(paths).size).toBe(paths.length);
    paths.forEach((p) => expect(p).toMatch(/^[a-z][a-z-]*$/));
  });

  it('starts with the dashboard', () => {
    expect(nav[0]?.path).toBe('dashboard');
  });
});

describe('role separation in navigation', () => {
  it('Admin navigation offers no course authoring (no unrestricted authoring for Admin)', () => {
    const paths = adminNav.map((n) => n.path);
    expect(paths).not.toContain('courses');
    expect(paths).not.toContain('videos');
    expect(paths).not.toContain('question-banks');
  });

  it('Course Creator navigation has no learner or assignment pages', () => {
    // Whole paths, not substrings: "assigned" (My Assigned Courses) is the creator's own
    // delegated work and is allowed; learner assignment, progress and results are not.
    const paths = creatorNav.map((n) => n.path);
    for (const forbidden of ['learners', 'assignments', 'progress', 'assessments', 'results']) {
      expect(paths).not.toContain(forbidden);
    }
    expect(paths.join(' ')).not.toMatch(/learner/);
  });
});

describe('staff sidebar icons (Figma Teacher 314:2, Course Creator 355:3)', () => {
  it.each([
    ['teacher', teacherNav],
    ['creator', creatorNav],
  ])('every %s item has an icon', (_name, nav) => {
    nav.forEach((item) => expect(item.icon, item.label).toBeTruthy());
  });
});
