// Redacted 2026-12-08 Part A titles. Each source archive uses its original field names.
// Internal notes, chat identifiers and source URLs absent from the archives are omitted.
const accepted = (title: string, tier: string, mechanism: string) => ({
  title,
  tier,
  gate_result: 'GO',
  T6: 'PASS ' + mechanism,
});
export const archive98 = {
  domain: '98wiki',
  date: '2026-12-08',
  selected_topics: [
    accepted('房地产发展新模式如何落到制度与风险化解', '当期高热', '住房制度经由项目交付影响交易预期'),
    accepted('南京存量房佣金与房款双监管的边界', '加速趋势', '资金监管由房款延伸至佣金'),
    accepted('住建工作会议的任务如何转为可跟踪指标', '前瞻', '政策任务需要对应可观测的制度进度'),
  ],
  rejected_topics: [{ title: '重复事件线索（脱敏节选）', reason: '近期待核信号重复' }],
};
export const archive99 = {
  domain: '99wiki',
  date: '2026-12-08',
  topics: [
    accepted('年度经济定调如何传导到银行条线', '当期高热', '政策定调经由条线会议传导至经营计划'),
    accepted('客户尽调办法如何传导到零售流程', '加速趋势', '尽调要求经由开户环节影响运营'),
    accepted('跨境财富增长与在岸私行能力的关系', '前瞻', '离岸配置影响本地私行服务路径'),
  ],
  signals: { avoided: [{ signal: '既有资本议题（脱敏节选）', action: '历史主题已有记录' }] },
};
