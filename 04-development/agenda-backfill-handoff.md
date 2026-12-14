# 长会议议题脉络回填 · 交接单

> 执行者：笔记本 worker（`workerHint=local-mac`）。写于 2026-12-12。
> 写单子的人没连到库：标「未核」的地方，执行前先验。

## 1. 任务

把「议题脉络」的议程项分组（ADR-007 G6.1 / G6.2）带到存量的长会议上：只挑长会议，用 `backfill-staged.ts` 的 `l1` 档重跑 staged 全流程。

- 现状：没跑过的会议仍走旧的启发式聚类，卡片多、空卡多（样例会议 `86be6e1d`：30 张卡，其中 14 张决议 / 立场 / 未决全为 0）。
- 不重跑不会坏：没有议程项的会议照旧显示。
- 只挑长会议：旧聚类在长会议上最差；全量重跑费钱，还会把已知不足固化到所有存量上。

## 2. 执行前必须确认

| # | 检查 | 怎么查 | 不满足怎么办 |
|---|---|---|---|
| 1 | 代码是最新的 | `git log -1 --oneline` 应 ≥ `4c2d742`；先 `git fetch && git pull`、`pnpm install` | 12-11 的记录里笔记本 worker 还是旧代码，旧代码没有议程项和纪要对账 |
| 2 | 能连到本体库 `author` | `api/.env` 里的 DB 配置（笔记本经 124 隧道连本体） | 隧道不通先恢复 |
| 3 | 三个模块迁移已应用 | 账本表 `kernel_migrations`（列名未核，先 `SELECT * FROM kernel_migrations` 看一眼）。按文件名认：`053-meeting-agenda-items.sql`、`054-claims-origin.sql`、`055-claims-summary-conflict.sql`，都在 `api/src/modules/meeting-notes/migrations/` | 缺了让本体执行 `pnpm db:migrate`。**不要在笔记本上对活库跑迁移** |
| 4 | 模型通道可用 | 笔记本此前智谱直连遇过真实 429（见 `meeting-archive-pipeline-ops.md`）；12-12 三场并发重跑也触发了 429 | 通道不通或限流就先别跑 |
| 5 | 本体没有在跑的 run | 问本体，或查 `mn_runs` 里 `state = 'running'` 的行 | 回填期间不要重启本体 API（12-12 01:55 重启 API 误伤了一个在跑的 run） |

核心迁移目录里也有 054、055 号文件（`054-kernel-migrations.sql` 等），别按编号认。

## 3. 选会议

```sql
-- 只读。列名取自 backfill.ts 的选会逻辑，未在库上跑过。
SELECT m.id,
       m.title,
       m.meeting_date,
       length(a.content)::int AS chars,
       (SELECT count(*) FROM mn_agenda_items i WHERE i.meeting_id::text = m.id)::int AS agenda_items
FROM v_mn_meeting m
JOIN assets a ON a.id = m.id
WHERE m.workspace_id = '<工作区 uuid>'::uuid
  AND a.content IS NOT NULL AND length(a.content) > 0
ORDER BY chars DESC
LIMIT 30;
```

- `chars` 是逐字稿字数；`agenda_items > 0` 表示已用新链路跑过，不用再跑。
- 工作区 uuid：`SELECT id FROM workspaces`（只核到 `id` 列；是否就是 `v_mn_meeting.workspace_id` 所指，未核）。
- 「长」没有现成阈值。Stage 1 每 2 万字切一段；建议取 `chars` 最大的前 10–20 场，清单发回确认后再跑。
- `--meetings` 要用查询返回的完整 `id`。日志里那种 8 位短号（如 `86be6e1d`）大概率匹配不上。

## 4. 跑

```bash
cd api
# ① 预估：不调 LLM、不写库
npx tsx src/scripts/backfill-staged.ts --mode l1 --workspace <uuid> --meetings id1,id2 --limit 5 --out plan.json
# ② 确认后执行
npx tsx src/scripts/backfill-staged.ts --mode l1 --workspace <uuid> --meetings id1,id2 --limit 5 \
  --batch-size 3 --sleep-ms 2000 --batch-pause-ms 15000 --execute --out report.json
```

