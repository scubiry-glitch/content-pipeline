import { describe, expect, it } from 'vitest';
import {
  reviewDocumentOwnership,
  type OwnershipDocument,
} from '../../../src/modules/content-library/documents/ownership.js';

const sample = (id: string, change: Partial<OwnershipDocument> = {}): OwnershipDocument => ({
  id,
  title: '星图运行月报 2026-08 v2',
  paths: ['projects/星图/月报.md'],
  contentLead: '本期星图运行月报记录了交付进度。',
  clearanceMarker: false,
  category: null,
  lineKeys: [],
  confirmed: [],
  excluded: [],
  ...change,
});
const a = sample('a', { title: '星图运行月报 2026-06', lineKeys: ['L'], confirmed: ['L'] });
const b = sample('b', { title: '星图运行月报 2026-07', lineKeys: ['L'], confirmed: ['L'] });
function read(...docs: OwnershipDocument[]) {
  return reviewDocumentOwnership([a, b, ...docs]);
}

describe('按工作区可见证据复核整批文档', () => {
  it('同目录、同系列、正文印证和两份已确认先例才给出唯一线，版本独立', () => {
    const result = read(sample('aug'), sample('sep', { title: '星图运行月报 2026-09（修订版）' }));
    expect(result.map((x) => [x.id, x.status, x.lineKey, x.examples])).toEqual([
      ['aug', 'suggested', 'L', ['a', 'b']],
      ['sep', 'suggested', 'L', ['a', 'b']],
    ]);
  });
  it('识别有专名的系列和用途后缀，混合来源可由一个明确的项目目录印证', () => {
    const change = {
      title: '星图交付发展汇报 行领导讨论稿 v2',
      paths: ['feishu/file.md', 'projects/星图交付/file.md'],
      contentLead: '主题：星图交付进入第三阶段。',
    };
    expect(
      reviewDocumentOwnership([
        { ...a, ...change },
        { ...b, ...change, title: '星图交付发展汇报 初版' },
        sample('c', { ...change, title: '星图交付发展汇报 新版 一页版' }),
      ])[0],
    ).toMatchObject({ lineKey: 'L', status: 'suggested' });
  });
  it('通用来源目录的日期系列也需要独立正文证据，同名但正文属于另一项目则保留', () => {
    const change = {
      title: '🗂 星图交付核验周报 (2026年08月01日)',
      paths: ['feishu/1.md'],
      contentLead: '星图交付核验完成第三阶段。',
    };
    const docs = [
      { ...a, ...change },
      { ...b, ...change, title: '星图交付核验周报0808' },
    ];
    expect(
      reviewDocumentOwnership([...docs, sample('c', { ...change, title: '星图交付核验周报0815' })])[0].lineKey,
    ).toBe('L');
    expect(
      reviewDocumentOwnership([
        ...docs,
        sample('c', { ...change, contentLead: '# ' + change.title + '\n对其他产品进行验收。' }),
      ])[0].lineKey,
    ).toBeNull();
  });
  it('通用文件名可用正文声明的项目和已确认先例归属，图签的其他项目会阻止沿用', () => {
    const project = {
      paths: ['projects/蓝禾空间改造/版本/图纸.md'],
      contentLead: '项目名称：蓝禾空间改造\n平面说明。',
    };
    const docs = [
      { ...a, ...project, title: '设计交付' },
      { ...b, ...project, title: '现场进度' },
    ];
    expect(reviewDocumentOwnership([...docs, sample('c', { ...project, title: 'test' })])[0]).toMatchObject({
      lineKey: 'L',
      status: 'suggested',
    });
    expect(
      reviewDocumentOwnership([
        ...docs,
        sample('c', { ...project, title: 'test', contentLead: '工程名称：蓝禾交易中心' }),
      ])[0].status,
    ).toBe('ambiguous');
    expect(
      reviewDocumentOwnership([
        ...docs,
        sample('c', { ...project, title: 'test', contentLead: '引用了蓝禾空间改造的例子。' }),
      ])[0].lineKey,
    ).toBeNull();
  });
  it.each([
    { paths: ['projects/另一项/月报.md'] },
    { paths: [] },
    { contentLead: '# 星图运行月报 2026-08 v2\n这是别的建设项目。' },
    { paths: ['projects/星图/a.md', 'projects/另一个项目/b.md'] },
    { title: 'test', contentLead: '实质研究内容' },
  ])('标题、模糊目录或缺正文时保留待核 %j', (change) => {
    expect(read(sample('c', change))[0].status).toBe('insufficient');
  });
  it('人工移出、多个目标、敏感路径或密级标记分别列为例外', () => {
    expect(read(sample('c', { excluded: ['L'] }))[0].status).toBe('excluded');
    expect(read(sample('c', { paths: ['projects/星图/a.md', 'x/_sensitive_/b.md'] }))[0].status).toBe('clearance');
    expect(read(sample('c', { clearanceMarker: true }))[0].status).toBe('clearance');
    expect(read(sample('other', { lineKeys: ['L2'], confirmed: [] }), sample('c'))[0].status).toBe('ambiguous');
  });
  it('一份先例、自动推断或有密级冲突的先例不能推广，过程件和个人资料排除', () => {
    expect(reviewDocumentOwnership([a, { ...b, confirmed: [] }, sample('c')])[0].status).toBe('insufficient');
    expect(reviewDocumentOwnership([a, { ...b, clearanceMarker: true }, sample('c')])[0].status).toBe(
      'insufficient',
    );
    expect(read(sample('c', { category: 'artifact' }), sample('d', { category: 'personal' }))).toEqual([]);
  });
});
