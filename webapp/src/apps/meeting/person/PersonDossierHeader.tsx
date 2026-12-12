import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { relationReviewLink } from '../../../shared/appLinks';
import { ViewMetaBar } from '../../../shared/ViewMetaBar';
import type { PersonDossierResponse } from '../v1Api';
import { IdentityEvidence } from './IdentityEvidence';

export type RangeMode = 'all' | '30d' | 'scope' | 'meeting';
const ranges = [
  ['all', '全部记录'], ['30d', '近 30 天'], ['scope', '当前分组'], ['meeting', '本场会议'],
] as const;

interface Props {
  data: Pick<PersonDossierResponse, 'person' | 'identityEvidence' | 'meta'>;
  range: RangeMode;
  onRange: (range: RangeMode) => void;
  hasScope: boolean;
  hasMeeting: boolean;
}

export function PersonDossierHeader({ data, range, onRange, hasScope, hasMeeting }: Props) {
  const [expanded, setExpanded] = useState(false);
  const navigate = useNavigate();
  const { person, identityEvidence, meta } = data;
  const aliases = [...new Set(person.aliases.map(a => a.trim()).filter(a => a && a !== person.name))];
  const evidence = identityEvidence?.facts ?? [];
  const attendance = identityEvidence?.attendance.length ?? 0;
  const needsReview = evidence.some(f => f.state === 'needs_review');
  const summary = [
    aliases.length ? aliases.length + ' 个别名' : null,
    evidence.length ? evidence.length + ' 项身份依据' : null,
    attendance ? '已确认参会 ' + attendance + ' 场' : null,
  ].filter(Boolean).join(' · ');

  return <header className="mn-person-header">
    <div className="mn-person-overview">
      <div className="mn-person-identity">
        <span className="mn-person-avatar" aria-hidden="true">{Array.from(person.name.trim())[0]}</span>
        <div>
          <h1>{person.name}</h1>
          <p>{[person.role, person.org].filter(Boolean).join(' · ') || '参会人物'}</p>
        </div>
      </div>
      <div className="mn-person-range" role="group" aria-label="档案范围">
        {ranges.map(([id, label]) => {
          if ((id === 'scope' && !hasScope) || (id === 'meeting' && !hasMeeting)) return null;
          return <button key={id} type="button" aria-pressed={range === id} onClick={() => onRange(id)}>
            {label}
          </button>;
        })}
      </div>
    </div>
    <div className="mn-person-info">
      <button type="button" className="mn-person-toggle" aria-expanded={expanded}
        aria-controls="person-dossier-details" onClick={() => setExpanded(value => !value)}>
        <span>{summary ? '档案详情' : '数据来源'}<ChevronDown size={14} aria-hidden /></span>
        {summary && <small>{summary}</small>}
        {needsReview && <strong>身份待复核</strong>}
      </button>
      <ViewMetaBar meta={meta} compact quiet={!expanded}
        sourceRefs={['v_person_reliability', 'v_commitment_ledger', 'v_decision_lineage']}
        onOpenReview={() => navigate(relationReviewLink())} />
    </div>
    <div id="person-dossier-details" hidden={!expanded}>
      {expanded && <>
        {aliases.length > 0 && <p className="mn-person-aliases">别名　{aliases.join('、')}</p>}
        <IdentityEvidence evidence={identityEvidence} />
      </>}
    </div>
  </header>;
}
