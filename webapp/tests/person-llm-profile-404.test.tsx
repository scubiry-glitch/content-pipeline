import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PersonLLMProfileModal } from '../src/prototype/meeting/PersonLLMProfileModal';

const generatePersonLLMProfile = vi.hoisted(() => vi.fn());
const streamPersonLLMProfile = vi.hoisted(() => vi.fn());
const savePersonLLMProfile = vi.hoisted(() => vi.fn());
vi.mock('../src/api/meetingNotes', () => ({
  meetingNotesApi: {
    generatePersonLLMProfile,
    streamPersonLLMProfile,
    savePersonLLMProfile,
    getPersonLLMProfile: vi.fn(),
    importPersonAsExpert: vi.fn(),
  },
}));

let root: ReactTestRenderer;

beforeEach(() => {
  generatePersonLLMProfile.mockReset();
  streamPersonLLMProfile.mockReset();
  savePersonLLMProfile.mockReset();
});

afterEach(() => {
  act(() => root?.unmount());
});

it('404 时提示工作区已切换，并提供一键切回原工作区并重试', async () => {
  const err404 = Object.assign(new Error('POST /people/p1/llm-profile/stream → 404: {"error":"Not Found"}'), { status: 404 });
  streamPersonLLMProfile
    .mockRejectedValueOnce(err404)
    .mockResolvedValueOnce({
      content: '# 刘子儒\n\n画像正文',
      model: 'glm-5.3-flash',
      usage: null,
      generatedAt: '2026-12-15T00:00:00Z',
      sources: { meetings: 2, commitments: 0, roleTrajectory: 3, speechRows: 0, silenceRows: 0, biases: 0, segments: 2, scopeId: null },
      promptChars: 300,
    });
  const onSwitchWorkspace = vi.fn().mockResolvedValue(undefined);

  await act(async () => {
    root = create(
      <PersonLLMProfileModal
        personId="bc238ed8-0164-4317-a16a-a3412c95d49a"
        personName="刘子儒"
        expectedWorkspace={{ id: 'ws-default', name: 'Default' }}
        onSwitchWorkspace={onSwitchWorkspace}
        freshOnOpen
        onClose={() => {}}
      />,
    );
  });

  const textBefore = JSON.stringify(root.toJSON());
  expect(textBefore).toContain('可能已在其他标签页切换了工作区');
  expect(textBefore).toContain('Default');
  expect(textBefore).not.toContain('{"error":"Not Found"}');

  const switchBtn = root.root.findAllByType('button').find((b) =>
    b.children.some((c) => typeof c === 'string' && c.includes('切回「Default」并重试')),
  )!;
  expect(switchBtn).toBeDefined();

  await act(async () => {
    await switchBtn.props.onClick();
  });

  expect(onSwitchWorkspace).toHaveBeenCalledWith('ws-default');
  expect(streamPersonLLMProfile).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(root.toJSON())).toContain('画像正文');
});

it('流式生成实时渲染增量文本，点击保存直接调 PUT 落库不重跑 LLM', async () => {
  let resolveStream!: (v: any) => void;
  let capturedCb: { onMeta?: (m: any) => void; onDelta?: (d: string) => void } = {};
  streamPersonLLMProfile.mockImplementation((_id, _body, cb) => {
    capturedCb = cb;
    return new Promise((resolve) => { resolveStream = resolve; });
  });
  savePersonLLMProfile.mockResolvedValue({ ok: true, generatedAt: '2026-12-15T03:30:00Z' });

  await act(async () => {
    root = create(
      <PersonLLMProfileModal
        personId="11c94c40-831c-511c-bee9-9fedeec326bb"
        personName="刘静"
        freshOnOpen
        onClose={() => {}}
      />,
    );
  });

  await act(async () => {
    capturedCb.onMeta?.({
      sources: { meetings: 10, commitments: 16, roleTrajectory: 9, speechRows: 8, silenceRows: 13, biases: 1, segments: 26, scopeId: null },
      promptChars: 9515,
    });
    capturedCb.onDelta?.('# 刘静\n\n## 1. 决策风格');
  });

  const midText = JSON.stringify(root.toJSON());
  expect(midText).toContain('已汇集 10 场会议');
  expect(midText).toContain('1. 决策风格');
  expect(midText).not.toContain('## 1. 决策风格');

  await act(async () => {
    resolveStream({
      content: [
        '# 刘静',
        '',
        '## 1. 决策风格',
        '是一位**实干派管理者**。',
        '',
        '## 7. 专家库档案',
        '```json',
        '{"expert_id":"liu-jing","name":"刘静"}',
        '```',
      ].join('\n'),
      model: 'glm-5.3-flash',
      usage: null,
      generatedAt: '2026-12-15T03:29:00Z',
      sources: { meetings: 10, commitments: 16, roleTrajectory: 9, speechRows: 8, silenceRows: 13, biases: 1, segments: 26, scopeId: null },
      promptChars: 9515,
    });
  });

  const okJson = JSON.stringify(root.toJSON());
  expect(okJson).not.toContain('**实干派管理者**');
  expect(okJson).toContain('实干派管理者');
  expect(okJson).toContain('结构化专家档案 JSON');
  expect(root.root.findAllByType('details')).toHaveLength(1);
  expect(root.root.findAllByType('strong').some((s) => JSON.stringify(s.children).includes('实干派管理者'))).toBe(true);

  const saveBtn = root.root.findAllByType('button').find((b) =>
    b.children.some((c) => typeof c === 'string' && c.includes('保存到人物 metadata')),
  )!;
  expect(saveBtn).toBeDefined();

  await act(async () => {
    await saveBtn.props.onClick();
  });

  expect(savePersonLLMProfile).toHaveBeenCalledTimes(1);
  expect(streamPersonLLMProfile).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(root.toJSON())).toContain('已保存到人物 metadata');
});
