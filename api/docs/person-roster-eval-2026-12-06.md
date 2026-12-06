# MeetNotes 花名册优化 · 效果评估与回滚（2026-12-06）

## 改了什么

| 层 | 内容 | 位置 |
|---|---|---|
| 归一 | 选择性 NFKC（康熙部首/全角字母）、去零宽、CJK 内空格、首尾标点；占位/复合名解析；称谓剥离；拼音/模糊音/编辑距离/罗马化 | `meeting-notes/parse/nameNormalize.ts` |
| 匹配 | 本场绑定 → 整串精确 → 名/别名精确（多人同名用本场参会人消歧）→ 中英混写/派生名 → 称谓 → 同音 → 近音近形（仅候选）。只有唯一命中才自动绑定；去掉了对人名的 embedding | `meeting-notes/runs/personMatcher.ts`、`personRoster.ts` |
| 源头 | 抽取 prompt 注入「已知人物名单」（11 个 axis computer）；`ensurePersonByName` 造人前先过分层匹配（`MN_ENSURE_PERSON_MATCH=0` 可关） | `axes/_shared.ts`、`parse/participantExtractor.ts` |
| 学习闭环 | 待认领人名：带候选 + 原文片段；绑定 → 写回别名（称谓/冲突名只写本场绑定）；新建；忽略名单；驳回候选 | `review/unresolvedReviewService.ts`、`/meeting/review/unresolved` |
| 去重 | 同工作区疑似重复对（规则 + 可选 LLM 裁决）→ 人工合并 / 判不同；合并带快照可撤销 | `review/peopleDedupe.ts`、`peopleMergeService.ts`、`/meeting/review/people-dedupe` |
| 修复 | `mn_merge_people` 漏了 4 张引用表：`mn_belief_drift_series`（CASCADE 会被**删除**）、`mn_focus_map` / `mn_tension_moments` / `mn_meeting_participants`（会被置 NULL）；`participantOverrides` 悬挂。`merge-duplicate-people.ts` 跨工作区按名字合并 | migration `036-roster-learning.sql` |

## 评估（`npx tsx src/scripts/eval-person-roster.ts`）

| 指标 | 旧解析 | 新解析 · 归一前 | 新解析 · 归一后 |
|---|---:|---:|---:|
| A 真实具名标签回放命中（413 条） | 150 | 152（+2，丢 0） | 152（旧 148；+4，丢 0） |
| B 留一别名 · 有本场参会人 正确 / 误绑（28 次） | 0 / 0 | **19 / 0**（67.9%） | 19 / 0 |
| B 留一别名 · 无参会人 正确 / 误绑 | 0 / 0 | 6 / 0（另 16 次正确答案在候选里） | 6 / 0 |
| C 自删后自动绑到他人（≈224 人） | — | 3（全是真重复） | **0** |
| 垃圾别名 | — | 3 | **0** |
| 未分类的说话人占位 / 复合名 | — | 48 / 10 | **0 / 0** |
| 高置信重复对 | — | 8 | **0** |
| 待人工复核候选对 | — | — | 147（称谓 70、名 44、同音 20、近音 8、同名非自动 5） |

A 的天花板受限于 254 条具名标签在花名册里根本没有对应的人（从未建人），这部分现在会带候选进「待认领人名」。

## 历史归一（`normalize-people-history.ts --apply`，已执行）

- 备份：`mn_people_backup_20261206`（整表）
- 改名 2、别名清洗 4 行（删 `测试合并源_TMP`/`老_TMP`、跨场生效的 `说话人5` 别名等）、未分类打标 58 行
- 自动合并 5 行（`mn_merge_log.method = 'history-normalize-20261206'`）：阿⽢→阿甘、易萌、说话人2→一濛、说话人3、Damon→一濛、陈一鸣会长→陈一鸣、田一总→田一
- 这 5 对双方各自桥接了不同 `content_entities`，保留了 target 的；实体层去重未做（需要时走 content-library 合并流程）

## 回滚

- 单次合并：`SELECT mn_undo_merge('<mn_merge_log.id>')`，或页面「疑似重复人物 → 合并记录 → 撤销」
- 名字/别名/分类：从 `mn_people_backup_20261206` 按 id 还原 `canonical_name, aliases, metadata`

## 未做 / 注意

- `MN_PERSON_ROSTER` 在任何环境都没开，run 内的「只读花名册」路径仍休眠；生产路径靠 `ensurePersonByName` 的匹配兜底 + 去重扫描。开启前建议先观察「待认领人名」队列量。
- LLM 裁决已跑完（本地库 147 对）：same 36 / unsure 107 / different 4。仅作复核页上的建议，**不自动合并**：抽查有明显自相矛盾（「老吴」同时被判为吴高峰、吴林总）和对占位名的同音臆测（张山↔张三）。
