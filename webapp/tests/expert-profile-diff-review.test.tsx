import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PersonLLMProfileModal } from '../src/prototype/meeting/PersonLLMProfileModal';

const getExpertProfileSources = vi.hoisted(() => vi.fn());
const streamExpertLLMProfile = vi.hoisted(() => vi.fn());
const applyExpertProfile = vi.hoisted(() => vi.fn());
const getPersonProfileSources = vi.hoisted(() => vi.fn());
const streamPersonLLMProfile = vi.hoisted(() => vi.fn());
const importPersonAsExpert = vi.hoisted(() => vi.fn());

vi.mock('../src/api/meetingNotes', () => ({
  meetingNotesApi: {
    getExpertProfileSources,
    streamExpertLLMProfile,
    applyExpertProfile,
    getPersonProfileSources,
    streamPersonLLMProfile,
    importPersonAsExpert,
    getPersonLLMProfile: vi.fn(),
    savePersonLLMProfile: vi.fn(),
    generatePersonLLMProfile: vi.fn(),
  },
}));

let root: ReactTestRenderer;

const sampleSnapshot = (tag: string) => ({
  expert_id: 'E07-li-yingxin',
  name: '黎颖欣',
  domain: [`${tag}-消费`],
  persona: {
    style: `${tag}-风格`,
    tone: `${tag}-语气`,
    bias: [],
    cognition: { mentalModel: `${tag}-心智`, decisionStyle: '', riskAttitude: '', timeHorizon: '', mentalModels: [], heuristics: [] },
    voice: { disagreementStyle: '', praiseStyle: '' },
    blindSpots: { knownBias: [], weakDomains: [], selfAwareness: '' },
  },
  method: { frameworks: [`${tag}-框架`], reasoning: '', analysis_steps: [] },
  emm: { critical_factors: [`${tag}-因子`], factor_hierarchy: {}, veto_rules: [`${tag}-否决`] },
  output_schema: { format: 'structured_report', sections: [], rubrics: [] },
  signature_phrases: [`${tag}-金句`],
  anti_patterns: [`${tag}-反模式`],
  display_metadata: {
    angle: `${tag}-视角`,
    profile: { title: `${tag}-头衔`, background: `${tag}-背景`, personality: '' },
    philosophy: { core: [`${tag}-理念`], quotes: [] },
    achievements: [],
  },
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root?.unmount());
});

it('专家更新模式：支持原料清单加载、前后逐项差异对比、切换保留旧版并携带 fieldChoices 提交', async () => {
  getExpertProfileSources.mockResolvedValue({
    expertId: 'E07-li-yingxin',
    personId: 'p-li',
    domainCode: 'E07',
    level: 'domain',
    meetings: [{ id: 'm1', title: 'Q4渠道复盘会', date: '2026-12-10', hasAnalysis: true }],
    knowledgeSources: [{ id: 'ks1', sourceType: 'publication', title: '渠道白皮书', summary: '摘要', assetId: 'asset_1', createdAt: '2026-12-15' }],
    workspaceDocs: [{ id: 'doc1', title: '年度复盘文档', type: 'file', createdAt: '2026-12-14' }],
  });
  streamExpertLLMProfile.mockResolvedValue({
    content: '# 黎颖欣\n\n新画像\n```json\n{"name":"黎颖欣"}\n```',
    model: 'glm-5.3-flash',
    usage: null,
    generatedAt: '2026-12-15T10:00:00Z',
    sources: { meetings: 1, commitments: 0, roleTrajectory: 0, speechRows: 0, silenceRows: 0, biases: 0, segments: 1, documents: 1, scopeId: null },
    promptChars: 1200,
  });
  applyExpertProfile
    .mockResolvedValueOnce({
      ok: true,
      dryRun: true,
      willOverwrite: true,
      crossWorkspace: false,
      workspaceId: 'ws-1',
      workspaceName: 'Default',
      existing: { ...sampleSnapshot('旧'), updated_at: '2026-12-01T00:00:00Z', workspace_id: 'ws-1', workspace_name: 'Default' },
      preview: sampleSnapshot('新'),
      domainCode: 'E07',
      domainName: '消费零售',
      level: 'domain',
    })
    .mockResolvedValueOnce({
      ok: true,
      dryRun: false,
      wasOverwrite: true,
      crossWorkspace: false,
      workspaceId: 'ws-1',
      workspaceName: 'Default',
      expert_id: 'E07-li-yingxin',
      domainCode: 'E07',
      domainName: '消费零售',
      level: 'domain',
    });

  const onExported = vi.fn();

  await act(async () => {
    root = create(
      <PersonLLMProfileModal
        expertId="E07-li-yingxin"
        personName="黎颖欣"
        freshOnOpen
        onExported={onExported}
        onClose={() => {}}
      />,
    );
  });

  expect(getExpertProfileSources).toHaveBeenCalledWith('E07-li-yingxin', undefined);
  expect(streamExpertLLMProfile).toHaveBeenCalledTimes(1);

  // 点击"对比前后差异并更新"
  const diffBtn = root.root.findAllByType('button').find((b) =>
    b.children.some((c) => typeof c === 'string' && c.includes('对比前后差异并更新')),
  )!;
  expect(diffBtn).toBeDefined();
  await act(async () => {
    await diffBtn.props.onClick();
  });

  // 应展示逐项对比（旧 vs 新）和"保留旧版"按钮
  const textAfterPreview = JSON.stringify(root.toJSON());
  expect(textAfterPreview).toContain('旧-金句');
  expect(textAfterPreview).toContain('新-金句');

  // 把第一项切换为"保留旧版"
  const keepOldBtns = root.root.findAllByType('button').filter((b) =>
    b.children.some((c) => typeof c === 'string' && c === '保留旧版'),
  );
  expect(keepOldBtns.length).toBeGreaterThan(0);
  await act(async () => {
    keepOldBtns[0].props.onClick();
  });

  // 点击"按已选方案应用更新"
  const applyBtn = root.root.findAllByType('button').find((b) =>
    b.children.some((c) => typeof c === 'string' && c.includes('按已选方案应用更新')),
  )!;
  await act(async () => {
    await applyBtn.props.onClick();
  });

  expect(applyExpertProfile).toHaveBeenCalledTimes(2);
  const secondCall = applyExpertProfile.mock.calls[1][1];
  expect(secondCall.fieldChoices).toBeDefined();
  expect(Object.values(secondCall.fieldChoices)).toContain('old');
  expect(onExported).toHaveBeenCalledWith(expect.objectContaining({ expert_id: 'E07-li-yingxin', wasOverwrite: true }));
});

