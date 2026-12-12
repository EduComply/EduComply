import type { ReactElement } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { RequireAuth } from '@/auth/RequireAuth';
import { AdminLayout } from '@/features/admin/AdminLayout';
import { AdminDashboardPage } from '@/features/admin/pages/AdminDashboardPage';
import { CertificatesPage, MonitoringPage, ReportsPage } from '@/features/admin/pages/ContentPages';
import { AuditEventsPage } from '@/features/admin/pages/AuditEventsPage';
import { LearnersPage } from '@/features/admin/pages/LearnersPage';
import { UserDetailPage } from '@/features/admin/pages/UserDetailPage';
import { UsersPage } from '@/features/admin/pages/UsersPage';
import { AssessmentsPage } from '@/features/learner/pages/AssessmentsPage';
import { LearnerLayout } from '@/features/learner/LearnerLayout';
import { AchievementsPage } from '@/features/learner/pages/AchievementsPage';
import { CalendarPage } from '@/features/learner/pages/CalendarPage';
import { CertificatesPage as LearnerCertificatesPage } from '@/features/learner/pages/CertificatesPage';
import { CourseDetailsPage } from '@/features/learner/pages/CourseDetailsPage';
import { MyCoursesPage } from '@/features/learner/pages/MyCoursesPage';
import { CoursePlayerPage } from '@/features/learner/pages/CoursePlayerPage';
import { DashboardPage } from '@/features/learner/pages/DashboardPage';
import { LearnerProfilePage } from '@/features/learner/pages/LearnerProfilePage';
import { ProfilePage } from '@/features/learner/pages/ProfilePage';
import { ProgressPage } from '@/features/learner/pages/ProgressPage';
import { QuizPage } from '@/features/learner/pages/QuizPage';
import { ResultPage } from '@/features/learner/pages/ResultPage';
import { SettingsPage } from '@/features/learner/pages/SettingsPage';
import { CheckpointEditorPage } from '@/features/checkpoints/CheckpointEditorPage';
import { CreatorLayout } from '@/features/creator/CreatorLayout';
import { LessonQuizEditorPage } from '@/features/quizzes/LessonQuizEditorPage';
import { CreateCourseStart, CreateCourseSteps } from '@/features/shared/CreateCourseWizard';
import { CreatorDashboardPage } from '@/features/creator/pages/CreatorDashboardPage';
import { MySubmissionsPage } from '@/features/creator/pages/CreatorFuturePages';
import {
  AssignedCourseDetailPage,
  AssignedCoursesPage,
  CreatorOwnCourseDetailPage,
  CreatorOwnCoursesPage,
} from '@/features/creator/pages/CreatorCoursePages';
import {
  AccessControlPage,
  EntitlementsPage,
  PaymentsPage,
} from '@/features/admin/pages/AccessPages';
import {
  CourseCreatorsPage,
  TeacherCourseDetailPage,
  TeacherCoursesPage,
} from '@/features/teacher/pages/TeacherCoursePages';
import { TeacherLayout } from '@/features/teacher/TeacherLayout';
import { TeacherDashboardPage } from '@/features/teacher/pages/TeacherDashboardPage';
import {
  AssessmentResultsPage,
  LearnerAssignmentsPage,
  LearnerProgressPage,
} from '@/features/teacher/pages/TeacherFuturePages';
import { LandingPage } from '@/pages/LandingPage';
import { NotFoundPage } from '@/pages/NotFoundPage';

/** ADMIN-only page inside the admin portal (legacy REVIEWERs see the access-denied screen). */
const adminOnly = (page: ReactElement) => <RequireAuth roles={['ADMIN']}>{page}</RequireAuth>;

