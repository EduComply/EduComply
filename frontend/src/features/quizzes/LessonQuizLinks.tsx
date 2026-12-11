import { Link } from 'react-router-dom';
import { Card } from '@/components/ui';
import type { Course, CourseVersion } from '@/features/access/accessApi';

/**
 * The version's video lessons, each with a link to its quizzes (SCRUM-59). Shown on the
 * course page of owners; the quiz page itself checks the caller's rights again.
 */
export function LessonQuizLinks({
  coursePath,
  course,
  version,
}: {
  coursePath: string;
  course: Course;
  version: CourseVersion | null;
}) {
  const modules = (version?.modules ?? []).filter((m) => (m.videos?.length ?? 0) > 0);
  return (
    <Card title="Lessons and quizzes">
      {modules.length === 0 ? (
        <p className="muted">No video lessons yet. Quizzes are set per lesson.</p>
      ) : (
        <ol className="lesson-quiz-links" aria-label="Lessons and quizzes">
          {modules.map((m) => (
            <li key={m.id}>
              <p className="strong">
                Module {m.sequenceOrder} · {m.title}
              </p>
              <ul>
                {[...(m.videos ?? [])]
                  .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
                  .map((v) => (
                    <li key={v.id}>
                      <span>{v.title}</span>
                      <Link
                        className="btn-link"
                        to={`${coursePath}/${course.id}/lessons/${v.id}/quizzes`}
                        aria-label={`Quizzes for ${v.title}`}
                      >
                        Quizzes
                      </Link>
                    </li>
                  ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
