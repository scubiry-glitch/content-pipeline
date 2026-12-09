import { describe, expect, it } from 'vitest';
import { readIdentitySource, captureBindingEvidence, candidateClues } from '../../../src/modules/meeting-notes/review/identitySource.js';
import { profileFields, projectProfileEvidence } from '../../../src/modules/meeting-notes/review/profileEvidence.js';

const source = '许澜（花名：青禾）(00:00:05):\n大家好，我叫许澜。\n参会人：许澜；单位：春风公司；岗位：产品经理';
const doc = readIdentitySource(source);
const sourceId = 'doc';
const person = 'person';
const binding = { id: 'row', label: '许澜', personId: person, status: 'confirmed' };
const asset = { id: sourceId, title: '项目会', content: source, date: '2026-01-02', bindings: [binding] };
const citation = { meetingId: sourceId, sourceHash: doc.hash, lines: [3] };
const profile = { facts: [{ field: '单位', value: '春风公司', evidence: [citation] }],
  confirmedMeetings: [{ meetingId: sourceId, labels: ['许澜'], locations: [citation] }] };

describe('跨会议人物依据', () => {
  it('仅从已确认人物的实名发言头和具名名册取字段，并保留原文行', () => {
    const evidence = captureBindingEvidence(doc, '许澜', '许澜', person);
    expect(evidence.facts).toEqual(expect.arrayContaining([
      { field: '已核实花名', value: '青禾', lines: [1] },
      { field: '单位', value: '春风公司', lines: [3] },
      { field: '会议所载岗位或职责', value: '产品经理', lines: [3] },
    ]));
    expect(captureBindingEvidence(doc, '说话人3', '其他人', person).facts).toEqual([]);
  });

  it('逐行核实名册表格，并保留无标注的实名账号原貌作为线索', () => {
    const doc = readIdentitySource('许澜(青禾)(00:01:05): 开始。\n| 姓名 | 单位 | 岗位 |\n| --- | --- | --- |\n| 许澜 | 春风公司 | 经理 |\n| 陆遥 | 新叶公司 | 顾问 |');
    expect(captureBindingEvidence(doc,'许澜','许澜', person).facts).toEqual([
      {field:'实名发言头',value:'许澜(青禾)',lines:[1]},
      {field:'单位',value:'春风公司',lines:[4]},
      {field:'会议所载岗位或职责',value:'经理',lines:[4]},
    ]);
  });

  it('同声道上的两个自报姓名都只是本场候选，提及和另一声道不参与', () => {
    const recording = readIdentitySource('说话人1 00:10\n大家好，我叫许澜。\n说话人2 00:12\n我叫程东。\n说话人1 00:14\n我叫吕青。许澜提到了程东。');
    expect(candidateClues(recording, '说话人 1').map(x => x.value)).toEqual(['许澜', '吕青']);
    expect(candidateClues(recording, '说话人4')).toEqual([]);
  });

  it('复核者可以单独确认具名账号是花名，普通参会确认与匿名编号均不学习账号', () => {
    const doc = readIdentitySource('青禾 00:15\n开始吧。\n说话人1 00:16\n好的。');
    expect(captureBindingEvidence(doc, '青禾', '许澜', person).facts).toEqual([]);
    expect(captureBindingEvidence(doc, '青禾', '许澜', person, true).facts).toEqual([
      { field: '人工确认花名', value: '青禾', lines: [1] },
    ]);
    for (const label of ['说话人1', '房间3', '来源没有的账号']) {
      expect(() => captureBindingEvidence(doc, label, '许澜', person, true)).toThrow();
    }
  });

  it('将具名自述的单位与职责归给本人，只给下一条应答保留点名线索', () => {
    const doc = readIdentitySource('说话人1 00:15\n闻溪，你觉得呢？\n说话人2 00:16\n大家好，我叫许澜，我来自春风公司，担任产品经理。');
    expect(candidateClues(doc, '说话人2').map(c => c.value)).toEqual(['闻溪', '许澜']);
    expect(captureBindingEvidence(doc, '说话人2', '许澜', person).facts).toEqual([
      { field: '单位', value: '春风公司', lines: [4] },
      { field: '会议所载岗位或职责', value: '产品经理', lines: [4] },
    ]);
    expect(captureBindingEvidence(doc, '说话人2', '闻溪', person).facts).toEqual([]);
  });

  it('当前绑定及版本吻合时返回原文，回放幂等，改绑或换稿后失效', () => {
    const project = (a: typeof asset) => projectProfileEvidence(person, profile, [], [a]);
    expect(project(asset)).toEqual(project(asset));
    expect(profileFields({ role: null, org: null, aliases: [] }, project(asset).facts).org).toBe('春风公司');
    const invalid = project({ ...asset, content: '新版' }).facts;
    expect(profileFields({ role: '顾问', org: '春风公司', aliases: [] }, invalid)).toEqual({role:'顾问', org:null, aliases:[]});
    expect(project(asset).facts[0]).toMatchObject({ value: '春风公司', state: 'verified',
      sources: [{ meetingId: sourceId, excerpts: [{ line: 3, text: source.split('\n')[2] }] }] });
    expect(project({ ...asset, content: '新版' }).facts[0]?.state).not.toBe('verified');
    expect(project({ ...asset, bindings: [{ ...binding, personId: 'other' }] }).facts[0]?.state).not.toBe('verified');
    expect(projectProfileEvidence(person, profile, [], []).facts).toEqual([]);
  });
});
