import { useSearchParams } from 'react-router-dom';
import { IngestPage } from './IngestPage';
import { RunsPage } from './RunsPage';
import { IngestProgressPage } from './IngestProgressPage';
import { RunsStatusPage } from './RunsStatusPage';

export function IngestWorkspace() {
  const [params] = useSearchParams();
  return params.get('section') === 'details' ? <IngestPage /> : <IngestProgressPage />;
}

export function RunsWorkspace() {
  const [params] = useSearchParams();
  return params.get('section') === 'schedule' ? <RunsPage /> : <RunsStatusPage />;
}
