/** The 115 methodology's seven review dimensions. Examples here illustrate the criteria without tenant material. */
export const goldRubric = [
  {
    id: 'single_meeting',
    name: '单会',
    step: 'S1',
    positive: '纪要分别列出事实、判断与建议，每项决定能定位到发言和责任人。',
    negative: '全文只剩结论，读者找不到对应发言。',
  },
  {
    id: 'skeleton',
    name: '骨架',
    step: 'S2',
    positive: '用可重复使用的能力命名主体，把城市和机构挂到对应维度。',
    negative: '按城市复制多套名称相同的能力树。',
  },
  {
    id: 'structure',
    name: '结构',
    step: 'S3',
    positive: '分支有明确议题，同一成员在不同分支出现时能解释原因。',
    negative: '大量材料堆在“综合”下，无法追溯它们之间的关系。',
  },
  {
    id: 'content',
    name: '内容',
    step: 'S3',
    positive: '多份有出处的材料围绕同一议题，能说明判断怎样形成。',
    negative: '题目相近的文件被放在一起，缺少支持结论的证据。',
  },
  {
    id: 'causal',
    name: '因果',
    step: 'S3/S5',
    positive: '关联写明机制和依据，可以沿上游原因追到后续结果。',
    negative: '只因两件事先后发生就认定前者导致后者。',
  },
  {
    id: 'coverage',
    name: '覆盖',
    step: 'S4/S5',
    positive: '人物、项目和知识有明确坐标；矩阵空白可追到缺失资料。',
    negative: '用宽泛标签填满矩阵，无法说明真实覆盖情况。',
  },
  {
    id: 'tension',
    name: '张力',
    step: 'S5',
    positive: '综述并列两方相抵的判断，指出哪条证据可以区分它们。',
    negative: '把意见分歧合并成一句所有人都同意的结论。',
  },
] as const;
