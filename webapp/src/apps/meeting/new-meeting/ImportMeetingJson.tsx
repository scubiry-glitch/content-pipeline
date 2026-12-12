import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { meetingNotesApi } from '../../../api/meetingNotes';
import { meetingDetailLink } from '../../../shared/appLinks';

type Fields = Record<string, unknown>;
const fields = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown) => Array.isArray(value) ? value.length : 0;
const label = (value: unknown) => typeof value === 'string' ? value.trim() : '';
export const exportJsonHint = '仅支持 JSON 分析文件，请先导出 JSON 再导入。';

function parseMeetingJson(text: string, fileName: string) {
  const data: unknown = JSON.parse(text);
  if (!fields(data)) throw new Error('请使用包含会议分析结果的 JSON 文件。');
  const analysis = fields(data.analysis) ? data.analysis : data;
  const summary = analysis.summary;
  if (!fields(summary)) throw new Error('未找到会议摘要。请检查 JSON 中的 summary 或 analysis.summary 字段。');
  const title = label(data.title) || label(analysis.title) || fileName.replace(/\.json$/i, '');
  const scqa = summary.scqa;
  const sections = [
    { label: '参与者', count: count(data.participants ?? analysis.participants) },
    { label: '决议', count: label(summary.decision) ? 1 : 0 },
    { label: '行动项', count: count(summary.actionItems) },
    { label: '风险', count: count(summary.risks) },
    { label: '张力', count: count(analysis.tension) },
    { label: '新认知', count: count(analysis.newCognition) },
    { label: '共识与分歧', count: count(analysis.consensus) },
  ].filter(section => section.count > 0);
  return {
    body: { ...data, title },
    tldr: label(summary.tldr),
    hasScqa: fields(scqa) && !!(scqa.situation && scqa.complication && scqa.question && scqa.answer),
    sections, fileName,
  };
}

export function ImportMeetingJson({ importing, setImporting }: {
  importing: boolean;
  setImporting: (busy: boolean) => void;
}) {
  const navigate = useNavigate();
  const sequence = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<ReturnType<typeof parseMeetingJson>>();
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => () => { sequence.current++; }, []);

  async function read(file?: File) {
    if (importing) return;
    const current = ++sequence.current;
    setPreview(undefined);
    setReading(false);
    setProblem('');
    if (!file) return;
    if (!/\.json$/i.test(file.name)) {
      setProblem(exportJsonHint);
      return;
    }
    setReading(true);
    try {
      const text = await file.text();
      if (sequence.current === current) setPreview(parseMeetingJson(text, file.name));
    } catch (error) {
      if (sequence.current === current) setProblem(error instanceof SyntaxError
        ? '文件格式不正确，请检查 JSON 后重试。' : error instanceof Error ? error.message : '无法读取文件。');
    } finally {
      if (sequence.current === current) setReading(false);
    }
  }

  async function submit() {
    if (!preview || importing) return;
    const current = sequence.current;
    setImporting(true);
    setProblem('');
    try {
      const result = await meetingNotesApi.importMeetingJson(preview.body);
      if (!result.ok || !result.id) throw new Error();
      if (current === sequence.current) navigate(meetingDetailLink(result.id), { state: { justImported: true } });
    } catch {
      if (current === sequence.current) setProblem('会议导入失败，请检查文件内容后重试。');
    } finally {
      if (current === sequence.current) setImporting(false);
    }
  }

  return <div className="mn-import-pair">
    <input ref={input} type="file" hidden accept=".json,application/json" disabled={importing}
      onChange={e => { void read(e.target.files?.[0]); e.target.value = ''; }} />
    <button className="mn-upload-target" disabled={importing} onClick={() => input.current?.click()}
      onDragOver={e => e.preventDefault()}
      onDrop={e => { e.preventDefault(); void read(e.dataTransfer.files[0]); }}>
      <span aria-hidden="true">{'{ }'}</span>
      <strong>{preview?.fileName || '选择或拖放 JSON 文件'}</strong>
      <span>导入已有分析结果，无需重新解析</span>
    </button>
    <div className="mn-json-preview">
      <h2>导入预览</h2>
      {problem && <p role="alert">{problem}</p>}
      {reading && <p role="status">正在读取文件…</p>}
      {!preview && !reading && !problem && <p>选择带有会议摘要的 JSON 文件，确认预览后创建会议。</p>}
      {preview && <>
        <strong>{preview.body.title}</strong>
        {preview.tldr && <p>{preview.tldr}</p>}
        {preview.hasScqa && <p>包含 SCQA 分析</p>}
        {preview.sections.length > 0 && <p>{preview.sections.map(s => s.label + ' ' + s.count).join(' · ')}</p>}
        <div className="mn-import-actions">
          <button disabled={importing} onClick={() => void read()}>移除</button>
          <button className="mn-primary" disabled={importing} onClick={submit}>{importing ? '导入中…' : '导入并打开'}</button>
        </div>
      </>}
    </div>
  </div>;
}
