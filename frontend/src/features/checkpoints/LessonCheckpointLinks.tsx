import { Link } from 'react-router-dom';
import { Card } from '@/components/ui';
import type { Course, CourseVersion } from '@/features/access/accessApi';

/**
 * The version's video lessons, each with a link to its checkpoints (SCRUM-60). Shown on the
 * course page of owners; the checkpoint page checks the caller's rights again.
 */
export function LessonCheckpointLinks({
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
    <Card title="Lessons and checkpoints">
      {modules.length === 0 ? (
        <p className="muted">No video lessons yet. Checkpoints are set per lesson.</p>
      ) : (
        <ol className="lesson-checkpoint-links" aria-label="Lessons and checkpoints">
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
                        to={`${coursePath}/${course.id}/lessons/${v.id}/checkpoints`}
                        aria-label={`Checkpoints for ${v.title}`}
                      >
                        Checkpoints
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
