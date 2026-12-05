import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/auth/authContext';
import { ROLE_LABELS } from '@/auth/session';
import { Card } from '@/components/ui';
import { FutureFeature } from '@/features/admin/components';

export interface PortalShortcut {
  to: string;
  title: string;
  text: string;
}

/**
 * Welcome banner + shortcut grid shared by the Teacher and Course Creator dashboards
 * (Figma 318:57 and 357:40). Only real data and clearly labelled future features.
 */
export function PortalWelcome({
  greeting,
  description,
  actions,
}: {
  greeting: string;
  description: string;
  actions?: ReactNode;
}) {
  const { state } = useAuth();
  const me = state.status === 'authenticated' ? state.user : null;
  return (
    <section className="welcome-banner admin-banner" aria-labelledby="portal-welcome">
      <div>
        {me && (
          <p className="role-chip" style={{ marginLeft: 0 }}>
            {me.displayName} · {ROLE_LABELS[me.roles[0] ?? 'LEARNER']}
          </p>
        )}
        {/* Figma: "Welcome back, Teacher!" — the role, not a (possibly titled) first name. */}
        <h2 id="portal-welcome">
          {greeting}, {me ? ROLE_LABELS[me.roles[0] ?? 'LEARNER'] : 'there'}!
        </h2>
        <p>{description}</p>
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </section>
  );
}

export function ShortcutGrid({ items }: { items: PortalShortcut[] }) {
  return (
    <Card title="Shortcuts">
      <ul className="shortcut-grid">
        {items.map((s) => (
          <li key={s.to}>
            <Link to={s.to} className="shortcut">
              <strong>{s.title}</strong>
              <span className="muted">{s.text}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** A future-feature page: heading, description and a sprint note. Nothing is simulated. */
export function FuturePage({
  title,
  description,
  sprint,
  children,
}: {
  title: string;
  description: string;
  sprint: number;
  children: ReactNode;
}) {
  return (
    <>
      <div className="page-header">
        <div>
          <h2 className="page-title">{title}</h2>
          <p className="muted page-description">{description}</p>
        </div>
      </div>
      <FutureFeature sprint={sprint}>{children}</FutureFeature>
    </>
  );
}
