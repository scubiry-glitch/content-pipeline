import { Suspense, useEffect } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { SettingsProvider } from './contexts/SettingsContext';
import { AuthProvider } from './contexts/AuthContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ApiErrorContainer } from './components/ApiErrorToast';
import { RequireAuth } from './components/RequireAuth';
import { PageLoading } from './shared/WorkspaceScreen';
import { Login } from './pages/Login';
import { initTheme } from './themes';
import { meetingRoutes, publicMeetingRoutes } from './apps/meeting/routes';
import { knowledgeRoutes } from './apps/knowledge/routes';
import { ceoRoutes } from './apps/ceo/routes';
import { legacyRoutes } from './legacyRoutes';
import './App.css';

export const appRoutes = (
  <>
    <Route path="/login" element={<Login />} />
    {publicMeetingRoutes}
    <Route element={<RequireAuth />}>
      {meetingRoutes}
      {knowledgeRoutes}
      {ceoRoutes}
      {legacyRoutes}
    </Route>
  </>
);

export default function App() {
  useEffect(() => {
    initTheme();
  }, []);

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
