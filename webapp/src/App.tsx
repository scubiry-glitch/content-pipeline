import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { SettingsProvider } from './contexts/SettingsContext';
import { AuthProvider } from './contexts/AuthContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ApiErrorContainer } from './components/ApiErrorToast';
import { RequireAuth } from './components/RequireAuth';
import { PageLoading } from './shared/WorkspaceScreen';
import { Login } from './pages/Login';
import { meetingRoutes, publicMeetingRoutes } from './apps/meeting/routes';
import { knowledgeRoutes } from './apps/knowledge/routes';
import { ceoRoutes } from './apps/ceo/routes';
import { legacyRoutes } from './legacyRoutes';
import './App.css';

const ChannelPage = lazy(() => import('./pages/portal/integrated/channels/ChannelPage'));
const IntegratedHome = lazy(() => import('./pages/portal/integrated/IntegratedHome'));

/** 整合工作台已成为默认主页；旧链接 /home-preview?tab=… 原样转到 /。 */
export function HomeRedirect() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: '/', search }} replace />;
}

export const appRoutes = (
  <>
    <Route path="/login" element={<Login />} />
    {publicMeetingRoutes}
    <Route element={<RequireAuth />}>
      <Route path="/" element={<IntegratedHome />} />
      <Route path="/home-preview" element={<HomeRedirect />} />
      <Route path="/home-preview/:channel" element={<ChannelPage />} />
      {meetingRoutes}
      {knowledgeRoutes}
      {ceoRoutes}
      {legacyRoutes}
    </Route>
  </>
);

export default function App() {
  return (
    <ErrorBoundary>
      <SettingsProvider>
        <BrowserRouter>
          <AuthProvider>
            <Suspense fallback={<PageLoading />}>
              <Routes>{appRoutes}</Routes>
            </Suspense>
          </AuthProvider>
        </BrowserRouter>
        <ApiErrorContainer />
      </SettingsProvider>
    </ErrorBoundary>
  );
}
