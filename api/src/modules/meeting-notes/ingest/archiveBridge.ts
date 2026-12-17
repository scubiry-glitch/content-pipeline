import { detectSameMeetings, type MeetingDoc } from '../dedupe/sameMeeting.js';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, readdir, lstat, mkdir, open, rename, link, unlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import mammoth from 'mammoth';
const exec = promisify(execFile);
export const bodyHash = (text: string) => createHash('sha256').update(text.normalize('NFKC').replace(/\s+/g, '')).digest('hex');
export function isMeetingOriginal(filename: string) {
  return /\.(md|txt|docx|pdf|html|htm|vtt|srt)$/i.test(filename)
    && /会议|纪要|录音|逐字|转写|洽谈|座谈|交流会|讨论|文字记录|评审会|沟通会|例会|推进会|研讨|对齐/.test(filename)
    && !/第\d+页|目录|索引|提纲|提示词/.test(filename)
    && !(/讨论稿/.test(filename) && !/会议|纪要|逐字|转写/.test(filename));
}
export interface ExistingMeeting { id: string; content: string; sha256?: string; filename?: string; title?: string; meetingDate?: string }
export interface BridgeEntry { domain: string; path: string; sha256: string; bodyHash?: string; state: string; meetingId?: string; target?: string }
export async function listMeetingOriginals(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const item of await readdir(root, { withFileTypes: true })) {
    if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
    const file = path.join(root, item.name);
    if (item.isDirectory()) out.push(...await listMeetingOriginals(file));
    else if (item.isFile() && isMeetingOriginal(item.name)) out.push(file);
  }
  return out.sort();
}
async function extract(file: string, data: Buffer, extractor: string) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.docx') {
    try { return (await mammoth.extractRawText({ buffer: data })).value; }
    catch { return new TextDecoder('utf-8').decode(data); }
  }
  if (ext === '.pdf') {
    // Existing local extractor takes the document on stdin.
    return new Promise<string>((resolve, reject) => {
      const child = execFile(extractor, ['pdf'], { timeout: 240000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => err ? reject(err) : resolve(stdout));
      child.stdin?.end(data);
    });
  }
  if (ext === '.html' || ext === '.htm') return (await exec('/usr/bin/textutil', ['-convert', 'txt', '-stdout', file], { timeout: 60000, maxBuffer: 8 * 1024 * 1024 })).stdout;
  return new TextDecoder(data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(data);
}

export async function auditMeetingOriginals(input: {
  domain: string; root: string; target: string; meetings: ExistingMeeting[];
  extracted: Map<string, string>; extractor: string; apply: boolean;
}) {
  const bySha = new Map(input.meetings.filter(m => m.sha256).map(m => [m.sha256!, m.id]));
  const byBody = new Map(input.meetings.filter(m => m.content?.trim()).map(m => [bodyHash(m.content), m.id]));
  const byName = new Map(input.meetings.filter(m => m.filename).map(m => [path.basename(m.filename!), m.id]));
  const seen = new Set<string>();
  const entries: BridgeEntry[] = [];
  const pending = new Map<string, { entry: BridgeEntry; data: Buffer; file: string; text: string }>();
  for (const file of await listMeetingOriginals(input.root)) {
    const entry: BridgeEntry = { domain: input.domain, path: path.relative(input.root, file), sha256: '', state: 'pending' };
    try {
      const before = await lstat(file);
      if (before.isSymbolicLink() || before.size > 50 * 1024 * 1024) throw new Error('unsupported snapshot');
      const data = await readFile(file);
      const after = await lstat(file);
      if (before.mtimeMs !== after.mtimeMs || before.size !== after.size) throw new Error('changing file');
      entry.sha256 = createHash('sha256').update(data).digest('hex');
      const meeting = bySha.get(entry.sha256);
      const sourceMatch = byName.get(path.basename(file));
      if (meeting) { entry.state = 'existing'; entry.meetingId = meeting; }
      else if (sourceMatch) { entry.state = 'existing_source_version'; entry.meetingId = sourceMatch; }
      else {
        const text = input.extracted.get(entry.sha256) || await extract(file, data, input.extractor);
        if (text.replace(/\s+/g, '').length < 80) entry.state = 'insufficient_text';
        else {
          entry.bodyHash = bodyHash(text);
          const duplicate = byBody.get(entry.bodyHash);
          if (duplicate) { entry.state = 'existing'; entry.meetingId = duplicate; }
          else if (seen.has(entry.bodyHash)) entry.state = 'duplicate_original';
          else {
            seen.add(entry.bodyHash);
            // Distinct versions retain their source filename and get stable hash-prefixed destinations.
            entry.target = path.join(input.target, entry.sha256.slice(0, 16) + '-' + path.basename(file));
            entry.state = 'ready';
            pending.set(entry.sha256, { entry, data, file, text });
          }
        }
      }
    } catch { entry.state = 'read_error'; }
    entries.push(entry);
  }
  const docs: MeetingDoc[] = input.meetings.map(m => ({ id: m.id, title: (m.filename || m.title || '').replace(/[_\s-]+v\d+(?:\.\d+)*\b/ig, ''), content: m.content, meetingDate: m.meetingDate || null }));
  for (const [sha, item] of pending) {
    const name = path.basename(item.file);
    const date = name.match(/(20\d{2})[-_]?(\d{2})[-_]?(\d{2})/);
    docs.push({ id: 'file:' + sha, title: name.replace(/[_\s-]+v\d+(?:\.\d+)*\b/ig, ''), content: item.text, meetingDate: date ? `${date[1]}-${date[2]}-${date[3]}` : null });
  }
  const copied = new Set<string>();
  for (const [sha, item] of pending) {
    try {
      if (item.entry.target && createHash('sha256').update(await readFile(item.entry.target)).digest('hex') === sha) copied.add('file:' + sha);
    } catch { /* destination has not been staged */ }
  }
  const groups = new Map<string, Set<string>>();
  for (const match of detectSameMeetings(docs)) {
    const members = groups.get(match.canonicalMeetingId) || new Set([match.canonicalMeetingId]);
    members.add(match.meetingId); groups.set(match.canonicalMeetingId, members);
  }
  for (const [canonical, members] of groups) {
    const existing = [...members].find(id => !id.startsWith('file:'));
    const preferred = [...members].find(id => copied.has(id)) || canonical;
    for (const id of members) {
      const item = pending.get(id.slice(5));
      if (!item) continue;
      if (existing) { item.entry.state = 'existing_same_meeting'; item.entry.meetingId = existing; }
      else if (id !== preferred) item.entry.state = 'same_meeting_original';
    }
  }
  if (input.apply) for (const { entry, data } of pending.values()) {
    if (entry.state !== 'ready' || !entry.target) continue;
    await mkdir(input.target, { recursive: true, mode: 0o700 });
    const temp = path.join(input.target, '.' + entry.sha256 + '.' + process.pid + '.tmp');
    try {
      const dest = await open(temp, 'wx', 0o600);
      try { await dest.writeFile(data); } finally { await dest.close(); }
      await link(temp, entry.target);
      entry.state = 'copied';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (createHash('sha256').update(await readFile(entry.target)).digest('hex') !== entry.sha256) throw new Error('target changed');
      entry.state = 'already_copied';
    } finally { await unlink(temp).catch(() => {}); }
  }
  return entries;
}
export async function writeBridgeReceipt(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + process.pid + '.tmp';
  const handle = await open(temp, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value)); } finally { await handle.close(); }
  await rename(temp, file);
}
