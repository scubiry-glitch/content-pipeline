import type { IconName } from '../../prototype/meeting/_atoms';

// 目录、命令面板和页面页签共用这份定义。重算仍使用各数据源原有的轴。
export interface AxisTab {
  id: string;
  label: string;
  sub: string;
  icon: IconName;
  source?: { type: string; refs: string[] };
}

export const PEOPLE_TABS: AxisTab[] = [
  { id: 'commitments', label: '承诺与兑现', icon: 'check', sub: '按负责人查看承诺与进展',
    source: { type: 'mn-table', refs: ['mn_commitments'] } },
  { id: 'trajectory', label: '角色画像演化', icon: 'git', sub: '按会议回看角色变化',
    source: { type: 'mn-table', refs: ['mn_role_trajectory_points'] } },
  { id: 'speech', label: '发言质量', icon: 'mic', sub: '查看信息量、追问与引用情况',
    source: { type: 'mn-table', refs: ['mn_speech_quality'] } },
  { id: 'silence', label: '沉默信号', icon: 'wand', sub: '按议题查看发言与反常沉默',
    source: { type: 'composite', refs: ['mn_silence_signals', 'mn_commitments'] } },
  { id: 'belief', label: '信念轨迹', icon: 'arrow', sub: '同一人在同一议题上的判断变化',
    source: { type: 'mn-table', refs: ['mn_belief_drift_series'] } },
  { id: 'formation', label: '阵型', icon: 'layers', sub: '不同成员在讨论中的立场',
    source: { type: 'ceo-room-api', refs: ['/api/v1/ceo/war-room/formation'] } },
  { id: 'blind_spots', label: '盲区档案', icon: 'wand', sub: '查看认知偏差与前后矛盾',
    source: { type: 'composite', refs: ['mn_cognitive_biases', 'mn_belief_drift_series'] } },
  { id: 'manage', label: '人物管理', icon: 'users', sub: '维护姓名和历史别名',
    source: { type: 'mn-table', refs: ['mn_people'] } },
];

export const PROJECTS_TABS: AxisTab[] = [
  { id: 'provenance', label: '决策溯源', icon: 'git', sub: '从来源会议追溯决策变化',
    source: { type: 'composite', refs: ['mn_decisions', 'mn_decision_tree_snapshots'] } },
  { id: 'questions', label: '未决问题', icon: 'search', sub: '跨会议追踪尚未解决的问题',
    source: { type: 'mn-table', refs: ['mn_open_questions'] } },
  { id: 'risks', label: '风险跟进', icon: 'bolt', sub: '按热度查看风险与跟进行动',
    source: { type: 'composite', refs: ['mn_risks'] } },
  { id: 'responsibility', label: '责任盘点', icon: 'check', sub: '查看责任分配与兑现情况',
    source: { type: 'composite', refs: ['mn_commitments', 'ceo_attention_alloc'] } },
  { id: 'stakeholders', label: '对外影响', icon: 'target', sub: '查看利益相关方的影响力',
    source: { type: 'ceo-room-api', refs: ['/api/v1/ceo/situation/stakeholders'] } },
];

export const KNOWLEDGE_TABS: AxisTab[] = [
  { id: 'cognition', label: '判断与认知', icon: 'book', sub: '查看会议中的判断与新认知',
    source: { type: 'composite', refs: ['mn_judgments'] } },
  { id: 'assumptions', label: '假设清单', icon: 'layers', sub: '每个决策背后的未验证假设',
    source: { type: 'mn-table', refs: ['mn_assumptions'] } },
  { id: 'mental_models', label: '心智模型', icon: 'compass', sub: '查看本场用到的模型',
    source: { type: 'composite', refs: ['mn_mental_model_invocations', 'mn_mental_model_hit_stats'] } },
  { id: 'evidence', label: '证据层级', icon: 'layers', sub: '查看判断依据与证据等级',
    source: { type: 'mn-table', refs: ['mn_evidence_grades'] } },
  { id: 'counterfactuals', label: '反事实', icon: 'git', sub: '被否决的路径持续追踪',
    source: { type: 'mn-table', refs: ['mn_counterfactuals'] } },
  { id: 'consensus', label: '共识与分歧', icon: 'layers', sub: '同一议题的多场表态',
    source: { type: 'mn-table', refs: ['mn_consensus_tracks'] } },
  { id: 'concept', label: '概念辨析', icon: 'wand', sub: '识别同一个词的不同含义',
    source: { type: 'mn-table', refs: ['mn_concept_drifts'] } },
  { id: 'lineage', label: '议题谱系', icon: 'git', sub: '查看议题状态和变化',
    source: { type: 'composite', refs: ['mn_topic_lineage'] } },
  { id: 'external', label: '外脑批注', icon: 'book', sub: '查看引用来源和事后准确度',
    source: { type: 'mn-table', refs: ['mn_external_experts'] } },
];

export const EVOLUTION_TABS: AxisTab[] = [
  { id: 'drift', label: '信念漂移', sub: '同一人在同一议题上的判断变化', icon: 'arrow' },
  { id: 'topics', label: '议题脉络', sub: '查看同一议题在不同会议中的演进', icon: 'layers' },
  { id: 'tree', label: '决策树', sub: '跨会议的决策变化', icon: 'git' },
  { id: 'hitrate', label: '心智模型命中率', sub: '模型的激活与命中记录', icon: 'target' },
];
