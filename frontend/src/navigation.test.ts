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
    const paths = creatorNav.map((n) => n.path).join(' ');
    expect(paths).not.toMatch(/learner|assign|progress|results/);
  });
});
