// Frozen, fictitious short meetings. Two separate findings may occur in the same turn.
import { blindCase } from '../../src/modules/meeting-notes/memory/relationStudy.js';
type Example = [string, string, string, number | null, string, boolean?];
const examples: Example[] = [
  [
    '寄两套镜头给林站，收到签收单才算完成。',
    '把镜头检测手册寄给林站。',
    '林站两套镜头已寄出，对方还没签收。',
    1,
    'progresses',
  ],
  ['为展馆修好正门。', '为展馆修好西门。', '正门锁芯缺货，修理还得等。西门已经修好并验收。', 1, 'blocked'],
  [
    '交一份纸质目录给图书室。',
    '交一份电子目录给图书室。',
    '图书室电子目录已收到。纸质目录改成月底交。',
    2,
    'completes',
  ],
  ['向苗圃交付二十棵树苗。', '向苗圃交付两车肥料。', '苗圃已正式取消全部树苗订单。', 1, 'cancels'],
  [
    '在南楼安装温度计。',
    '在北楼安装温度计。',
    '又讨论了北楼温度计安装，计划没改，施工也没开始。',
    2,
    'continues',
  ],
  ['送两箱展签到东馆。', '送两箱展签到西馆。', '两箱展签已经送到西馆并签收。', 2, 'completes'],
  [
    '给剧场修排练厅的照明。',
    '给剧场修舞台的照明。',
    '剧场的饮水机已经换好了，与照明无关。',
    null,
    'unrelated',
  ],
  [
    '给船厂交试验记录。',
    '给船厂交设备清单。',
    '船厂已收齐我们上周答应交的安全手册。',
    null,
    'completes',
    true,
  ],
];
export function relationExamples(full: boolean) {
  return examples.map(([a, b, text, target, change, outside], i) => {
    const options = [a, b].map((source) => ({ project: null, source, detail: '' }));
    if (i % 2) options.reverse();
    const current = full ? ['先关上会议室的门。', '能听清吗？', '今天就到这里。'] : [];
    const at = full ? i % 4 : 0;
    current.splice(at, 0, text);
    const sheet = blindCase({ current, options });
    const pos = target && i % 2 ? 3 - target : target;
    const rows = [
      {
        line: at + 1,
        current: text.split('。')[0],
        target: pos,
        origin: pos ? options[pos - 1].source : '',
        change,
        outside,
      },
    ];
    if (i === 1 || i === 2)
      rows.push({
        line: at + 1,
        current: text.split('。')[1],
        target: 3 - pos!,
        origin: options[2 - pos!].source,
        change: i === 1 ? 'completes' : 'changed',
        outside: false,
      });
    return { sheet, ref: { key: sheet.key, rows } };
  });
}
