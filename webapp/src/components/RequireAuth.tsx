import { useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { AuthBootScreen } from '../shared/LoadingFrame';
import { ViewCacheProvider } from '../shared/viewCache';
import { ChangePasswordGate } from './ChangePasswordGate';
import { FirstLoginGuide } from './FirstLoginGuide';

export function RequireAuth() {
  const { user, currentWorkspace, loading } = useAuth();
  const location = useLocation();

  useEffect(() => {
    if (!loading && typeof document !== 'undefined') {
      delete document.documentElement.dataset.bootTone;
    }
  }, [loading]);

  if (loading) {
    return <AuthBootScreen />;
  }

  if (!user) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  const scopeKey = `${user.id}:${currentWorkspace?.id ?? ''}`;

  return (
    <ViewCacheProvider key={scopeKey} scopeKey={scopeKey}>
      <ChangePasswordGate />
      <FirstLoginGuide />
      <Outlet />
    </ViewCacheProvider>
  );
}
