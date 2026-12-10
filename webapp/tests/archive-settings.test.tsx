import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

const sha = (c: string) => c.repeat(64);
const view = {
  settings: {
    workspaces: { '98wiki': 'default', '99wiki': '99wiki' },
    secretReasons: ['商密', '薪酬'],
    autoPublish: { enabled: false, minSignalTier: 'low' as const },
    autoHoldMeetingFiles: true,
    holds: [{ sha256: sha('a'), note: '会议纪要' }],
    ingestIntervalMinutes: 30,
    enrichment: { enabled: false, dailyAt: '03:00', maxPerRun: 50 },
  },
  revision: 4,
  updatedBy: 'u1',
  updatedAt: '2026-12-10T06:00:00Z',
  history: [],
  workspaces: [
    { slug: 'default', name: '默认' },
    { slug: '99wiki', name: '99wiki' },
  ],
};
const saved: any[] = [];
vi.mock('../src/api/client', () => ({
  archiveSettingsApi: {
    get: async () => view,
    save: async (revision: number, settings: any) => {
      saved.push({ revision, settings });
      return { ...view, revision: revision + 1, settings };
    },
  },
}));

import { ArchiveSettingsSection, holdsToText, textToHolds } from '../src/pages/ArchiveSettingsSection';

it('暂缓名单文本：去重、小写、保留备注，无效行单列', () => {
  const { holds, bad } = textToHolds(`${sha('A')} 纪要 一\n\n${sha('a')}\nnot-a-sha 备注`);
  expect(holds).toEqual([{ sha256: sha('a'), note: '纪要 一' }]);
  expect(bad).toEqual(['not-a-sha 备注']);
  expect(textToHolds(holdsToText(holds)).holds).toEqual(holds);
});

it('读取设置，改映射与暂缓后带版本号保存', async () => {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<ArchiveSettingsSection />);
  });
  const select = r.root.findByProps({ id: 'archive-ws-99wiki' });
  await act(async () => select.props.onChange({ target: { value: 'default' } }));
  const holds = r.root.findByProps({ id: 'archive-holds' });
  expect(holds.props.value).toBe(`${sha('a')} 会议纪要`);
  await act(async () => holds.props.onChange({ target: { value: `${sha('a')} 会议纪要\n${sha('b')}` } }));
  const save = r.root.findAll((n) => n.type === 'button' && n.children.includes('保存'))[0];
  await act(async () => save.props.onClick());
  expect(saved).toHaveLength(1);
  expect(saved[0].revision).toBe(4);
  expect(saved[0].settings.workspaces).toEqual({ '98wiki': 'default', '99wiki': 'default' });
  expect(saved[0].settings.holds.map((h: any) => h.sha256)).toEqual([sha('a'), sha('b')]);
  expect(saved[0].settings.secretReasons).toEqual(['商密', '薪酬']);
  expect(JSON.stringify(r.toJSON())).toContain('已保存');
});

it('暂缓名单有无效行时不保存', async () => {
  saved.length = 0;
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<ArchiveSettingsSection />);
  });
  await act(async () => r.root.findByProps({ id: 'archive-holds' }).props.onChange({ target: { value: 'oops' } }));
  const save = r.root.findAll((n) => n.type === 'button' && n.children.includes('保存'))[0];
  await act(async () => save.props.onClick());
  expect(saved).toHaveLength(0);
  expect(JSON.stringify(r.toJSON())).toContain('不是有效指纹');
});
