// 04 · 三幕剧场（The Daily Cadence）
// 视觉语言：清水灰泥 × 枯山水墨 × 随晨/昼/暮三幕微调的天光渐变（安藤忠雄建筑静谧感）
// 空间布局：顶部晨/昼/暮节律切换 + 65% 单焦点高留白剧场舞台 + 底部四柱建筑门廊（实底主链路 vs 线框次级模块）

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import './layout-cadence.css';
import { DIRECTORY_GROUPS, fmtCount, PORTAL_SHORTCUTS, portalCommitments } from './portalShared';
import type { PortalLayoutProps } from './LayoutDossier';

type CadenceAct = 'morning' | 'noon' | 'dusk';

export function LayoutCadence({
  briefing,
  activeTasksCount,
  totalTasksCount,
  displayName,
  workspaceName,
  dateStampCn,
  defaultAct,
}: PortalLayoutProps) {
  const navigate = useNavigate();
  const [act, setAct] = useState<CadenceAct>(defaultAct);

  const dueThisWeek = briefing.commitmentsDueThisWeek ?? 0;
  const openCommitments = briefing.commitmentsTotal ?? 0;
  const dirtyCount = briefing.ceoDirtyItems.length;
  const latestMeeting = briefing.recentMeetings[0] ?? null;
  const leadRelation = briefing.proposedRelations[0] ?? briefing.activeRelations[0] ?? null;

  return (
    <div className="pk-wrap portal-reveal" data-act={act}>
      {/* 顶部节律带 */}
      <div className="pk-head">
        <div className="pk-head-meta">
          <span className="pk-date">{dateStampCn}</span>
          {workspaceName && <span className="pk-ws">· {workspaceName}</span>}
        </div>

        <div className="pk-cadence" role="tablist" aria-label="切换认知节律">
          {(
            [
              { id: 'morning', label: '晨 · 排得清' },
              { id: 'noon', label: '昼 · 记得住' },
              { id: 'dusk', label: '暮 · 想得深' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={act === item.id}
              className={`pk-act-btn ${act === item.id ? 'is-on' : ''}`}
              onClick={() => setAct(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* 中央大画幅单焦点剧场 */}
      <section className="pk-stage">
        {act === 'morning' && (
          <>
            <div className="pk-stage-left">
              <div className="pk-act-num">ACT I · MORNING CALIBRATION · 排得清</div>
              <h1 className="pk-stage-title">
                {displayName ? `${displayName}，` : ''}先定今日三件事，
                <br />
                再进第一场会。
              </h1>
              <p className="pk-stage-desc">
                清晨只留最轻的判断面：把本周到期的承诺与 CEO 六棱镜的方向偏移摆在天光下，30 分钟内完成校准，其余一切退居幕后。
              </p>
              <div className="pk-stage-actions">
                <button type="button" className="pk-btn-solid" onClick={() => navigate('/ceo/internal/ceo/compass')}>
                  进入 CEO 罗盘规划 →
                </button>
                <button type="button" className="pk-btn-line" onClick={() => navigate(portalCommitments())}>
                  人物轴 · 全部承诺
                </button>
              </div>
            </div>

            <div className="pk-stage-right">
              <button type="button" className="pk-card" onClick={() => navigate(portalCommitments(dueThisWeek))}>
                <div className="pk-card-k">01 · 承诺跟进</div>
                <div className="pk-card-t">
                  {dueThisWeek > 0
                    ? `${dueThisWeek} 项承诺本周到期，共 ${openCommitments} 项待跟进`
                    : `人物轴 · 全部承诺（${fmtCount(briefing.commitmentsTotal)} 项待跟进）`}
                </div>
                <div className="pk-card-s">查看负责人、截止时间和来源会议</div>
              </button>

              <button type="button" className="pk-card" onClick={() => navigate('/ceo/internal/ceo')}>
                <div className="pk-card-k">02 · 战略注意力校准（排得清）</div>
                <div className="pk-card-t">
                  {dirtyCount > 0
                    ? `六棱镜收到 ${dirtyCount} 处新业务信号，建议先刷全景画板`
                    : '六间决策室均已同步 · 随时审视方向与盲区'}
                </div>
                <div className="pk-card-s">罗盘 · 董事会 · 塔台 · 作战室 · 局势 · 阳台</div>
              </button>
            </div>
          </>
        )}

        {act === 'noon' && (
          <>
            <div className="pk-stage-left">
              <div className="pk-act-num">ACT II · DAYTIME CAPTURE · 记得住 × 连得上</div>
              <h1 className="pk-stage-title">
                会后一分钟入库，
                <br />
                让跨时间线索自己连上。
              </h1>
              <p className="pk-stage-desc">
                日间会议密集，大厅切换为安静的信号接收口：一键投喂会议录音或研报，系统整理承诺、决策和相关判断。
              </p>
              <div className="pk-stage-actions">
                <button type="button" className="pk-btn-solid" onClick={() => navigate('/meeting/new')}>
                  + 投入新会议 / 逐字稿
                </button>
                <button type="button" className="pk-btn-line" onClick={() => navigate('/meeting/review/relations')}>
                  关系复核 ({briefing.proposedRelations.length})
                </button>
              </div>
            </div>

            <div className="pk-stage-right">
              <button
                type="button"
                className="pk-card"
                onClick={() => navigate(latestMeeting ? `/meeting/${latestMeeting.id}/a` : '/meeting/library')}
              >
                <div className="pk-card-k">01 · 最新解析回执（STAGED）</div>
                <div className="pk-card-t">
                  {latestMeeting ? `《${latestMeeting.title}》` : '暂无已入库会议'}
                </div>
                <div className="pk-card-s">
                  当前共 {fmtCount(briefing.meetingsTotal)} 场会议档案 · 结论强制回溯至原话时间戳
                </div>
              </button>

              <button
                type="button"
                className="pk-card"
                onClick={() => navigate(leadRelation ? '/meeting/review/relations' : PORTAL_SHORTCUTS['3'])}
              >
                <div className="pk-card-k">02 · 跨会议自动关联（连得上）</div>
                <div className="pk-card-t">
                  {leadRelation
                    ? `${leadRelation.srcText}「${leadRelation.relLabel}」${leadRelation.dstText}`
                    : `知识库已沉淀 ${fmtCount(briefing.factsTotal)} 条事实 · ${fmtCount(briefing.entitiesTotal)} 个实体`}
                </div>
                <div className="pk-card-s">
                  {leadRelation?.quote
                    ? `原话：“${leadRelation.quote}”`
                    : '打开知识库总览，查看故事线和图谱'}
                </div>
              </button>
            </div>
          </>
        )}

        {act === 'dusk' && (
          <>
            <div className="pk-stage-left">
              <div className="pk-act-num">ACT III · EVENING SYNTHESIS · 想得深 × 写得出</div>
              <h1 className="pk-stage-title">
                回溯检验今日判断，
                <br />
                把复利写成对外观点。
              </h1>
              <p className="pk-stage-desc">
                暮色降临，告别琐碎执行：在安静的深思区召唤专家顾问团做反方推演，当思考成熟时，一键送入 3×3×2 蓝军写作工坊。
              </p>
              <div className="pk-stage-actions">
                <button type="button" className="pk-btn-solid" onClick={() => navigate('/expert-debate')}>
                  发起专家辩论 →
                </button>
                <button type="button" className="pk-btn-line" onClick={() => navigate('/tasks')}>
                  蓝军写作工坊 ({activeTasksCount})
                </button>
              </div>
            </div>

            <div className="pk-stage-right">
              <button type="button" className="pk-card" onClick={() => navigate('/expert-library')}>
                <div className="pk-card-k">01 · 专家顾问团（想得深）</div>
                <div className="pk-card-t">多视角挑战、拓展与提炼你的核心判断</div>
                <div className="pk-card-s">
                  自动挂载知识库 {fmtCount(briefing.factsTotal)} 条事实与心智模型，不做空泛建议
                </div>
              </button>

              <button type="button" className="pk-card" onClick={() => navigate('/tasks')}>
                <div className="pk-card-k">02 · 内容生产流水线（写得出）</div>
                <div className="pk-card-t">
                  {activeTasksCount > 0
                    ? `${activeTasksCount} 篇深度内容正在生产（共 ${totalTasksCount} 项）`
                    : '基于沉淀的知识复利启动一篇深度文章'}
                </div>
                <div className="pk-card-s">三专家两轮蓝军评审 · 敏感内容外发前强制经过人工确认门禁</div>
              </button>
            </div>
          </>
        )}
      </section>

      {/* 底部 · 四柱建筑门廊（实底主链路 vs 线框次级） */}
      <section className="pk-colonnade">
        <button type="button" className="pk-pillar is-main" onClick={() => navigate('/meeting/today')}>
          <div className="pk-pillar-top">
            <span>01 · MAIN</span>
            <span>KEY 1</span>
          </div>
          <div className="pk-pillar-title">会议纪要与今日跟进</div>
          <div className="pk-pillar-sub">
            {fmtCount(briefing.meetingsTotal)} 档案 · {fmtCount(briefing.commitmentsTotal)} 承诺
          </div>
        </button>

        <button type="button" className="pk-pillar is-main" onClick={() => navigate('/ceo/internal/ceo')}>
          <div className="pk-pillar-top">
            <span>02 · MAIN</span>
            <span>KEY 2</span>
          </div>
          <div className="pk-pillar-title">CEO 六棱镜规划</div>
          <div className="pk-pillar-sub">
            {dirtyCount > 0 ? `${dirtyCount} 项新信号待刷新` : '六间决策室 · 全景画板'}
          </div>
        </button>

        <button type="button" className="pk-pillar" onClick={() => navigate(PORTAL_SHORTCUTS['3'])}>
          <div className="pk-pillar-top">
            <span>03 · BASE</span>
            <span>KEY 3</span>
          </div>
          <div className="pk-pillar-title">知识库与图谱</div>
          <div className="pk-pillar-sub">
            {fmtCount(briefing.factsTotal)} 事实 · {fmtCount(briefing.entitiesTotal)} 实体
          </div>
        </button>

        <button type="button" className="pk-pillar" onClick={() => navigate('/expert-library')}>
          <div className="pk-pillar-top">
            <span>04 · COUNCIL & EXT</span>
            <span>KEY 4</span>
          </div>
          <div className="pk-pillar-title">专家顾问与写作台</div>
          <div className="pk-pillar-sub">
            顾问辩论 · {activeTasksCount} 项生产中
          </div>
        </button>
      </section>

      {/* 极简楼层索引 */}
      <footer className="pk-directory">
        {DIRECTORY_GROUPS.map((g) => (
          <div key={g.title}>
            <div className="pk-dir-title">{g.title}</div>
            <div className="pk-dir-links">
              {g.links.map((lk) => (
                <button key={lk.to} type="button" className="pk-dir-link" onClick={() => navigate(lk.to)}>
                  {lk.label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </footer>
    </div>
  );
}
