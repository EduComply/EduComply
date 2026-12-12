import { useState } from 'react';
import { Toggle } from '@/components/ui';
import { Icon } from '@/components/icons';
import { Panel } from '../components';

/**
 * Figma 253:537 "Learner / Settings". Preferences work on this page only: the preferences
 * API is a later-sprint feature, so nothing is saved and the page says so. Passwords belong
 * to the institutional identity provider, so the Figma "Change password" form is replaced by
 * an explanation (EduComply never handles passwords).
 */
export function SettingsPage() {
  const [deadlineReminders, setDeadlineReminders] = useState(true);
  const [checkpointFeedback, setCheckpointFeedback] = useState(true);
  const [certificateIssued, setCertificateIssued] = useState(true);
  const [weeklySummary, setWeeklySummary] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [autoplay, setAutoplay] = useState(false);
  const [speed, setSpeed] = useState('1');
  const [language, setLanguage] = useState('en-GB');
  const [timeZone, setTimeZone] = useState('Asia/Colombo');
  const [reduceMotion, setReduceMotion] = useState(false);

  return (
    <div className="lp-page">
      <div className="demo-notice" role="note">
        <Icon name="info" />
        <p>
          <strong>Preferences are not saved yet.</strong> Saving preferences arrives with the
          preferences API in a later sprint; changes here reset when you leave the page.
        </p>
      </div>

      <div className="lp-settings-grid">
        <div className="lp-stack">
          <Panel
            title="Notification preferences"
            subtitle="Applies to email notifications"
            labelId="notify-title"
          >
            <div className="lp-toggle-list">
              <Toggle
                id="setting-deadlines"
                label="Deadline reminders"
                description="Email 3 days and 1 day before a due date"
                checked={deadlineReminders}
                onChange={setDeadlineReminders}
              />
              <Toggle
                id="setting-checkpoint"
                label="Checkpoint quiz feedback"
                description="Show an explanation after each checkpoint"
                checked={checkpointFeedback}
                onChange={setCheckpointFeedback}
              />
              <Toggle
                id="setting-certificate"
                label="Certificate issued"
                description="Email me when a certificate is ready"
                checked={certificateIssued}
                onChange={setCertificateIssued}
              />
              <Toggle
                id="setting-weekly"
                label="Weekly progress summary"
                description="Every Monday at 8:00 AM"
                checked={weeklySummary}
                onChange={setWeeklySummary}
              />
            </div>
          </Panel>

          <Panel
            title="Video preferences"
            subtitle="Applies to all training videos"
            labelId="video-title"
          >
            <div className="lp-toggle-list">
              <Toggle
                id="setting-captions"
                label="Show captions"
                description="Display subtitles while videos play"
                checked={captions}
                onChange={setCaptions}
              />
              <Toggle
                id="setting-autoplay"
                label="Autoplay next video"
                description="Start the next unlocked video automatically"
                checked={autoplay}
                onChange={setAutoplay}
              />
            </div>
            <label className="lp-select-field">
              <span>Default playback speed</span>
              <select
                className="lp-select"
                value={speed}
                onChange={(e) => setSpeed(e.target.value)}
              >
                <option value="0.75">0.75×</option>
                <option value="1">1.0× (normal)</option>
                <option value="1.25">1.25×</option>
                <option value="1.5">1.5×</option>
              </select>
            </label>
            <p className="lp-hint">
              <Icon name="lock" size={14} />
              Skipping ahead stays disabled for unwatched sections regardless of playback speed.
            </p>
          </Panel>
        </div>

        <div className="lp-stack">
          <Panel
            title="Password"
            subtitle="Your password belongs to your institutional account"
            labelId="password-title"
          >
            <p className="lp-panel-text">
              Your password is managed by your institution’s sign-in service (Keycloak in
              development), not by EduComply. EduComply never sees or stores your password. Use your
              institution’s account page to change it.
            </p>
          </Panel>

          <Panel title="Language, region & accessibility" labelId="region-title">
            <label className="lp-select-field">
              <span>Language</span>
              <select
                className="lp-select"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
              >
                <option value="en-GB">English (United Kingdom)</option>
                <option value="si-LK">සිංහල (Sinhala)</option>
                <option value="ta-LK">தமிழ் (Tamil)</option>
              </select>
            </label>
            <label className="lp-select-field">
              <span>Time zone</span>
              <select
                className="lp-select"
                value={timeZone}
                onChange={(e) => setTimeZone(e.target.value)}
              >
                <option value="Asia/Colombo">(GMT+05:30) Colombo</option>
                <option value="UTC">(GMT+00:00) UTC</option>
              </select>
            </label>
            <div className="lp-toggle-list">
              <Toggle
                id="setting-motion"
                label="Reduce motion"
                description="Turns off floating and entrance animations on the dashboard"
                checked={reduceMotion}
                onChange={setReduceMotion}
              />
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