it('新建专家模式（willOverwrite=false）：直接确认新建，不显示旧版对比', async () => {
  getPersonProfileSources.mockResolvedValue({
    personId: 'p-new',
    expertId: null,
    meetings: [{ id: 'm1', title: '初次沟通会', date: '2026-12-15', hasAnalysis: true }],
    knowledgeSources: [],
    workspaceDocs: [],
  });
  streamPersonLLMProfile.mockResolvedValue({
    content: '# 新专家\n```json\n{"name":"新专家"}\n```',
    model: 'glm-5.3-flash',
    usage: null,
    generatedAt: '2026-12-15T10:00:00Z',
    sources: { meetings: 1, commitments: 0, roleTrajectory: 0, speechRows: 0, silenceRows: 0, biases: 0, segments: 1, documents: 0, scopeId: null },
    promptChars: 800,
  });
  importPersonAsExpert.mockResolvedValueOnce({
    ok: true,
    dryRun: true,
    willOverwrite: false,
    crossWorkspace: false,
    workspaceId: 'ws-1',
    workspaceName: 'Default',
    existing: null,
    preview: sampleSnapshot('新'),
    domainCode: 'S',
    domainName: '通用战略',
    level: 'senior',
  });

  await act(async () => {
    root = create(
      <PersonLLMProfileModal
        personId="p-new"
        personName="新专家"
        freshOnOpen
        onClose={() => {}}
      />,
    );
  });

  const previewBtn = root.root.findAllByType('button').find((b) =>
    b.children.some((c) => typeof c === 'string' && c.includes('预览写入')),
  )!;
  await act(async () => {
    await previewBtn.props.onClick();
  });

  const text = JSON.stringify(root.toJSON());
  expect(text).toContain('确认新建专家');
  expect(text).not.toContain('保留旧版');
});

it('selectSourcesFirst 模式：打开先展开原料勾选清单，不自动启动 LLM，勾选文档点开始后再带所选清单生成', async () => {
  getExpertProfileSources.mockResolvedValue({
    expertId: 'E07-li-yingxin',
    linkedPersonId: 'p-li',
    domainCode: 'E07',
    level: 'domain',
    meetings: [{ id: 'm1', title: 'Q4渠道复盘会', date: '2026-12-10', hasAnalysis: true }],
    knowledgeSources: [{ id: 'ks1', sourceType: 'publication', title: '渠道白皮书', summary: '摘要', assetId: 'asset_1', createdAt: '2026-12-15' }],
    workspaceDocs: [{ id: 'doc1', title: '年度复盘文档', type: 'file', createdAt: '2026-12-14' }],
  });
  streamExpertLLMProfile.mockResolvedValue({
    content: '# 黎颖欣\n```json\n{"name":"黎颖欣"}\n```',
    model: 'glm-5.3-flash',
    usage: null,
    generatedAt: '2026-12-15T10:00:00Z',
    sources: { meetings: 1, commitments: 0, roleTrajectory: 0, speechRows: 0, silenceRows: 0, biases: 0, segments: 1, documents: 2, scopeId: null },
    promptChars: 1400,
  });

  await act(async () => {
    root = create(
      <PersonLLMProfileModal
        expertId="E07-li-yingxin"
        personName="黎颖欣"
        selectSourcesFirst
        onClose={() => {}}
      />,
    );
  });

  // 打开时不自动调 LLM，且原料清单默认展开可见
  expect(streamExpertLLMProfile).not.toHaveBeenCalled();
  const initialText = JSON.stringify(root.toJSON());
  expect(initialText).toContain('Q4渠道复盘会');
  expect(initialText).toContain('年度复盘文档');
  expect(initialText).toContain('开始生成画像');

  // 勾选知识库文档 doc1（第三个 checkbox）
  const checkboxes = root.root.findAllByType('input').filter((i) => i.props.type === 'checkbox');
  expect(checkboxes.length).toBe(3);
  await act(async () => {
    checkboxes[2].props.onChange();
  });

  // 点“开始生成画像”
  const startBtn = root.root.findAllByType('button').find((b) =>
    b.children.some((c) => typeof c === 'string' && c.includes('开始生成画像')),
  )!;
  expect(startBtn).toBeDefined();
  await act(async () => {
    await startBtn.props.onClick();
  });

  expect(streamExpertLLMProfile).toHaveBeenCalledTimes(1);
  expect(streamExpertLLMProfile).toHaveBeenCalledWith(
    'E07-li-yingxin',
    expect.objectContaining({
      meetingIds: ['m1'],
      knowledgeSourceIds: ['ks1'],
      assetIds: ['doc1'],
    }),
    expect.any(Object),
    expect.anything(),
  );
});
