import { meetingAskSettings } from '../../../config/meetingAsk.js';
import { readAnswerLine } from './askArchive.js';
import { releaseAskSlot, runAskCli, tryAcquireAskSlot } from './askCli.js';

// The caller authorizes the supplied context. No meeting retrieval, tools or archive side effects.
export async function runFocusedAsk(options: {
  system: string;
  stdin: string;
  signal: AbortSignal;
  onDelta?: (text: string) => void;
}) {
  const settings = meetingAskSettings();
  if (options.signal.aborted) return { status: 'failed' } as const;
  if (!tryAcquireAskSlot(settings.concurrency)) return { status: 'busy' } as const;
  try {
    let text = '',
      failed = false;
    const result = await runAskCli({
      ...settings,
      system: options.system,
      stdin: options.stdin,
      signal: options.signal,
      onLine: (line) => {
        const chunk = readAnswerLine(line);
        failed ||= chunk.failed;
        text += chunk.text;
        if (chunk.text && !options.signal.aborted) options.onDelta?.(chunk.text);
      },
    });
    if (result.code !== 0 || failed || !text.trim() || options.signal.aborted)
      return { status: 'failed' } as const;
    return { status: 'done', text } as const;
  } finally {
    releaseAskSlot();
  }
}
