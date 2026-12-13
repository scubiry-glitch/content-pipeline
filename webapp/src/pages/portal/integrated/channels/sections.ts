export const sections = {
  meetings: {
    name: '会议', title: '会议纪要', original: '/meeting/today', series: '议事录',
    lines: [
      ['会议库', '/meeting/library', '按日期与项目查找'],
      ['跨会演变', '/meeting/longitudinal', '沿时间追踪变化'],
      ['人物花名册', '/meeting/people-roster', '核对参会身份'],
      ['执行账本', '/ceo/external/library', '追溯承诺与决策'],
    ],
    focus: ['承诺跟进', '哪些承诺到了兑现的日子？', '本周到期', '/meeting/today?followUp=due'],
    action: ['新建会议', '/meeting/new'],
  },
  knowledge: {
    name: '知识库', title: '知识库', original: '/kb', series: '藏书录',
    lines: [
      ['文档库', '/kb/documents', '按主题查阅原文'],
      ['知识图谱', '/kb/graph', '从节点寻找关联'],
      ['时间线', '/kb/timeline', '顺着时间读资料'],
      ['研究成果', '/kb/research-products', '回看专题研究'],
    ],
    focus: ['故事线', '同一件事，在不同资料里如何展开？', '翻阅故事线', '/kb/storylines'],
    action: ['上传资料', '/kb/ingest'],
  },
  ceo: {
    name: '经营全景', title: '经营全景', original: '/ceo/internal/ceo', series: '观局录',
    lines: [
      ['全景画板', '/ceo/internal/ceo/panorama', '查看全局信号'],
      ['规划工作台', '/ceo/internal/ceo/planning', '核对安排与依据'],
      ['项目全景', '/ceo/internal/ceo/compass/atlas', '检视项目投入'],
      ['本周复盘', '/home-preview?tab=review', '回看判断与兑现'],
    ],
    focus: ['CEO 六室', '这周的精力，用在了最重要的事上吗？', '查看方向', '/ceo/internal/ceo/compass'],
    action: ['本周安排', '/home-preview?tab=week'],
  },
  experts: {
    name: '专家顾问', title: '专家顾问', original: '/expert-library', series: '问策录',
    lines: [
      ['专家对话', '/expert-chat', '向一位专家请教'],
      ['专家对比', '/expert-comparison', '对照专业背景'],
      ['专家全景', '/expert-panorama', '按领域浏览'],
      ['专家网络', '/expert-network', '查看专家间的联系'],
    ],
    focus: ['专家辩论', '同一个判断，持反对意见的人会怎么说？', '发起辩论', '/expert-debate'],
    action: ['咨询专家', '/expert-chat'],
  },
  studio: {
    name: '内容工坊', title: '内容工坊', original: '/tasks', series: '著述录',
    lines: [
      ['内容资产', '/assets', '查找写作素材'],
      ['研报库', '/assets/reports', '核实数据出处'],
      ['热门素材', '/assets/popular', '浏览近期话题'],
      ['上传资料', '/kb/ingest', '收录新的参考资料'],
    ],
    focus: ['内容流水线', '从选题到交稿，哪篇稿子需要再看一眼？', '查看进度', '/dashboard'],
    action: ['查找素材', '/assets'],
  },
} as const;

export type Section = keyof typeof sections;
export type DeskPage = Section | 'moments';
export const channelKeys = Object.keys(sections) as Section[];
export const channelPath = (key: DeskPage) => '/home-preview/' + key;
