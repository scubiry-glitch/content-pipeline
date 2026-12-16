import { describe, expect, it } from 'vitest';
import { draftMoment } from '../../../src/modules/content-library/moments/draft.js';

const passage = (text: string, turn: number | null = null) => ({ text, turn });

describe('时刻只摘录当前来源的完整句子', () => {
  it.each([
    ['glimmer', '下午三点，光刚好落在长桌中央。'],
    ['letter', '两周后，记得回来看看这根树枝。'],
    ['echo', '先看孩子愿不愿意来第二次，再去租第二间教室。'],
    ['highlight', '下轮再加一场周六上午的共读。我们把最后二十分钟留给孩子和家长交流。'],
  ])('%s 以原句为据，原话与编辑短笺分栏', (kind,text) => {
    const d = draftMoment([passage('下一个议题开始。',1), passage(text, 28)]);
    expect(d).toMatchObject({kind, turn: 28});
    expect(text).toContain(d!.quote);
    expect(d!.body).not.toContain(d!.quote);
    expect(d!.body.length).toBeLessThanOrEqual(68);
  });
  it('文档保留原文标点，优先选能感知变化的具体细节', () => {
    const text = '这是本周三的例会纪要。大家翻过一页。窗外的光刚好落在长桌中央。';
    expect(draftMoment([passage(text)])).toMatchObject({
      kind: 'glimmer', quote:'窗外的光刚好落在长桌中央。', turn:null,
    });
  });
  it('保留决议现场的时间分配，短笺不凭空编造上下文', () => {
    const d = draftMoment([passage('我们把最后二十分钟留给孩子和家长交流。', 12)]);
    expect(d?.body).toContain('二十分钟');
    expect(d?.body).not.toContain('十分钟后');
  });
  it('不把未兑现的愿望写成成果，没有可靠信号时允许略过', () => {
    for(const s of ['', '请查收例会附件和相关议程。','我们还没有完成这一季度的计划。','https://example.test/完成了项目', '已完成。', '已完成'+'字'.repeat(150)+'。']) {
      expect(draftMoment([passage(s)])).toBeNull();
    }
    expect(draftMoment([])).toBeNull();
  });

  it('过滤专名误伤、口语闲聊、标题页眉与归档套话', () => {
    const noisy = [
      '南京市属国企阳光融资奔2.1亿价格、南京银行栖霞国企贷款利率报到1.1亿',
      '模式不太一样，因为也前面我们跟零售部在做阳光食堂嘛，对吧？',
      '2. **3D 地图**：等距视角低多边形立体地图，夜晚灯光氛围',
      '🟣 说话人2 [01:00:34] 再讲个题外话，就我今年9月份会去意大利玩，我玩一圈，为什么选意大利呢？',
      '这个这个这和我们的零售转型，为什么重视这个事？',
      '我为什么一开始就讲要？',
      'P2 为什么要做高端卡？',
      '# 中美AI竞赛打到今天，决定胜负的不是算力，而是另一样东西',
      '材料已归档于 99wiki/feishu/（INDEX #226-#236），接手后应先通读下列核心材料，再按本任务书结构展开战略咨询：',
      '48家商户，已于8月6日正式上线；同时，已请大数据部挖',
      '赵一濛(千丈松)(01:37:00): 下周回来记得把客户清单带一下。',
      '⽆变化"→反驳：办法核⼼不是登记⽽是持续尽调义务扩容，T2',
      '下周吧，下周回来可以参加吗？',
      '位依据：苏银私⾏的合理卡位不是与⾹港⽐跨境配置，⽽是承',
      '协同状态以线上台账与审核队列为准，不以即时通讯记录为准；标准争议在每周例会上处理，仍未达成⼀致的，提交双⽅项⽬负责⼈裁决。',
      '你已经在8号线光光棍去把那几个落地的弄了，然后我们就在做承接嘛行，那么集团的那个就。',
      '⾯的⻛险不是单个项⽬简单相加，⽽是要加上共同冲击下的现⾦池需求。',
      '证伪条件：若正式稿删除带押改造条款后广东城市更新',
    ];
    for (const s of noisy) {
      expect(draftMoment([passage(s)]), s).toBeNull();
    }
  });

  it('兼容 PDF 康熙部首并保留原文子串，覆盖边界论断、待验预判、温情切片与破局落子', () => {
    const kangxi = '核⼼判断：AI 权益只有在带来真实使⽤、⽀付沉淀或经营回款时，才称得上⽣产资料；否则只是换了名字的营销补贴。';
    const d1 = draftMoment([passage(kangxi)]);
    expect(d1?.kind).toBe('echo');
    expect(kangxi.includes(d1!.quote)).toBe(true);

    const falsifiable = '证伪条件：2026年报行业个贷增速回升至2%以上且零售占比回升，则本文结构拐点判断错。';
    const d2 = draftMoment([passage(falsifiable)]);
    expect(d2?.kind).toBe('letter');
    expect(falsifiable.includes(d2!.quote)).toBe(true);

    const warm = '家园中心的成长树随繁荣度解锁。一一在树旁（不抢戏但永远在）。';
    const d3 = draftMoment([passage(warm)]);
    expect(d3?.kind).toBe('glimmer');
    expect(warm.includes(d3!.quote)).toBe(true);

    const milestone = '房屋体检与保险三项制度首次省级立法化，治理重心正式转向全周期维护。';
    const d4 = draftMoment([passage(milestone)]);
    expect(d4?.kind).toBe('highlight');
    expect(milestone.includes(d4!.quote)).toBe(true);
  });

  it('公开文档里的计划、季度名、Markdown 碎片和编号前缀不入选', () => {
    const plans = [
      '银联留学生卡产品拟于2026年上半年正式上线，同时产品及服务体系将于全年持续。',
      '2026年底正式上线，目前处于服务商入驻准备阶段（量子教育拟以服务商身份入驻，平台用户购课享9折）。',
      '央行货币政策委员会召开2021 年第二季度例会：中国人民银行货币政策委员会2021 年第二季度（总第',
      '所以**先用核心文档把"能力骨架"立起来（自上而下），再把老线归并进去（自下而上）**，两头对齐。',
    ];
    for (const s of plans) expect(draftMoment([passage(s)]), s).toBeNull();

    const numbered = '01产品做精做细：深耕优质客群产品是连接用户的第一触点，差异化的产品能力决定了精度。';
    const d = draftMoment([passage(numbered)]);
    // 分析文里的「决定了」是因果论述，不是已经走出的一步；编号前缀剥离后仍可被其他规则选中。
    expect(d === null || (d.kind !== 'highlight' && numbered.includes(d.quote))).toBe(true);
    for (const transcript of [
      '标准时间确定好标准确定了之后，因为这几个大标准确定了之后往下走，就是客户这边就可以按照这个标准储备。',
      '信用卡经营的重点环节是资产经营，而资产经营的好坏直接决定了业务规模和业务收益。',
    ]) expect(draftMoment([passage(transcript)]), transcript).toBeNull();

    expect(draftMoment([passage('让，决定了可⽐性。')])).toBeNull();
    expect(draftMoment([passage('五 下⼀阶段：从「购买曝光」迁移到「购买确定性」')])).toBeNull();
    expect(draftMoment([passage('洋滨海大厦、阳光花地苑、心语家园、鼎太风华等密集成交。')])).toBeNull();
    expect(
      draftMoment([
        passage('应该我们去沟通，我觉得是一个沟通问题，先放一边上就可以肯定聊，然后主要是咱们商业上是不是决定他的决策点不在于趣活支不支持，而在于'),
      ]),
    ).toBeNull();
  });

  it('2026-12-14 真实卡片复盘：断头句、重影、表格碎片、工程术语、标签前缀与误触微光不入选', () => {
    const reject = [
      '个部门的，应提前达成一致意见。',
      '决，理由不是数据点少，⽽是输⼊端与观测端同时缺失。',
      '不真正需要这样的专业判断，这导致估价公司为',
      '评估不是技术动作，而是对「未来⽤途」',
      '越来越大， 甚至可以说不是 “依赖互联网平台” ， 而是 “从互联网平台开始” 做',
      '但但这这不不是是结结束束，，而而是是中中美美经经贸贸斗斗争争的的开开始始。',
      '定位 三项制度⾸次省级⽴法化 房屋使⽤安全管理法（责任＋鉴定＋治理）',
      '折价不是静态阈值⽽是随博弈漂移的动态线； “ 净折价 ≥15% 重证线 ” 应写⼊监测指标，',
      '若仍见 `WAF_BLOCKED`，先确认使用本仓库最新 CLI，再联系 API 管理员。',
      '若发生冲突，以 base_prompt 的合规与事实约束为最高优先级，其次是数据口径，再次是模块任务、专家风格和用户问题。',
      '有一条游船翻船后，300多人掉到河里死了，其中绝大部分不是淹死而是被毒死的。',
      '银联⾄尊钻⽯为境内基本盘（8.0 沿⽤），万事达世界之极为新增第⼆主卡，两者共享年费 × AUM 机制、双卡同持第⼆张年费减半；◆',
      '让我们以热烈掌声欢迎彭总为我们做报告。',
      '提供照片级逼真度（高达8K）、实时光线追踪、精确照明及一键生成VR漫游。',
      '原办公墙体拆除吊顶灯光地面铺装灯光及空调延续二期风格',
      '有的地方投入百万打造灯光秀、明星打卡活动,活动期间非常热闹,客流量达到日均十万人,但热闹之后又是变成新的存量。',
      '动静分区、公私分离、洁污分开，室内温度、湿度、光照、噪声适度。',
      '核心区项目供应增加，契合改善人群资产配置需求，多个豪宅项目"日光"反映出改善需求充足；四是政策环境改善。',
    ];
    for (const q of reject) expect(draftMoment([passage(q)]), q.slice(0, 20)).toBeNull();
    const keep = [
      '机器可以执⾏，但不能成为责任终点。',
      '长期主义不是坚持什么长期不变，而是判断什么是"确定的"。',
      '先证明房子真的改善了通勤和就业，再谈留城，不要跳步。',
      '证伪条件：2026 年报⾏业个贷增速回升⾄ +2pct 以上、且江苏银⾏零售占⽐回升，则本⽂ " 结构拐点 " 判断错',
      '先小范围验证产品与规则，再复制到更多分行、门店与高端美租场景。',
    ];
    for (const q of keep) expect(draftMoment([passage(q)]), q.slice(0, 20)).not.toBeNull();
  });

  it('标签与评分前缀被剥掉后摘录正文，「证伪条件」这类规则关键词除外', () => {
    const strip = (q: string) => draftMoment([passage(q)])?.quote;
    expect(strip('阅读结论：这不是“再做几个 AI 试点”的方法论，而是面向金融机构从试验转向规模化的经营与治理手册。')).toMatch(/^这不是/u);
    expect(strip('加权总分：9.3 / 10 · 结论：先做对照实验，再决定是否扩⼤权益预算。')).toBe('先做对照实验，再决定是否扩⼤权益预算。');
    expect(strip('①【反常识】"房住不炒"退出不是转向刺激，而是住房从"政策目标对象"降级为"普通大宗消费品"。')).toMatch(/^"房住不炒"退出/u);
    expect(strip('证伪条件：2026 年报⾏业个贷增速回升⾄ +2pct 以上、且江苏银⾏零售占⽐回升，则本⽂ " 结构拐点 " 判断错')).toMatch(/^证伪条件/u);
  });
});