export function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />

      {/* Learner portal — Figma "EduComply — Learner Portal Interactive Prototype" (242:5).
          LEARNER only (portal reported by GET /me); staff are sent to their own portal. */}
      <Route
        path="/learner"
        element={
          <RequireAuth portal="learner" redirectToHome>
            <LearnerLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="courses" element={<MyCoursesPage />} />
        <Route path="courses/:courseId" element={<CourseDetailsPage />} />
        <Route path="training" element={<Navigate to="/learner/courses" replace />} />
        <Route path="training/:courseId" element={<CoursePlayerPage />} />
        <Route path="assessments" element={<AssessmentsPage />} />
        <Route path="assessments/:assessmentId" element={<QuizPage />} />
        <Route path="assessments/:assessmentId/result" element={<ResultPage />} />
        <Route path="progress" element={<ProgressPage />} />
        <Route path="profile" element={<LearnerProfilePage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="calendar" element={<CalendarPage />} />
        <Route path="achievements" element={<AchievementsPage />} />
        <Route path="certificates" element={<LearnerCertificatesPage />} />
        <Route path="*" element={<NotFoundPage embedded />} />
      </Route>

      {/* Teacher portal — Figma 314:2. TEACHER only; other signed-in users go to their portal. */}
      <Route
        path="/teacher"
        element={
          <RequireAuth portal="teacher" redirectToHome>
            <TeacherLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<TeacherDashboardPage />} />
        <Route path="courses" element={<TeacherCoursesPage />} />
        <Route path="courses/new" element={<CreateCourseStart basePath="/teacher/courses" />} />
        <Route
          path="courses/:courseId/setup/:step"
          element={<CreateCourseSteps basePath="/teacher/courses" />}
        />
        <Route path="courses/:courseId" element={<TeacherCourseDetailPage />} />
        <Route
          path="courses/:courseId/lessons/:videoId/quizzes"
          element={<LessonQuizEditorPage coursePath="/teacher/courses" />}
        />
        <Route
          path="courses/:courseId/lessons/:videoId/checkpoints"
          element={<CheckpointEditorPage coursePath="/teacher/courses" />}
        />
        <Route path="creators" element={<CourseCreatorsPage />} />
        <Route path="assignments" element={<LearnerAssignmentsPage />} />
        <Route path="progress" element={<LearnerProgressPage />} />
        <Route path="assessments" element={<AssessmentResultsPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="*" element={<NotFoundPage embedded />} />
      </Route>

      {/* Course Creator portal — Figma 355:3. COURSE_CREATOR only. */}
      <Route
        path="/creator"
        element={
          <RequireAuth portal="creator" redirectToHome>
            <CreatorLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<CreatorDashboardPage />} />
        <Route path="assigned" element={<AssignedCoursesPage />} />
        <Route path="assigned/:courseId" element={<AssignedCourseDetailPage />} />
        <Route path="courses" element={<CreatorOwnCoursesPage />} />
        <Route path="courses/new" element={<CreateCourseStart basePath="/creator/courses" />} />
        <Route
          path="courses/:courseId/setup/:step"
          element={<CreateCourseSteps basePath="/creator/courses" />}
        />
        <Route path="courses/:courseId" element={<CreatorOwnCourseDetailPage />} />
        <Route
          path="courses/:courseId/lessons/:videoId/quizzes"
          element={<LessonQuizEditorPage coursePath="/creator/courses" />}
        />
        <Route
          path="courses/:courseId/lessons/:videoId/checkpoints"
          element={<CheckpointEditorPage coursePath="/creator/courses" />}
        />
        <Route path="submissions" element={<MySubmissionsPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="*" element={<NotFoundPage embedded />} />
      </Route>

      {/* Admin portal — Figma 343:3; ADMIN (and legacy REVIEWER read-only). API enforces the same. */}
      <Route
        path="/admin"
        element={
          <RequireAuth portal="admin">
            <AdminLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<AdminDashboardPage />} />
        <Route path="users" element={adminOnly(<UsersPage />)} />
        <Route path="users/:userId" element={adminOnly(<UserDetailPage />)} />
        <Route path="entitlements" element={adminOnly(<EntitlementsPage />)} />
        <Route path="access-control" element={adminOnly(<AccessControlPage />)} />
        <Route path="payments" element={adminOnly(<PaymentsPage />)} />
        <Route path="learners" element={adminOnly(<LearnersPage />)} />
        <Route path="monitoring" element={<MonitoringPage />} />
        <Route path="certificates" element={adminOnly(<CertificatesPage />)} />
        <Route path="reports" element={<ReportsPage />} />
        <Route path="audit" element={<AuditEventsPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="*" element={<NotFoundPage embedded />} />
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
