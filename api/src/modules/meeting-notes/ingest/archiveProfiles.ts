import { homedir } from 'node:os';
import path from 'node:path';

type Profile = 'default' | '99wiki' | 'public-affairs';
export function resolveArchiveProfile(slug: string, settings: unknown): Profile | null {
  if (slug === 'default' || slug === '99wiki') return slug;
  const value = settings as { archivePipeline?: { domain?: unknown } } | null;
  return value?.archivePipeline?.domain === 'public-affairs' ? 'public-affairs' : null;
}
export function archivePaths(profile: string) {
  if (!['default', '99wiki', 'public-affairs'].includes(profile)) throw new Error('Unknown meeting archive profile');
  const domain = profile === 'default' ? '98wiki' : profile;
  const suffix = profile === 'default' ? '' : '-' + profile;
  return {
    domain,
    directory: path.join(homedir(), 'feishu-workspace/Weekly', profile === 'default' ? '' : profile, '会议档案'),
    stateDirectory: path.join(homedir(), 'Library/Application Support/content-pipeline/meeting-archive-watch' + suffix),
    label: 'com.contentpipeline.meeting-archive-watch' + suffix,
  };
}