describe('rules-7：病灶论断、俗语、情感、分歧与更多高光', () => {
  it.each([
    ['echo', '病根在后半句', '温彬：低用信率不是病，为抬到30%去砍利率埋不良才是病。'],
    ['echo', '后半句才是正题', '真正的时机窗口是财政贴息，不是对手虚弱。'],
    ['echo', '后半句才是正题', '它们解决的是获客和活跃，不是真正的经营授信闭环。'],
    ['echo', '门槛在哪里', '只有适配的人才觉得它有用。'],
    ['echo', '一句老话', '即便是优质培训机构也难以触达目标用户，酒香也怕巷子深。'],
    ['glimmer', '心里那一下', '说实话，看到一线客户经理连着加班两周，我挺心疼的。'],
    ['letter', '留给时间裁判的分歧', '风控部当场反对这个额度方案，认为押品覆盖不够。'],
    ['letter', '留给时间裁判的分歧', '两边争执不下，最后各退一步，先做试点。'],
    ['highlight', '拍板的那一刻', '会上张总拍板，下个月起停掉低效渠道的补贴。'],
    ['highlight', '拿下的这一城', '经过三轮谈判，我们终于签下了第一家省级分行。'],
    ['highlight', '停下也是一步', '复盘之后，团队当场叫停了这条亏损的产品线。'],
    ['highlight', '先落这一子', '不要一页塞十个观点；宁可拆两页。'],
    ['highlight', '先落这一子', '清批次表，不等集中爆发。'],
  ])('%s「%s」：%s', (kind, title, text) => {
    const d = draftMoment([passage(text)]);
    expect(d).toMatchObject({ kind, title });
    expect(text).toContain(d!.quote);
    expect(d!.body.length).toBeLessThanOrEqual(68);
  });

  it('年报套话、程序性异议、目标式高光与「不等」量词不入笺', () => {
    for (const s of [
      '牢牢守住风险合规底线，确保各类风险稳定可控。',
      '二是持续防范化解重点领域金融风险，牢牢守住高质量发展的安全底线。',
      '对涉贪涉腐案件供应商“零容忍”。',
      '上述国债的原始期限为三至五年不等。',
      '如有不同意见，请于周五前反馈至办公室。',
      '力争年内翻了一番，首单落地。',
      '我们计划下季度拍板新的定价方案。',
    ]) {
      expect(draftMoment([passage(s)]), s).toBeNull();
    }
  });
});

