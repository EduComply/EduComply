import { Link } from 'react-router-dom';
import { useAuth } from '@/auth/authContext';
import { EmptyState } from '@/components/ui';

/** 404. `embedded` renders inside a portal shell instead of a full page. */
export function NotFoundPage({ embedded = false }: { embedded?: boolean }) {
  const { state } = useAuth();
  const home = state.status === 'authenticated' ? state.user.homePath : '/learner/dashboard';
  const body = (
    <EmptyState
      title="Page not found"
      message="The page you requested does not exist."
      action={
        <Link to={embedded ? home : '/'} className="btn btn-primary">
          {embedded ? 'Go to dashboard' : 'Go home'}
        </Link>
      }
    />
  );
  if (embedded) return body;
  return (
    <div className="landing">
      <section className="card">{body}</section>
    </div>
  );
}
