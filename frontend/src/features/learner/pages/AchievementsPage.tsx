import { DemoNotice } from '@/components/ui';
import { Icon } from '@/components/icons';
import { formatDate } from '@/lib/format';
import { Panel, Pill, type PillTone } from '../components';
import { demoAchievements, type AchievementCategory } from '../demoData';

const CATEGORY_TONE: Record<AchievementCategory, PillTone> = {
  Milestone: 'green',
  Course: 'blue',
  Quiz: 'amber',
  Certificate: 'amber',
};

const day = (iso: string) => formatDate(`${iso}T00:00:00`);

/** Figma 294:3 "Learner / My Achievements". */
export function AchievementsPage() {
  const unlocked = demoAchievements.filter((a) => a.unlockedOn);
  const recent = [...unlocked]
    .sort((a, b) => b.unlockedOn!.localeCompare(a.unlockedOn!))
    .slice(0, 5);
  const next = demoAchievements.find((a) => a.id === 'certified-learner');

  return (
    <div className="lp-page">
      <DemoNotice>
        Achievements are sample content until learning activity is recorded (Sprints 3–5).
      </DemoNotice>

      <section className="lp-achieve-hero" aria-labelledby="achieve-title">
        <span className="lp-achieve-trophy" aria-hidden="true">
          <Icon name="trophy" size={34} />
        </span>
        <div className="lp-achieve-text">
          <h2 id="achieve-title">
            {unlocked.length} of {demoAchievements.length} achievements unlocked
          </h2>
          <p>
            Achievements celebrate your own learning — finishing lessons, building knowledge and
            earning certificates. There’s no leaderboard.
          </p>
        </div>
        {next && (
          <div className="lp-achieve-next">
            <p className="lp-eyebrow lp-eyebrow-amber">Next milestone</p>
            <p className="lp-row-title">{next.title}</p>
            <p className="lp-row-detail">Pass ML Assignment 1 to earn your 3rd certificate.</p>
          </div>
        )}
      </section>

      <ul className="lp-achieve-grid" aria-label="Achievements">
        {demoAchievements.map((a) => {
          const state = a.unlockedOn ? 'unlocked' : a.progress ? 'progress' : 'locked';
          return (
            <li key={a.id} className={`lp-achieve-card is-${state}`}>
              <Pill tone={CATEGORY_TONE[a.category]}>{a.category}</Pill>
              <span className="lp-achieve-badge" aria-hidden="true">
                <Icon name={state === 'locked' ? 'lock' : a.icon} size={24} />
              </span>
              <p className="lp-achieve-title">{a.title}</p>
              <p className="lp-achieve-desc">{a.description}</p>
              {state === 'unlocked' && (
                <p className="lp-achieve-status is-unlocked">
                  <Icon name="checkCircle" size={14} />
                  Unlocked {day(a.unlockedOn!)}
                </p>
              )}
              {state === 'progress' && a.progress && (
                <div className="lp-achieve-progress">
                  <div
                    className="lp-progress-track"
                    role="progressbar"
                    aria-label={`${a.title} progress`}
                    aria-valuenow={a.progress.done}
                    aria-valuemin={0}
                    aria-valuemax={a.progress.total}
                  >
                    <div
                      className="lp-progress-fill lp-fill-teal"
                      style={{ width: `${(a.progress.done / a.progress.total) * 100}%` }}
                    />
                  </div>
                  <span>
                    {a.progress.done} of {a.progress.total}
                  </span>
                </div>
              )}
              {state === 'locked' && (
                <p className="lp-achieve-status">
                  <Icon name="lock" size={13} />
                  {a.hint ?? 'Locked'}
                </p>
              )}
            </li>
          );
        })}
      </ul>

      <Panel
        title="Recent achievements"
        subtitle="Your latest milestones, newest first"
        labelId="recent-title"
      >
        <ol className="lp-timeline">
          {recent.map((a) => (
            <li key={a.id}>
              <span className="lp-timeline-dot" aria-hidden="true">
                <Icon name="check" size={12} />
              </span>
              <p className="lp-row-title">{a.title}</p>
              <p className="lp-row-detail">{day(a.unlockedOn!)}</p>
            </li>
          ))}
        </ol>
      </Panel>
    </div>
  );
}