describe('rules-7 真实文档误触回归', () => {
  it.each([
    '本次不讨论“做不做”，只回答：每个场景用哪种卡、守存量还是挖新客——供领导拍板。',
    '（原第五章重写：把7条技术建议压成4个能拍板的动作）',
    '产品数量少，不等于经营复杂度少。',
    '账户化统一权益和事件，不等于资金用途无限化。',
    '统计私有化中标项目中千问权重占比。',
    '据、私有化中标统计是三个最低成本的公开验证源。',
    '1-5月，全省人民币贷款新增1.88万亿元，创历史新高，占全国同期增量的20.6%。',
    '对公破冰，获取企业官方背书（关键前提）',
    '「今天砍掉了 0.3kg 的肥膘兽！',
    '只有第一类才能进入资格判断，其余进入待核队列。',
  ])('不入笺：%s', (s) => {
    expect(draftMoment([passage(s)])?.title ?? '').not.toMatch(/拍板|先落这一子|拿下|翻过去|停下|门槛/u);
  });
});

describe('rules-8：短笺按落点分写法、PDF 折行半句不入笺', () => {
  it.each([
    ['先别急着下诊断', '这种波动并非资产质量的实质性恶化，而是风险管控政策滞后释放的体现。'],
    ['他们为什么而来', '客户不是为了领几块钱来办卡，而是因为这里有买不到的稀缺算力额度。'],
    ['拉长了看', '旅居竞争最终不是房源数量，而是长期生活的确定性。'],
    ['换一把尺子', '判断标准不是“哪张最炫”，而是“哪张最像一张真能卖的银行卡”。'],
    ['要动的是底座', '技术重点不是再建一个权益页面，而是建立识别到归因的数据闭环。'],
    ['先小后大', '先小范围验证产品与规则，再复制到更多分行、门店与高端美租场景。'],
    ['先有数，再动手', '先补客群、报价、兑付和对照组数据，再谈规模。'],
    ['先把问题问对', '先厘清授信类型，再决定该不该加压、往哪加。'],
  ])('%s：%s', (title, text) => {
    const d = draftMoment([passage(text)]);
    expect(d?.title).toBe(title);
    expect(d!.body.length).toBeLessThanOrEqual(68);
  });

  it('兜底写法按句子稳定分配，不是全部同一张', () => {
    const titles = new Set(
      ['平台能力不是房源撮合，而是四层能力的组合。', '这不是单一因素驱动，而是三者共振的结果。', '家庭树不是一个孤立的装饰页面，而是共同生活的记录。', '民生打法不是补贴换发卡，而是把权益嵌进会员体系。']
        .map((s) => draftMoment([passage(s)])?.title),
    );
    expect(titles.size).toBeGreaterThan(1);
    const s = '缺的不是场景，而是组织方式。';
    expect(draftMoment([passage(s)])?.title).toBe(draftMoment([passage(s)])?.title);
  });

  it('上一行停在字上的长正文行，下一行的首个分句是折行半句', () => {
    const lines = [
      '在项目遴选阶段，分行认真准备投标材料与整体服务方案，全面展示综合',
      '竞争优势，最终成功中标，成为本次活动的唯一承办平台。',
    ];
    expect(draftMoment(lines.map((t) => passage(t)))).toBeNull();
    expect(draftMoment([passage(lines.join('\n'))])).toBeNull();
  });

  it('上一行是逗号、分隔线、列表元数据或会议轮次时照常入选', () => {
    const quote = '只有适配的人才觉得它有用。';
    for (const prev of ['但权益永远只适配一部分人，像机场贵宾厅一样，', '------------------------------', '- **抓取方式**: web_reader 全文提取全文提取全文提取']) {
      expect(draftMoment([passage(prev), passage(quote)])?.quote, prev).toBe(quote);
    }
    expect(draftMoment([passage('我们这个事情其实讨论了很久一直没有定下来的那个', 3), passage(quote, 4)])?.quote).toBe(quote);
  });
});

