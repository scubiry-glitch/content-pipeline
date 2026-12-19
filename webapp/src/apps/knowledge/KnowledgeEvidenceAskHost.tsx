import { useEffect } from 'react';
import { MeetingAskProvider } from '../meeting/ask/MeetingAskProvider';
import { useMeetingAsk, type OpenAskOptions } from '../meeting/ask/askContext';

function OpenAskEffect({ seq, options }: { seq: number; options: OpenAskOptions }) {
  const openAsk = useMeetingAsk();
  useEffect(() => {
    openAsk?.(options);
    // 仅在点击序号变化时打开，避免重渲染重复弹出抽屉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq]);
  return null;
}

export default function KnowledgeEvidenceAskHost({
  meetingId,
  meetingTitle,
  seq,
  options,
}: {
  meetingId: string;
  meetingTitle: string;
  seq: number;
  options: OpenAskOptions;
}) {
  return (
    <div className="kb-ask-host">
      <MeetingAskProvider key={meetingId} meetingId={meetingId} meetingTitle={meetingTitle} enabled>
        <OpenAskEffect seq={seq} options={options} />
      </MeetingAskProvider>
    </div>
  );
}
