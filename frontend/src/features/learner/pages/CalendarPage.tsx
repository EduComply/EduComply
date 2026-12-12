import { useMemo, useState } from 'react';
import { DemoNotice } from '@/components/ui';
import { Icon } from '@/components/icons';
import { isoDay } from '@/lib/format';
import { Panel } from '../components';
import { demoCalendarEvents, demoDeadlines, kindLabel, type DemoCalendarEvent } from '../demoData';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const dayMonth = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

/** "in 2 days", "today", "tomorrow" for the nearest deadlines. */
function relative(date: string, todayKey: string): string | null {
  const days = Math.round(
    (new Date(`${date}T00:00:00`).getTime() - new Date(`${todayKey}T00:00:00`).getTime()) /
      86_400_000,
  );
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days > 1 && days <= 7) return `in ${days} days`;
  return null;
}

/** Figma 253:189 "Learner / Calendar". */
export function CalendarPage() {
  const today = new Date();
  const todayKey = isoDay(today);
  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const monthName = cursor.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const todayLabel = today.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });

  const byDay = useMemo(() => {
    const map = new Map<string, DemoCalendarEvent[]>();
    for (const e of demoCalendarEvents) map.set(e.date, [...(map.get(e.date) ?? []), e]);
    return map;
  }, []);

  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthEvents = demoCalendarEvents.filter((e) =>
    e.date.startsWith(isoDay(cursor).slice(0, 7)),
  );
  const upcoming = demoDeadlines.filter((d) => d.date >= todayKey).slice(0, 4);
  const move = (delta: number) => setCursor(new Date(year, month + delta, 1));

  return (
    <div className="lp-page">
      <DemoNotice>
        Scheduled activities and deadlines are sample dates until training schedules come from your
        course assignments.
      </DemoNotice>
      <div className="lp-calendar-layout">
        <section className="lp-panel lp-calendar" aria-labelledby="calendar-month">
          <div className="lp-calendar-header">
            <h2 id="calendar-month" aria-live="polite">
              {monthName}
            </h2>
            <div className="lp-calendar-nav">
              <button
                type="button"
                className="lp-icon-button"
                aria-label="Previous month"
                onClick={() => move(-1)}
              >
                <Icon name="chevronLeft" size={18} />
              </button>
              <button
                type="button"
                className="lp-today-chip"
                onClick={() => setCursor(new Date(today.getFullYear(), today.getMonth(), 1))}
              >
                Today · {todayLabel}
              </button>
              <button
                type="button"
                className="lp-icon-button"
                aria-label="Next month"
                onClick={() => move(1)}
              >
                <Icon name="chevronRight" size={18} />
              </button>
            </div>
          </div>

          <ul className="lp-month-grid" aria-label={`${monthName} days`}>
            {WEEKDAYS.map((d) => (
              <li key={d} className="lp-weekday" aria-hidden="true">
                {d}
              </li>
            ))}
            {Array.from({ length: offset }, (_, i) => (
              <li key={`blank-${i}`} className="lp-day is-outside" aria-hidden="true" />
            ))}
            {Array.from({ length: daysInMonth }, (_, i) => {
              const day = i + 1;
              const key = isoDay(new Date(year, month, day));
              const events = byDay.get(key) ?? [];
              const deadline = events.some((e) => e.kind === 'deadline');
              const label = new Date(year, month, day).toLocaleDateString('en-GB', {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              });
              return (
                <li
                  key={key}
                  className={`lp-day ${key === todayKey ? 'is-today' : ''} ${
                    deadline ? 'has-deadline' : ''
                  }`}
                  aria-label={`${label}${key === todayKey ? ', today' : ''}${
                    events.length
                      ? `: ${events.map((e) => `${kindLabel[e.kind]} — ${e.title}`).join('; ')}`
                      : ''
                  }`}
                >
                  <span className="lp-day-number" aria-hidden="true">
                    {day}
                  </span>
                  {events.map((e) => (
                    <span
                      key={e.title}
                      className={`lp-event lp-event-${e.kind}`}
                      aria-hidden="true"
                    >
                      <span className="lp-event-bar" />
                      <span className="lp-event-text">{e.title}</span>
                    </span>
                  ))}
                </li>
              );
            })}
          </ul>
          {monthEvents.length === 0 && (
            <p className="lp-empty lp-calendar-empty">
              No scheduled training or deadlines in {monthName}.
            </p>
          )}
        </section>

        <div className="lp-stack">
          <Panel title="Upcoming deadlines" labelId="deadlines-title">
            {upcoming.length === 0 ? (
              <p className="muted">No upcoming deadlines.</p>
            ) : (
              <ul className="lp-deadline-list">
                {upcoming.map((d, i) => {
                  const rel = relative(d.date, todayKey);
                  return (
                    <li key={d.title}>
                      <span className={`lp-date-chip ${i === 0 && d.urgent ? 'is-urgent' : ''}`}>
                        {dayMonth(d.date)}
                      </span>
                      <p className="lp-row-title">{d.title}</p>
                      <p className="lp-row-detail">
                        {d.detail}
                        {rel && ` · ${rel}`}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
          <Panel title="Legend" labelId="legend-title">
            <ul className="lp-legend">
              {(['training', 'deadline', 'completed'] as const).map((k) => (
                <li key={k}>
                  <span className={`lp-swatch lp-swatch-${k}`} aria-hidden="true" />
                  {kindLabel[k]}
                </li>
              ))}
              <li>
                <span className="lp-swatch lp-swatch-today" aria-hidden="true" />
                Today
              </li>
            </ul>
          </Panel>
        </div>
      </div>
    </div>
  );
}