describe('rules-9：会议摘句误触', () => {
  it.each([
    ['阳光私募不是窗下拾光', '这个喜阅私募阳光这个袁，好。'],
    ['条件句不是已发生的高光', '只要跑通了高品质的 SOP（标准作业程序），规模只是复制的过程。'],
    ['口语交代不是门槛', '它只有新的一些机构才能给我们开。'],
  ])('%s', (_name, text) => {
    expect(draftMoment([passage(text, 5)])?.title ?? '').not.toMatch(/阳光|翻过去|门槛/u);
  });
  it('真实分歧与书面门槛照常入选', () => {
    expect(draftMoment([passage('他们不同意，那肯定这事没法干！', 3)])?.title).toBe('留给时间裁判的分歧');
    expect(draftMoment([passage('只有适配的人才觉得它有用。')])?.title).toBe('门槛在哪里');
  });
});

describe('rules-10：报告体句式与待办清单', () => {
  const one = (text: string) => draftMoment([{ text, turn: 0 }]);
  it('省掉「而是」的反转也算', () => {
    expect(one('挡住 3.2 万亿的从来不是预算，是民法典第二百零六条抹不掉的抵押权追及效力。')).toMatchObject({ kind: 'echo' });
    expect(one('洞察：存量时代的政策红利主要是确权红利，不是杠杆红利。'))
      .toMatchObject({ kind: 'echo', title: '划掉的那一半', quote: '存量时代的政策红利主要是确权红利，不是杠杆红利。' });
  });
  it('待补、挂账和「首单落地时间」这类清单项不是喜报', () => {
    expect(one('广东正式稿文本（10-24 后）、首单落地时间（待补挂账）。')).toBeNull();
    expect(one('他是新来的，不是老员工。')).toBeNull();
  });
});

