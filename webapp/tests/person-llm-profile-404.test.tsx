import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PersonLLMProfileModal } from '../src/prototype/meeting/PersonLLMProfileModal';

const generatePersonLLMProfile = vi.hoisted(() => vi.fn());
vi.mock('../src/api/meetingNotes', () => ({
  meetingNotesApi: {
    generatePersonLLMProfile,
    getPersonLLMProfile: vi.fn(),
    importPersonAsExpert: vi.fn(),
  },
}));

let root: ReactTestRenderer;

beforeEach(() => {
  generatePersonLLMProfile.mockReset();
});

afterEach(() => {
  act(() => root?.unmount());
});

it('404 时提示工作区已切换，并提供一键切回原工作区并重试', async () => {
  const err404 = Object.assign(new Error('POST /people/p1/llm-profile → 404: {"error":"Not Found"}'), { status: 404 });
  generatePersonLLMProfile
    .mockRejectedValueOnce(err404)
    .mockResolvedValueOnce({
      content: '# 刘子儒\n\n画像正文',
      model: 'test-model',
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
  expect(generatePersonLLMProfile).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(root.toJSON())).toContain('画像正文');
});
