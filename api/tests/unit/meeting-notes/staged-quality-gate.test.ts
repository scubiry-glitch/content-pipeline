import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { checkMeetingQuality, persistQualityGate, type QualityGateInput } from '../../../src/modules/meeting-notes/runs/staged/qualityGate.js';
import { groundedTitle, saveStagedTitle, titleNames } from '../../../src/modules/meeting-notes/titles/stagedTitle.js';
import { needsTopicTitle, titleVariant, topicTitleIssue } from '../../../src/modules/meeting-notes/titles/summaryTitle.js';

const mid = '11111111-1111-4111-8111-111111111111', run = '22222222-2222-4222-8222-222222222222';
const text = ['小林：我原来主张本月上线。', '小周：测试需要再跑两周。', '小林：我现在主张下月上线。'].join('\n');
function fixture() {
  const stage0 = buildStage0({ content: text });
  const input: QualityGateInput = { meetingId: mid, runId: run, workspaceId: null, sourceHash: createHash('sha256').update(text).digest('hex'),
    stage0, stage3: { issues: [], stats: { okBranches: ['people', 'tension'], transcriptTruncated: false, evidenceReview: {
      tension: { finding: 'not_observed', turns: [1, 2] }, belief: { finding: 'insufficient_source', turns: [1] },
    } } as any }, writeStatus: 'written' };
  const positions = [{ who: '小林', quote: '我原来主张本月上线', stance: '本月上线', turn: 1 },
    { who: '小周', quote: '测试需要再跑两周', stance: '再跑两周', turn: 2 }];
  const tension = { between:['小林','小周'], topic:'上线日期', conflict:'本月发布还是先完成两周测试', moments:positions.map(p=>p.who+'：'+p.quote), positions };
  const change = { who: '小林', before: positions[0].quote, trigger: positions[1].quote, after: '我现在主张下月上线',
    evidence: { before: { turn: 1, quote: positions[0].quote }, trigger: { turn: 2, quote: positions[1].quote }, after:{ turn: 3, quote:'我现在主张下月上线' } } };
  const analysis: any = { _generated:{ runId:run }, tension:[tension], newCognition:[change], crossView:[], consensus:[] };
  const page: any = { title:'发布计划与测试周期', analysis, version:'v', source_hash:input.sourceHash, participants:['小林','小周'].map(name=>({name,id:name})) };
  const rows: any[] = [{ topic:tension.topic, conflict:tension.conflict,between_ids:tension.between,moments:positions }];
  const confirmed: any[] = [];
  const failures = new Set<string>();
  const query = vi.fn(async (sql:string) => {
    for(const q of failures) if(sql.includes(q)) throw Error('unavailable');
    if(sql.includes('AS source_hash')) return { rows:[page] };
    if(sql.includes('FROM mn_meeting_participants mp')) return { rows:confirmed };
    if(sql.includes('FROM v_mn_meeting m')) return { rows:[{id:mid,title:page.title}] };
    if(sql.includes('FROM v_question_ledger')) return {rows:[{id:'q',meeting_id:mid,text:'测试结束后哪天上线',status:'open',anchor_turns:[2]}]};
    if(sql.includes('GROUP BY t.id')) return {rows};
    return { rows:[] };
  });
  return { input, page, analysis, change, tension, rows, confirmed, failures, db:{query} };
}
describe('写回后的 staged 质检', () => {
  it('keeps an incomplete individual roster open when the source only identifies attending groups', async () => {
    const f=fixture();
    f.page.participants=[];
    f.page.attendance_header='> 参会：人员名单待补，由项目组汇报，管理层出席。';
    const {checks}=await checkMeetingQuality(f.db,f.input);
    expect(checks.participants).toMatchObject({state:'needs_review',reasons:expect.arrayContaining(['empty_roster','partial_roster_described_in_source'])});
  });
  it('核对页面名册、仅由开放问题组成的议题、双方引文和有三处证据的变化',async()=>{
    const f=fixture(),r=await checkMeetingQuality(f.db,f.input);
    expect(r.level).toBe('ok');
    expect(Object.values(r.checks).map(c=>c.state)).toEqual(Array(5).fill('passed'));
    expect(r.checks.beliefs.turns).toEqual([1,2,3]);
    expect(JSON.stringify(r)).not.toContain('测试需要再跑两周');
  });
  it('在旧版名单中发现录音时间码时标记参会人待核',async()=>{
    const f=fixture();
    f.page.participants.push({id:'00:00:24',name:'00:00:24'});
    const result=await checkMeetingQuality(f.db,f.input);
    expect(result.checks.participants).toMatchObject({state:'needs_review',reasons:expect.arrayContaining(['unclear_participant'])});
  });
  it('对方被提到或共用一条引文，无法证明有两方观点',async()=>{
    const f=fixture();
    f.tension.positions[1]={...f.tension.positions[0],who:'小周'};
    f.tension.moments[1]='小周：'+f.tension.positions[0].quote;
    f.rows[0].moments=f.tension.positions;
    const r=await checkMeetingQuality(f.db,f.input);
    expect(r.checks.tensions).toMatchObject({state:'needs_review',reasons:expect.arrayContaining(['opposing_position_unverified'])});
  });
  it('validates a change on a unique local speaker label and honors a rejected binding',async()=>{
    const f=fixture();
    f.page.participants[0]={id:'lane',name:'项目负责人',rawLabel:'小林'};
    f.change.who='lane';
    expect((await checkMeetingQuality(f.db,f.input)).checks.beliefs.state).toBe('passed');
    const query=f.db.query.getMockImplementation()!;
    f.db.query.mockImplementation(async sql=>sql.includes("status='rejected'")
      ? {rows:[{raw_label:'小林'}]} : query(sql));
    expect((await checkMeetingQuality(f.db,f.input)).checks.beliefs.reasons).toContain('change_evidence_incomplete');
  });
  it('三处引文真实但显示的新判断相反，不能算作变化',async()=>{
    const f=fixture();f.change.after='仍支持本月上线';
    expect((await checkMeetingQuality(f.db,f.input)).checks.beliefs.reasons).toContain('change_evidence_incomplete');
  });
  it('通读未见分歧、资料不足、有轨道无变化、截断、失配分别记录',async()=>{
    const f=fixture();f.analysis.tension=[];f.analysis.newCognition=[];f.rows.length=0;
    f.analysis.crossView=[{claimBy:'小林'}];
    const first=await checkMeetingQuality(f.db,f.input);
    expect(first.level).toBe('source_limited');
    expect(first.checks.tensions.state).toBe('not_observed');
    expect(first.checks.beliefs).toMatchObject({state:'insufficient_source',reasons:['events_without_change']});
    f.input.stage3!.stats.transcriptTruncated=true;
    expect((await checkMeetingQuality(f.db,f.input)).checks.tensions.reasons).toContain('partial_transcript');
    f.analysis.crossView=[{claimBy:'unknown-id'}];
    expect((await checkMeetingQuality(f.db,f.input)).checks.beliefs.reasons).toContain('event_person_unmapped');
  });
  it('显示名册服从人工确认，泛称、重名、缺少的绑定各自报告',async()=>{
    const f=fixture();f.page.participants=[{id:'p1',name:'说话人1'},{id:'p2',name:'说话人2'}];
    f.confirmed.push({id:'known',raw_label:'说话人1',name:'小林'},{id:'third',raw_label:'小吴',name:'小吴'});
    const r=await checkMeetingQuality(f.db,f.input);
    expect(r.checks.participants.counts).toMatchObject({ambiguous:1,missedBindings:1});
    f.page.participants.push({id:'p1',name:'说话人1'});
    expect((await checkMeetingQuality(f.db,f.input)).checks.participants.reasons).toContain('duplicate_participant');
  });
  it('真实聚合错误不能冒充空议题，页面换版与手工保护有不同状态',async()=>{
    const f=fixture();f.failures.add('FROM v_risk_heat');
    expect((await checkMeetingQuality(f.db,f.input)).checks.topics).toMatchObject({state:'read_error',reasons:['topic_aggregation_failed']});
    f.page.analysis._generated.runId='prior';
    expect((await checkMeetingQuality(f.db,f.input)).checks.topics.reasons).toEqual(['source_or_analysis_changed']);
    f.input.writeStatus='skipped-manual';f.db.query.mockClear();
    expect((await checkMeetingQuality(f.db,f.input)).level).toBe('skipped');
    expect(f.db.query).not.toHaveBeenCalled();
  });
  it('以本次 run 和页面版本为条件保存，受并发替换后只落原 run 的异常回执',async()=>{
    const f=fixture(),r=await checkMeetingQuality(f.db,f.input);
    const db={query:vi.fn().mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{id:run}]})};
    expect(await persistQualityGate(db,r)).toBe(true);
    expect(r.level).toBe('error');
    expect(db.query.mock.calls[0][1]).toEqual([run,expect.any(String),mid,null,'v',f.input.sourceHash]);
    expect(db.query.mock.calls[0][0]).toContain('r.id = $1::uuid');
    expect(db.query.mock.calls[0][0]).not.toContain('ORDER BY');
    expect(await persistQualityGate({query:async()=>({rows:[]})},r)).toBe(false);
  });
});
describe('staged 展示标题',()=>{
  it.each([
    ['贝壳与江苏银行会议逐字稿', 'title_parties_only'],
    ['20260102_青研x云禾_AI专题会议纪要', 'title_parties_only'],
    ['云禾与示例银行的AI专题会', 'title_parties_only'],
    ['人工智能专题会议', 'title_meeting_template'],
    ['贝壳与江苏银行会议逐字稿_清理删节版', 'title_parties_only'],
    ['贝壳与江苏银行业务交流整理稿_删节版', 'title_parties_only'],
    ['江苏银行与贝壳（逐字稿·清理删节版）', 'title_parties_only'],
    ['20260825111916-转写_赵一濛(千丈松)的快速会议-逐字稿文本-1', 'title_meeting_template'],
    ['20260102123456-转写_示例资料中心-转写原文版-1', 'title_meeting_template'],
    ['20260102123456-转写_测试项目进展-逐字稿文本-1 (1).docx', 'title_meeting_template'],
    ['20260102123456-测试项目方案研讨-逐字稿文本-1', 'title_meeting_template'],
    ['abcdef1234567890-20260102123456-测试项目上线评审-逐字稿文本-1.md', 'title_meeting_template'],
    ['谁是谁的快速会议（逐字稿）', 'title_meeting_template'],
    ['住房产品团队的快速会议', 'title_meeting_template'],
  ])('对实际展示标题 %s 记录具体原因',async(title,reason)=>{
    const f=fixture(); f.page.title=title;
    expect((await checkMeetingQuality(f.db,f.input)).checks.title).toMatchObject({state:'needs_review',reasons:['title_missing_topic',reason]});
    f.page.title_meta={titleLocked:true};
    expect((await checkMeetingQuality(f.db,f.input)).checks.title.reasons).toEqual(['generic_manual_title',reason]);
  });
  it('结合主体别名识别双方，并保留已经写明议题的快会和逐字稿',()=>{
    expect(topicTitleIssue('小周和阿橙碰头会',{people:['小周','阿橙']})).toBe('title_parties_only');
    expect(titleVariant('贝壳与江苏银行会议逐字稿_清理删节版')).toBe('（逐字稿·清理删节版）');
    expect(titleVariant('贝壳与江苏银行会议逐字稿')).toBe('（逐字稿）');
    expect(titleVariant('20260102123456-转写_示例资料中心-转写原文版-1')).toBe('（转写原文版）');
    expect(titleVariant('20260102123456-转写_测试项目-逐字稿文本-1 (1).docx')).toBe('（逐字稿）');
    for(const title of ['贝壳与江苏银行资产盘活及业务合作会议逐字稿','赵一濛的快速会议：江苏银行授信审批',
      '房贷审批快速会议','关于住房租赁的快速会议','成本与收益会议逐字稿','供给与需求会议逐字稿',
      '算力采购 AI 专题会','青研x云禾_AI陪练接入专题会议']) expect(needsTopicTitle(title)).toBe(false);
    const s=buildStage0({content:'小周：小周与橙子公司讨论过房贷审批，阿橙也参与了。',entities:[{id:'org',type:'brand',name:'橙子公司',aliases:['阿橙']}]});
    expect(titleNames(s).entities).toContain('阿橙');
    expect(topicTitleIssue('小周和阿橙的会议',titleNames(s))).toBe('title_parties_only');
    expect(groundedTitle([{turn:1,text:'小周与橙子公司'}],s,new Set([1]))).toBeNull();
  });
  it('识别姓名加机构、保留有核心议题的标题、允许录音成为议题',()=>{
    expect(needsTopicTitle('20260905_赵一濛成都数据集团会议_纪要_v2')).toBe(true);
    expect(needsTopicTitle('赵一濛与许悦交流',{people:['赵一濛','许悦']})).toBe(true);
    expect(needsTopicTitle('成都数据集团隐私计算试点会议')).toBe(false);
    expect(needsTopicTitle('贝壳AI方向：录音沉淀知识库与AI分身上岗三道关')).toBe(false);
    expect(titleVariant('20260905_赵一濛成都数据集团会议_纪要_v2')).toBe('（纪要 v2）');
  });
  it('从已校验的轮次生成标题；杜撰、未入选轮次、只有人名均不采纳',()=>{
    const source=buildStage0({content:text});
    expect(groundedTitle([{turn:2,text:'测试需要再跑两周'}],source,new Set([2]))?.topic).toBe('测试需要再跑两周');
    expect(groundedTitle([{turn:1,text:'测试需要再跑两周'},{turn:2,text:'合同已正式签约'}],source,new Set([1]))).toBeNull();
    expect(groundedTitle([{turn:2,text:'测试需要再跑两周'}],source,new Set())).toBeNull();
    const pending=buildStage0({content:'小周：系统已经正式上线了吗？'});
    expect(groundedTitle([{turn:1,text:'系统已经正式上线'}],pending,new Set([1]))).toBeNull();
  });
  it('人工标题不覆盖，并发修改保留，旧标题与版本证据按同一条 SQL 保存',async()=>{
    const db={query:vi.fn().mockResolvedValue({rows:[]})};
    const args={meetingId:mid,runId:run,oldTitle:'20260905_赵一濛成都数据集团会议_纪要',sourceHash:'hash',topic:'银行数据服务收费',turns:[1],meta:{titleSource:'manual'}};
    expect(await saveStagedTitle(db,args)).toBe('protected');
    expect(db.query).not.toHaveBeenCalled();
    expect(await saveStagedTitle(db,{...args,meta:{}})).toBe('superseded');
    expect(db.query.mock.calls[0][1][3]).toBe('2026-09-05 银行数据服务收费（纪要）');
    expect(db.query.mock.calls[0][0]).toContain('title IS NOT DISTINCT FROM $3');
  });
});

it('区分混合来源的议题降级与聚合失败', async () => {
  const f = fixture();
  const original = f.db.query.getMockImplementation()!;
  f.db.query.mockImplementation(async sql => sql.includes('FROM v_question_ledger')
    ? {rows:['staged','manual_import'].map((source,i)=>({id:'q'+i,meeting_id:mid,text:'测试日期'+i,
        status:'open',anchor_turns:[2],source,display_state:i?'degraded':'ok'}))}
    : original(sql));
  const {checks} = await checkMeetingQuality(f.db,f.input);
  expect(checks.topics.reasons).toContain('topic_mixed_sources_degraded');
  expect(checks.topics.state).toBe('needs_review');
});

it('带日期的 Untitled 仍需标题质检，保留有具体主题的标题', () => {
  expect(topicTitleIssue('2026-05-08 Untitled')).toBe('title_meeting_template');
  expect(topicTitleIssue('2026-05-08 Untitled 项目预算评审')).toBeNull();
});
