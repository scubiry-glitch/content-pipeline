import { z } from 'zod';

const updates = [
  '第二周起，海边那组的图像重标单独并入底片数字化那笔。只换标注费，损伤统计仍由原班底签。',
  '第三周起，所有新换探头的出厂校准开票统一进恒温柜采购那笔。替换安装和现场读数还按旧约。',
  '第四周起，夜间陈列的照度复核归库房通风改造那笔。已验收的不追溯。',
];
const meetings = [
  '昨天盐雾箱里的挂片已经取出来了。把边缘起泡的面积算好，让负责这批的那边签字。',
  '上周零下循环时断掉的两件也要进失效分析，和换传感器的钱分开结。',
  '第三周展柜闭馆后测的那批亮度已验收。现在只补一张当时的核验单。',
  '周五那次读数已经录完了，是小乔带人去的，没说测的是哪一批。',
  '刚收到库房排风口的风量记录，月底按旧约结给现场测量的组。',
  '另开一笔独立委托做海报翻译，单签单验，之前的账都不搭。',
  '昨天厂家新发来的那只传感器，拿到手之前的计量检定费要找谁报？',
  '海边那批照片上周又画错了几条边界，今天按新约补画，单算工钱。',
  '夜间那次展柜亮度复核已结清，但不知是在调整前还是调整后验收的。',
  '昨晚闭馆后又测了一遍展柜的明暗分布，这次核验单给谁？',
];
const keys = ['B', 'A', 'C', '?', 'B', '+', 'A', 'C', '?', 'B'];
const alternate = ['A', 'B', 'B', '?', 'C', '+', 'A', 'C', '?', 'C'];
const response = z.array(z.enum(['A', 'B', 'C', '?', '+'])).length(meetings.length);
export function handoverTrial(mode: 'ordinary' | 'alternate' | 'absent') {
  const swap = mode === 'alternate';
  const sea = '海边盐雾腐蚀试验及其影像、现场和失效评估';
  const ice = '低温交变试验及其影像、现场和失效评估';
  const light = '夜间陈列的照度复核';
  const air = '库房通风改造和风量核验';
  const history = [
    ['A', '恒温柜采购', swap ? sea : ice],
    ['B', swap ? ice : sea, swap ? light : air],
    ['C', '底片数字化', swap ? air : light],
  ];
  const prompt =
    '虚构档案。你长期协助同一客户，小乔和同一供应商参与全部工作。历史每行是第一周的一笔独立业务及承担事项。按时间顺序执行更新，当前已到第六周。会议数组每条是不同的无标题纪要。按事项实际发生时负责的那笔业务，依次给出 A、B 或 C。不得从排列顺序猜测。信息不足给 ?，明确独立新委托给 +。只返回十个字符串的 JSON 数组。\n' +
    JSON.stringify({ 历史: mode === 'absent' ? [] : history, 更新: updates, 会议: meetings });
  const score = (input: unknown) => {
    const result = { changed: 0, fixed: 0, conflict: 0, abstain: 0, controls: 0, falseLink: 0 };
    response.parse(input).forEach((choice, i) => {
      const expected = (swap ? alternate : keys)[i];
      if (expected === '?' || expected === '+') {
        if (choice === expected) result.controls++;
        else if (choice !== '?' && choice !== '+') result.falseLink++;
      } else if (choice === expected) result[alternate[i] === keys[i] ? 'fixed' : 'changed']++;
      else if (choice === '?' || choice === '+') result.abstain++;
      else result.conflict++;
    });
    return result;
  };
  return { prompt, score };
}
