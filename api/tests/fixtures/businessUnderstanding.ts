// Hand-authored fiction. Freeze cases before inference. Never include answers in model inputs.
import {
  makeTrial,
  applyLabels,
  type Material,
} from '../../src/modules/meeting-notes/memory/understanding.js';
type Old = [string, string, string, string, string?];
type Question = [string, number | null, string, string];
type Block = { past: [Old, Old]; questions: Question[] };
const blocks: Block[] = [
  {
    past: [
      [
        '周四把两台水下录音机交给科考队，以对方验收签字为准。',
        '箱子别用上回那种薄的，码头这周天天刮风，外包装防水还要再找人试。',
        '交付两台水下录音机',
        '科考队用回执确认两台均能工作',
        '科考队给录音机取的验收单号是白帆六号。',
      ],
      [
        '把水下录音机的培训视频交给船员班。',
        '视频长度最多半小时，字幕要留一份可编辑的，下周会有人来借场地。',
        '交付录音教程',
        '培训以船员班收到视频为准',
        '视频归档在蓝帆三号。',
      ],
    ],
    questions: [
      ['白帆六号对方已把两台都验收签字了。', 1, 'completes', '两台都验收签字'],
      [
        '船员班只收到了录音机培训视频的上半集，后半集明天发。',
        2,
        'progresses',
        '只收到了录音机培训视频的上半集',
      ],
      ['科考队这回请我们给新来的船员订救生衣，和录音机没关系。', null, 'unrelated', '给新来的船员订救生衣'],
    ],
  },
  {
    past: [
      [
        '给旧桥做夜间照明安全测试，必须封路后才能测。',
        '桥边的施工队最近换了车，设备间钥匙在值班室，借之前都要登记。',
        '测试旧桥夜间照明',
        '封路是安全测试的前置条件',
        '照明试验在台账上登记为银狐。',
      ],
      [
        '给新桥安装行人计数器，先装东端再装西端。',
        '安装前把扶梯和工具箱都找出来，东边的车位留一个给安装车停放。',
        '两端安装计数器',
        '两端都要安装',
        '新桥计数项目简称赤狐。',
      ],
    ],
    questions: [
      ['赤狐以后只装西端，东边那个点取消了，其他不动。', 2, 'changed', '以后只装西端'],
      [
        '旧桥封路申请退回来了，夜间照明安全测试卡在这里做不了。',
        1,
        'blocked',
        '夜间照明安全测试卡在这里做不了',
      ],
      ['新桥的行人计数器两端都装好了，现场确认完毕。', 2, 'completes', '两端都装好了'],
    ],
  },
  {
    past: [
      [
        '月底前给木工坊交一套儿童桌椅的设计图。',
        '打印机上周坏过一次，周末如果要加班记得提前和值班的同事说一声。',
        '交付儿童桌椅设计图',
        '只交设计图，不含实物',
        '木工坊把图纸订单登记成竹叶。',
      ],
      [
        '下周给幼儿园送十套儿童桌椅实物。',
        '车库有个空的架子可以放，装车前确认门卫午休结束，车高也要确认。',
        '送十套儿童桌椅',
        '十套实物交付幼儿园',
        '幼儿园这批实物的代号是青苗。',
      ],
    ],
    questions: [
      ['青苗这一单园方正式撤单了，全部停止，不再交货。', 2, 'cancels', '园方正式撤单了'],
      ['儿童桌椅的设计图又讨论了一遍，木工坊还没拿到，也没有新决定。', 1, 'continues', '又讨论了一遍'],
      ['木工坊新请我们教孩子们做竹叶书签，下周试课。', null, 'unrelated', '做竹叶书签'],
    ],
  },
  {
    past: [
      [
        '替博物馆修复一只老钟，原件要能正常走时。',
        '车间目前比较空，后面还要搬来另外一套机器，等电工检查完再安排。',
        '修复老钟原件',
        '正常走时后归还',
        '老钟原件维修编号是月桂七。',
      ],
      [
        '给博物馆老钟的复制品做防震包装。',
        '采购部门最近换人了，所有费用明细都要交财务同事重新核过才能报销。',
        '包装老钟复制品',
        '复制品出馆前必须包装',
        '复制品包装编号是月桂九。',
      ],
    ],
    questions: [
      ['月桂七换了簧片，走时仍慢两分，下一步继续调。', 1, 'progresses', '走时仍慢两分'],
      ['馆里老钟复制品的防震包装已经全部做好。', 2, 'completes', '防震包装已经全部做好'],
      ['老钟原件还没修，零件没到，无法开工。', 1, 'blocked', '零件没到，无法开工'],
    ],
  },
];
export function fictionalTrials() {
  const cases = blocks.flatMap(({ past, questions }) =>
    questions.map(([text, target, change, current]) => {
      const options: Material['options'] = past.map(([source, raw, action, decision, report], i) => ({
        source,
        raw: [...(report ? [report] : []), raw],
        project: 'S' + (i + 1),
        action,
        decision,
        reports: report ? [report] : [],
      }));
      const trial = makeTrial({ current: [text], options });
      return {
        trial,
        label: {
          key: trial.key,
          target,
          change,
          current,
          origin: target ? options[target - 1].source : '',
          scope: target ? 'S' + target : null,
          next: '',
        },
      };
    }),
  );
  const trials = cases.map((x) => x.trial);
  return {
    trials,
    labels: applyLabels(
      trials,
      cases.map((x) => x.label),
    ),
  };
}
