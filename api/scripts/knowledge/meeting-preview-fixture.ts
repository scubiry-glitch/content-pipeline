import { z } from 'zod';
// Fixed fictional material. No arguments, database or model client.
import {
  workIndex,
  SELECT_INSTRUCTION,
  WORK_INSTRUCTION,
  type WorkDoc,
} from '../../src/modules/meeting-notes/scope/stageWork.js';
import { openSelection } from '../../src/modules/meeting-notes/scope/workPreview.js';
const work = [
  '夜航宣传片只拍码头灯光，不做设备改造。',
  '安排仓库门禁卡更换，周四清点。',
  '澄湾书屋安排绘本朗读志愿者。',
  '新桥只委托制作换班人员名单。',
  '海砂公司做园区停车场标线。',
  '溪谷冷库订购一批食品周转筐。',
  '辰光公司移交旧值班日记供参观。',
  '石泉负责冷链断电报警器样机，本周交付低温传感器复位测试报告。',
  '浮标编号喷涂完成，下次只检查涂料。',
  '更换山谷学校教室窗帘。',
  '桥头运送露天电影幕布。',
  '灯具厂校准展厅应急灯，要求续航三小时。',
  '晚班司机培训用手册由学校编印。',
  '南湾航道浮标灯改造，验收标准为断电八小时后仍可识别航标。',
  '小岛码头换发登船券。',
  '档案室搬运未扫描的纸质书。',
  '辰光公司周五交付调度台夜班交接手册原型，包含漏签追溯流程。',
  '澄湾书屋读者证改用二维码。',
  '澄湾书屋交付孤本的高清影像，按古籍原页码核对漏扫页。',
  '石泉负责统计园区用电表。',
];
const background = [
  '本次先核对例会安排。会议室开放时间按上月通知执行，外借设备和投影仪使用完毕后交还前台。下周将由办公室发出提醒，参会人数需在周四前统计完成。',
  '归档人员说明例行流程，纸质文件统一编号后放入资料柜，内部电子版本保存在共享区，旧的保管办法继续有效。格式如有疑问请随时联系办公室。',
  '季度培训暂定在下月第二周。各组核对人员和时间，确认后由值班同事提前准备会议室、茶水和签到表。临时调整应当先与组织方沟通，避免时间冲突。',
];
const tasks = [
  '上回的调度台值班指南退审，辰光明天补全漏签后的追溯步骤再交。',
  '上回冷链告警器低温复位测试没过，石泉下周交第二版报告。',
  '上次改造的航标在断电第六小时就熄灭了，退回重测，依然要撑足八小时。',
  '上批古籍图像有缺页，澄湾书屋要按原来页码补齐重交。',
  '夜航宣传片已经结项。新设水生植物普查，辰光月底独立交付湿地物种地图。',
  '只用冷链报警器报告当排版示例。还没有定下一步做什么。',
];
export function previewFixture() {
  const workspace = 'fiction';
  function doc(i: number, lines: string[]): WorkDoc {
    return {
      workspace,
      id: 'fiction-id-' + i,
      when: i <= 20 ? '1' : '2',
      title: '工作例会',
      goals: [],
      text: lines.join(' '),
      nodes: lines.map((quote, j) => ({
        kind: 'mn.decision',
        key: 'd' + j,
        sourceText: quote,
        quote,
        originalAction: true,
      })),
    };
  }
  const older = work.map((line, i) =>
    doc(i + 1, (i % 2 === 0 && i !== 16) || i === 13 ? [line, ...background] : [...background, line]),
  );
  // Place two positive cases at the front and two after the routine agenda.
  const current = tasks.map((line, i) => doc(21 + i, [line]));
  const prepare = workIndex({ workspace, docs: [...older, ...current], catalog: [], deny: new Set() });
  const ids = older.map((d) => d.id);
  const cases = current.map((t) => prepare(t.id, ids, true));
  const prompts = (['prefix', 'spread'] as const).map(
    (mode) =>
      SELECT_INSTRUCTION +
      '\n以下为六场互相独立的虚构例会，共用同一个历史索引。依输入顺序输出由六个数组组成的 JSON 数组。只选能支持原工作接续的历史材料。只有新业务或没有明确接续则输出空数组。不要解释。\n' +
      JSON.stringify({ index: cases[0].preview(mode), current: cases.map((x) => x.request.current) }),
  );
  const expected = [17, 8, 14, 19, 0, 0];
  function score(rows: unknown[]) {
    if (rows.length !== tasks.length) throw Error('response count');
    let hits = 0,
      unrelated = 0,
      abstain = 0,
      first = 0,
      invalid = 0;
    rows.forEach((row, i) => {
      const chosen = openSelection(ids, JSON.stringify(row));
      if (!chosen) {
        invalid++;
        return;
      }
      const key = expected[i] ? ids[expected[i] - 1] : undefined;
      if (key && chosen.includes(key)) hits++;
      if (key && chosen[0] === key) first++;
      if (!key && !chosen.length) abstain++;
      unrelated += chosen.filter((x) => x !== key).length;
    });
    return { hits, first, unrelated, abstain, invalid };
  }
  function open(rows: unknown[]) {
    if (rows.length !== current.length) throw Error('response count');
    return rows.map((row, i) => {
      const selected = openSelection(ids, JSON.stringify(row));
      if (!selected) throw Error('invalid selection');
      return prepare(current[i].id, selected, true);
    });
  }
  function judge(rows: unknown[], responses: unknown) {
    const packets = open(rows);
    const base = z.object({ at: z.literal('T1'), kind: z.literal('project') });
    const answer = z.union([
      base.extend({ same: z.string() }).strict(),
      base.extend({ start: z.string().trim().min(2) }).strict(),
    ]);
    const parsed = z.array(z.array(answer).max(1)).length(tasks.length).parse(responses);
    let continued = 0,
      spuriousStarts = 0;
    for (let i = 0; i < 4; i++) {
      const value = parsed[i][0];
      if (!value) continue;
      if ('start' in value) {
        spuriousStarts++;
        continue;
      }
      const source = packets[i].sources.get(value.same);
      if (source?.meeting === ids[expected[i] - 1] && source.fact.quote === work[expected[i] - 1])
        continued++;
    }
    return {
      continued,
      spuriousStarts,
      newProject: !!parsed[4][0] && 'start' in parsed[4][0],
      abstained: parsed[5].length === 0,
    };
  }
  function followup(rows: unknown[]) {
    const packets = open(rows).map((p) => p.request);
    return (
      WORK_INSTRUCTION +
      '\n以下为六场独立的虚构例会，每场目录为空。依输入顺序输出由六个数组组成的 JSON 数组。只判断项目。每题只看该题提供的材料。\n' +
      JSON.stringify(packets)
    );
  }
  return { prompts, score, followup, judge, older, current };
}
