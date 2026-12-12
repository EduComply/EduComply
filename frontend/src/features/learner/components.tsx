import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon, type IconName } from '@/components/icons';
import type { CourseTheme } from './demoData';

/** Figma 242:5 learner building blocks (Course Thumbnail, Progress Bar, stat cards, pills). */

export type PillTone = 'blue' | 'grey' | 'green' | 'purple' | 'amber' | 'red' | 'white';

export function Pill({ tone = 'grey', children }: { tone?: PillTone; children: ReactNode }) {
  return <span className={`lp-pill lp-pill-${tone}`}>{children}</span>;
}

/** Figma "Course Thumbnail": gradient tile, decor circles, centred icon and play button. */
export function CourseThumb({
  theme,
  icon,
  badges,
  size = 'card',
}: {
  theme: CourseTheme;
  icon: IconName;
  badges?: ReactNode;
  size?: 'card' | 'wide';
}) {
  return (
    <div className={`lp-thumb lp-thumb-${size} lp-theme-${theme}`} aria-hidden={!badges}>
      <span className="lp-thumb-decor lp-thumb-decor-a" />
      <span className="lp-thumb-decor lp-thumb-decor-b" />
      {badges && <div className="lp-thumb-badges">{badges}</div>}
      <Icon name={icon} size={size === 'wide' ? 56 : 48} className="lp-thumb-icon" />
      <span className="lp-thumb-play" aria-hidden="true">
        <Icon name="play" size={13} />
      </span>
    </div>
  );
}

/** Figma "Progress Bar": teal fill on a pale track with the percentage beside it. */
export function ProgressLine({
  value,
  label,
  tone = 'teal',
}: {
  value: number;
  label: string;
  tone?: 'teal' | 'green';
}) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className="lp-progress">
      <div
        className="lp-progress-track"
        role="progressbar"
        aria-label={label}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className={`lp-progress-fill lp-fill-${tone}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="lp-progress-value">{pct}%</span>
    </div>
  );
}

/** Dashboard / My Progress stat card: round icon, large navy value, label. */
export function LearnerStat({
  icon,
  tone,
  value,
  label,
}: {
  icon: IconName;
  tone: 'blue' | 'green' | 'teal' | 'orange' | 'amber';
  value: ReactNode;
  label: string;
}) {
  return (
    <div className="lp-stat">
      <span className={`lp-stat-icon lp-icon-${tone}`}>
        <Icon name={icon} size={20} />
      </span>
      <div>
        <p className="lp-stat-value">{value}</p>
        <p className="lp-stat-label">{label}</p>
      </div>
    </div>
  );
}

/** White rounded panel with an optional title and subtitle (Figma cards). */
export function Panel({
  title,
  subtitle,
  actions,
  children,
  className = '',
  labelId,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  labelId?: string;
}) {
  return (
    <section
      className={`lp-panel ${className}`.trim()}
      aria-labelledby={title ? labelId : undefined}
    >
      {(title || actions) && (
        <div className="lp-panel-header">
          <div>
            {title && (
              <h3 className="lp-panel-title" id={labelId}>
                {title}
              </h3>
            )}
            {subtitle && <p className="lp-panel-subtitle">{subtitle}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export interface CourseCardData {
  id: string;
  title: string;
  instructor: string | null;
  description: string | null;
  theme: CourseTheme;
  icon: IconName;
  status: string;
  isNew?: boolean;
  /** Meta line items, e.g. "4 videos", "Due 20 Nov 2026". */
  meta: Array<{ icon: IconName; text: string }>;
  /** Omitted when the course has no tracked progress yet. */
  progress?: number;
  action: { label: string; to: string };
}

/** Figma "Course Card" (308:170). */
export function CourseCard({ course }: { course: CourseCardData }) {
  return (
    <article className="lp-course-card" aria-labelledby={`course-${course.id}`}>
      <CourseThumb
        theme={course.theme}
        icon={course.icon}
        badges={
          <>
            <Pill tone="white">{course.status}</Pill>
            {course.isNew && <Pill tone="purple">New</Pill>}
          </>
        }
      />
      <div className="lp-course-body">
        <h3 id={`course-${course.id}`} className="lp-course-title">
          {course.title}
        </h3>
        {course.instructor && (
          <p className="lp-course-instructor">
            <Icon name="user" size={13} />
            {course.instructor}
          </p>
        )}
        {course.description && <p className="lp-course-desc">{course.description}</p>}
        <p className="lp-course-meta">
          {course.meta.map((m) => (
            <span key={m.text}>
              <Icon name={m.icon} size={13} />
              {m.text}
            </span>
          ))}
        </p>
        {course.progress !== undefined && (
          <ProgressLine value={course.progress} label={`${course.title} progress`} />
        )}
        <Link
          className="lp-btn lp-btn-primary lp-btn-block"
          to={course.action.to}
          aria-label={`${course.action.label}: ${course.title}`}
        >
          <Icon name="play" size={14} />
          {course.action.label}
        </Link>
      </div>
    </article>
  );
}
