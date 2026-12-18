import { Link, useSearchParams } from 'react-router-dom';
import { StorylineBoard } from '../../knowledge/StorylineBoard';
import '../../knowledge/knowledge-studio.css';

export default function ExecutionLedger() {
  const [params] = useSearchParams();
  return (
    <main className="kb-studio ceo-execution-ledger">
      <div className="kb-content">
        <Link to="/ceo/external/library">返回执行账本</Link>
        <StorylineBoard view="knowledge" scopeId={params.get('scopeId') || undefined} />
      </div>
    </main>
  );
}
