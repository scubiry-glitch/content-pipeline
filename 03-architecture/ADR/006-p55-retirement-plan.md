# ADR-006 P5.5 / P5.6 退役清单与执行方案（2026-12-07，只读盘点，未删除任何东西）

## 结论：现在不能退役

| 要删的东西 | 现状 | 为什么现在不能删 |
|---|---|---|
| `runs/legacy/`（4 个文件，2,724 行） | 仍在线上路径 | `modePolicy.ts` 仍把「重要会议」路由到 `claude-cli`（即 `legacy/claudeCliRunner`）；`api-oneshot` 仍是可显式选择的模式。近 30 天：staged 172 次，claude-cli 5 次，api-oneshot 5 次 |
| 旧路径 re-export（`runs/oneshotRunner` 等 4 个） | 有 10 处调用 | `runEngine.ts`、`router.ts`、`meetingChat.ts`、2 个恢复脚本、4 个测试仍从旧路径 import |
| `mn_cross_axis_links` | 17,775 行，仍在读写 | `crossAxisLinkResolver` 每次同步都写它，`renderMultiDim.ts:111` 按 scope 读它。删表前要先把 `renderMultiDim` 改读 `v_cross_axis_links` |
| `mn_mental_model_hit_stats` | 550 行，已弃用（迁移 043） | 代码已不读，只剩注释引用。**这是唯一现在就能删的东西**，但删表仍需你逐项确认 |

前置条件 P1.9（决定默认切 staged，并观察 1–2 个周期）尚未满足。

## 执行顺序（等你确认后再做）

1. **决定**：P1.9 结论，即重要会议是否也改走 staged（关掉 cp 分支：`MN_AUTO_CP=0`），并去掉 `api-oneshot` / `claude-cli` 显式模式。
2. **观察**：全部会议走 staged 跑 1–2 个周期，看 `/knowledge/qc` 的运行成功率是否保持正常。
3. **改调用方**（不删表）：
   - `runEngine` / `router` / `meetingChat` 去掉对旧引擎的分支；
   - 两个恢复脚本归档到 `07-archive`；
   - `renderMultiDim` 改读 `v_cross_axis_links`；
   - `crossAxisLinkResolver` 停止写兼容表。
4. **删代码**：删 `runs/legacy/` 和 4 个旧路径 re-export，加契约规则禁止再出现 `runs/legacy`。
5. **备份并删表**（逐项确认）：
   ```bash
   pg_dump -t mn_mental_model_hit_stats -t mn_cross_axis_links --data-only -Fc > backup/p55-$(date +%Y%m%d).dump
   ```
   然后 `DROP TABLE mn_mental_model_hit_stats;` 和 `DROP TABLE mn_cross_axis_links;`，并从迁移 032/033/037/038 的表名清单里去掉这两个名字（或让脚本跳过不存在的表）。
6. **验收**：全量测试不低于基线（当前 141 文件 / 1,143 用例），把减少的行数写入进度文件。

## P5.6 目录清理盘点

| 目录 | 文件 | 引用方 |
|---|---|---|
| `src/lib/` | `wikiRoot.ts`、`wikiVault.ts` | 6 / 3 |
| `src/libs/` | `dashboard-llm-sdk/`（独立子包） | 2 |
| `src/utils/` | `timeout`、`queue-manager`、`inMemoryRateLimit`、`queue`、`queue-simple` | 3 / 2 / 2 / 0 / 0 |

建议：
- `lib/` 和 `utils/` 合并为 `src/shared/`，约 16 个文件改 import；
- `libs/dashboard-llm-sdk` 是独立子包，单独处理；
- 引用为 0 的 `queue.ts` 和 `queue-simple.ts` 先确认是否有动态引用，再删除。

旧路径 re-export 的删除跟着 P5.5 第 4 步一起做。
