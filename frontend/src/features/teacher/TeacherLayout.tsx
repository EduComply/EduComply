import { AppShell } from '@/components/layout/AppShell';
import { teacherNav, teacherPageTitles } from '@/navigation';

/** Teacher portal shell (Figma "EduComply — Teacher Portal" 314:2). TEACHER only. */
export function TeacherLayout() {
  return (
    <AppShell
      basePath="/teacher"
      portalLabel="Teacher portal"
      nav={teacherNav}
      pageTitles={teacherPageTitles}
      variant="staff"
      roleLabel="Teacher"
      searchPath="/teacher/courses"
    />
  );
}