describe('rules-10 首轮线上误收', () => {
  it.each([
    '本文件是给独立内容评审的审核线索，不是正文小标题的复述。',
    '他反过来就是说我们一定要对新过来房子有去化的一个信心，不是说对赌就是我们大概率还是有。',
    '咱不是按固定比例付费（比例口径已脱敏），是按商机实际消耗付费？',
    '若 10 年期国债月均回到 2026 年 2 月的 1.8116% 以上，被推翻的是本章前提「资金成本已到低位」，不是本文结论。',
  ])('不入笺 %s', text => {
    expect(draftMoment([{ text, turn: 0 }])).toBeNull();
  });
  it('正常论断照收', () => {
    expect(draftMoment([{ text: '以客户为中心不是口号，是产品的指北针。', turn: 0 }])).toMatchObject({ kind: 'echo' });
    expect(draftMoment([{ text: '没有责任人的风险清单只是提醒，不是治理工具。', turn: 0 }])).toMatchObject({ kind: 'echo' });
  });
});

describe('rules-12 含糊话不当高光', () => {
  it('「可能也不知道」「万一」「大概拍个数」不是拿下的一城', () => {
    const text = '然后大概这样子可能也不知道，万一明年签的，它就高了，这个事儿我们只能自己内部大概拍个数，就按照我们现在谈的这个房源签下来占个百分比来去算。';
    expect(draftMoment([{ text, turn: 0 }])?.kind).not.toBe('highlight');
  });
  it('确定的落地照收', () => {
    expect(draftMoment([{ text: '经过三轮谈判，我们终于签下了第一家省级分行。', turn: 0 }])).toMatchObject({ kind: 'highlight' });
  });
});

describe('会议口语提问、担忧转折与界面指代过滤', () => {
  it.each([
    '我想问一下，这里面有一个业务逻辑在于我比较担心的是，虽然已经打通了，应该问题不大，但我比较担心的是，比如说咱们的客户预约的时间2点~3点那人。',
    'L2就是左侧的这一层，不是这个跟咱们没有任何关系。',
    '有这个界面，里边还有哪些要素，我想发给我们自己的数控团队看一下，就不是科技部，是我们部门的。',
    '如果你 bd 不是让他这么做，他为什么要觉得是他根本不会选择行使这个权利，我选择步行式才是正常人正常的商家的一个想法。',
    '如果你是银行卡支付，它会实名认证，并不是因为它要下订单才会实名认证，是因为银行卡支付，但是我们用微信支付宝的话，实名是在微信支付宝内测的。',
  ])('口语碎句与界面指代不入笺：%s', (text) => {
    expect(draftMoment([passage(text, 10)])).toBeNull();
  });

  it('凝练的会议落点与取舍判断照常入选', () => {
    expect(
      draftMoment([passage('第一就是强化沟通协作，今天签约了是一个新的起点，我们双方的团队就保持了很好的沟通。', 10)]),
    ).toMatchObject({ kind: 'highlight' });
    expect(
      draftMoment([passage('方式上一定涉及双方数据的合规管理要求，先在形式上跑通，再在现有形式上增加新内容。', 10)]),
    ).toMatchObject({ kind: 'echo' });
  });
});