- 必须给 `--workspace`、`--mode`、`--limit`；`--limit` 硬上限 50，脚本不会对全量执行。
- 默认跳过已用当前 Stage 1 提示词版本成功跑过的会议。**不要加 `--force`**。
- 脚本按 `meeting_date` 升序处理，不是按长度。
- 预估单价默认 2 / 8 元每百万 token，只是粗略参考；按实际模型设 `MN_BACKFILL_PRICE_IN_PER_M`、`MN_BACKFILL_PRICE_OUT_PER_M`、`MN_BACKFILL_CURRENCY`。
- 预估函数只算了 Stage 1 / 4 / 2 / 3 / 5，没算纪要对账和议程整理两次额外调用，实际会高一些。
- `--max-tokens` 默认是预估的 1.5 倍。
- `l1` 每场新建一条 `mn_runs`，带 `metadata.backfill` 标记。

## 5. 第一场单独跑

1. 挑 1 场。重跑前先记下它的议题脉络：卡片数、空卡数（页面上看，或 `GET /api/v1/meetings/:id/topics` 存一份）。
2. 执行。
3. 对比：
   - 空卡应为 0。
   - `mn_agenda_items` 里有该会议的行。
   - 新 run 的 `state = 'succeeded'`。
   - `metadata->'staged'->'summaryReconcile'` 有没有内容：回填是否走纪要对账**未核**（调用在 `stagedRunner.ts:183`，开关 `MN_STAGED_SUMMARY`，默认开）。有纪要配对的会议尤其要看这一项。
4. 确认人工复核过的内容没被覆盖。**重跑会覆盖上一轮产物**（`runEngine.ts:1750` 附近的注释），回滚手段没核到。这一步不过就不要批量。

## 6. 批量

- `--batch-size` 不超过 3。遇 429 降并发、拉长 `--batch-pause-ms`，不要硬顶。
- 每批跑完核验，再跑下一批。
- 核验口径沿用 12-12 的做法：线上 `/api/v1/meetings/:id/topics` 看卡片数、空卡数、节点守恒（议题视图展示的节点数 = 本场节点总数）。
- 12-12 的参考值：G6.1 四场 10–25 个议程项、空卡 0；G6.2 三组 8–24 张卡、空卡 0、守恒通过。

## 7. 停下并回报的情况

- 同一场连续两次失败，或出现「残缺骨架覆盖好结果」的迹象。12-12 居住服务出过：Stage 1 第 2 段两次 429，2 个节点的残缺骨架盖掉了之前的好结果。现在的规则是分段因模型调用失败缺失时 run 判失败、不落库、保留上次结果，前提是代码已更新。
- 429 反复出现。
- 空卡不为 0，或节点不守恒。
- 人工复核过的内容被覆盖。

## 8. 预期与已知不足

- 长会议议程项仍偏多（上线前准备 25 个议程项 + 其他），整理调用偏保守。
- 逐字稿只有「说话人N」时，立场对不上人。
- 整理稿抽不出立场。
- 纪要对账只对同场配对的纪要生效：`mn_meeting_same_as` 里以本场为规范文档，标题含纪要 / 总结 / 摘要 / 整理稿 / 会议记录，正文 ≤ 逐字稿 60%、≥ 200 字。12-12 库里符合的只有 3 组；14 组上 / 下分段、5 组同一录音两次转写不在范围内。
- 对账结果有模型波动（居住服务三次跑出矛盾 2 / 2 / 0）。

## 9. 回报

- 预估输出（`plan.json`）和选中的会议清单。
- 每场：`id`、标题、`chars`、重跑前后卡片数 / 空卡数、议程项数、run id、`mn_runs.cost_tokens`。
- 失败、429、被覆盖的内容。
- 结果建议补进 `03-architecture/ADR/007-execution-progress.md` 的日志。

## 附：依据

- 入口与参数：`api/src/scripts/backfill-staged.ts` 头部注释。
- 选会与预估逻辑：`api/src/modules/meeting-notes/runs/staged/backfill.ts`。
- 12-12 的重跑记录与事故：`03-architecture/ADR/007-execution-progress.md` 日志。
- 笔记本通道：`04-development/meeting-archive-pipeline-ops.md`。
