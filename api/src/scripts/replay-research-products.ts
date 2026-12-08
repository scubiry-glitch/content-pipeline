// Run per workspace against archived inputs. No DB, model, network, or delivery calls.
import { readFile, writeFile, mkdir, unlink, rename } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import JSZip from 'jszip';
import { v5 } from 'uuid';
import { archiveTopics } from '../modules/research-products/composition.js';
import {
  date,
  gateNames,
  hash,
  initialProducts,
  type Evidence,
  type Gate,
} from '../modules/research-products/contracts.js';
import { render } from '../modules/research-products/render.js';
import type { Run } from '../modules/research-products/store.js';

async function main() {
  const { values } = parseArgs({
    options: {
      domain: { type: 'string' },
      topics: { type: 'string' },
      'daily-zip': { type: 'string' },
      out: { type: 'string' },
    },
  });
  const domain = values.domain;
  if (!values.out || !['98wiki', '99wiki'].includes(domain ?? '') || !values.topics === !values['daily-zip'])
    throw new Error('使用 --domain 98wiki|99wiki，--topics 门控JSON 或 --daily-zip 日报ZIP，再指定 --out');
  if (values['daily-zip'] && domain !== '99wiki') throw new Error('一一日报归属 99wiki');
  const path = resolve((values.topics ?? values['daily-zip'])!);
  const bytes = await readFile(path);
  const archiveHash = hash(bytes);
  const isDaily = !!values['daily-zip'];
  let day: string, result: Record<string, any>;
  const evidence: Evidence[] = [];
  function source(title: string, quote: string, origin: string, locator: string) {
    const id = v5(archiveHash + '/' + locator, v5.URL);
    const e: Evidence = {
      id,
      title,
      quote,
      origin,
      locator,
      digest: hash(quote),
      sourceId: null,
      observedAt: day + 'T00:00:00.000Z',
      verification: 'pending',
      confidentiality: 'internal',
      channel: '',
      figure: '',
      basis: '',
    };
    evidence.push(e);
    return id;
  }
  if (values.topics) {
    const archive = archiveTopics(JSON.parse(bytes.toString()), domain!);
    day = date.parse(archive.date);
    result = {
      topics: archive.selected.map((t, i) => {
        const label = String(t.tier),
          tier = label.includes('高热') ? '当期高热' : label.includes('加速') ? '加速趋势' : '前瞻';
        const ids = [
          source(
            String(t.title),
            String(t.gates.T7 ?? '原档缺少来源说明'),
            domain + ' 当日门控档案',
            '选题 ' + (i + 1) + ' 的 T7 记录',
          ),
        ];
        const gates = Object.fromEntries(
          gateNames.map((k) => {
            const value = t.gates[k];
            const status: Gate['status'] = !value
              ? 'unknown'
              : /FAIL|NO.GO/i.test(value)
                ? 'fail'
                : /PASS\*|CONDITIONAL/.test(value)
                  ? 'conditional'
                  : /PASS/.test(value)
                    ? 'pass'
                    : 'unknown';
            return [k, { status, reason: value ?? '原档未记录' }];
          }),
        );
        return {
          key: String(t.title),
          title: String(t.title),
          tier,
          mechanism: t.gates.T6 ?? '原档未记录机制',
          responsible: String(t.responsible ?? '原档未记录责任人'),
          action: t.gates.T4 ?? '原档未记录动作',
          evidenceIds: ids,
          gates,
          incremental: t.gates.T8 ?? '',
        };
      }),
      rejected: archive.rejected.map((t) => ({
        title: String(t.title ?? t.signal ?? '未题名'),
        reason: String(t.reason ?? t.action ?? '原档未记录原因'),
      })),
    };
  } else {
    const zip = await JSZip.loadAsync(bytes);
    const py = await zip.file('consumer-finance-daily-report/daily_credit_report.py')?.async('string');
    if (!py) throw new Error('原包缺少日报脚本');
    const extract = spawnSync(
      'python3',
      [
        '-c',
        [
          'import ast,sys,json',
          'wanted={"DATE","DATE_NOTE","KEYDATA","SECTIONS","INSIGHTS","SOURCE_NOTE"}',
          'a={}',
          'for n in ast.parse(sys.stdin.read()).body:',
          ' if isinstance(n,ast.Assign) and len(n.targets)==1 and isinstance(n.targets[0],ast.Name) and n.targets[0].id in wanted:',
          '  a[n.targets[0].id]=ast.literal_eval(n.value)',
          'print(json.dumps(a,ensure_ascii=False))',
        ].join('\n'),
      ],
      { input: py, encoding: 'utf8' },
    );
    if (extract.status !== 0) throw new Error('读取日报常量失败');
    const native = JSON.parse(extract.stdout);
    day = date.parse(native.DATE);
    const note = source('原日报来源注记', native.SOURCE_NOTE, day + ' 原包 SOURCE_NOTE', '页末来源清单');
    result = {
      date: day,
      dateNote: native.DATE_NOTE,
      sourceNote: native.SOURCE_NOTE,
      keyData: native.KEYDATA.map(([value, label]: string[]) => ({ value, label, evidenceId: note })),
      sections: native.SECTIONS.map((s: any, si: number) => ({
        title: s.name,
        items: s.items.map((i: any, ii: number) => ({
          title: i.t,
          fact: i.d,
          interpretation: i.imp ?? '',
          evidenceIds: [source(i.t, i.d, i.src, '栏目 ' + (si + 1) + ' 条目 ' + (ii + 1))],
        })),
      })),
      insights: native.INSIGHTS.map(([heading, body]: string[]) => ({
        text: heading + ' · ' + body,
        evidenceIds: [note],
      })),
      gaps: ['本次回放沿用原档信源标注。部分条目只有媒体和日期，原文链接及独立核验结果待补。'],
    };
  }
  const key = isDaily ? 'credit-daily' : 'learning';
  const config = initialProducts(domain as '98wiki' | '99wiki')[key]!;
  const run: Run = {
    id: v5(archiveHash, v5.URL),
    workspace_id: v5(domain!, v5.URL),
    product: key,
    kind: isDaily ? 'daily' : 'topics',
    business_key: day,
    version: 1,
    issue_date: day,
    state: 'ready',
    step: 'compose',
    input: { config, configRevision: 1, cutoff: day + 'T00:00:00Z', evidence },
    result,
    decisions: [],
    claim: null,
    attempts: 1,
    error: null,
  };
  const dir = join(resolve(values.out), domain!, day + '-' + run.kind);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const artifacts = await render(run, result);
  const indexPath = join(dir, 'acceptance.json');
  const prior = await readFile(indexPath, 'utf8')
    .then((t) => JSON.parse(t))
    .catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      return null;
    });
  for (const a of artifacts) await writeFile(join(dir, a.name), a.data, { mode: 0o600 });
  const receipt = {
    domain,
    product: key,
    day,
    replay: '原档结构回放',
    sourceSha256: archiveHash,
    modelCalls: 0,
    externalMessages: 0,
    evidenceCount: evidence.length,
    selected: result.topics?.length,
    rejected: result.rejected?.length,
    sections: result.sections?.length,
    newsItems: result.sections?.reduce(
      (total: number, section: { items: unknown[] }) => total + section.items.length,
      0,
    ),
    files: artifacts.map((a) => ({ name: a.name, sha256: hash(a.data) })),
  };
  await writeFile(indexPath + '.tmp', JSON.stringify(receipt, null, 2), { mode: 0o600 });
  await rename(indexPath + '.tmp', indexPath);
  for (const f of prior?.files ?? []) {
    if (/^report-page-\d+\.png$/.test(f.name) && !artifacts.some((a) => a.name === f.name)) {
      const stale = join(dir, f.name);
      const old = await readFile(stale).catch(() => null);
      if (old && hash(old) === f.sha256) await unlink(stale);
    }
  }
  console.log(JSON.stringify({ dir, ...receipt, files: artifacts.length }));
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
