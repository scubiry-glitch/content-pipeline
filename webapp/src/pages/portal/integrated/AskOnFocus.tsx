import { MeetingAskProvider } from '../../../apps/meeting/ask/MeetingAskProvider';
import { AskButton } from '../../../apps/meeting/ask/askContext';
import '../../../prototype/meeting/_tokens.css';

export default function AskOnFocus({ meetingId, meetingTitle, label }: {
  meetingId: string; meetingTitle: string; label: string;
}) {
  return <div className="meeting-proto desk-ask">
    <MeetingAskProvider meetingId={meetingId} meetingTitle={meetingTitle} enabled>
      <AskButton label="问这场会" focus={{ kind: '会议依据', title: label }}
        style={{ color: 'var(--desk-green)', background: 'transparent', border: 0, padding: 0, fontSize: 13 }} />
    </MeetingAskProvider>
  </div>;
}
