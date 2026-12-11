# CLAUDE.md - 协作规范（Claude Code）

> 项目目标见 [WHY.md](WHY.md)（已冻结）。项目结构、命令和开发规则以 [Agents.md](Agents.md) 为准，本文件不重复。
> 创建：2026-03-16 · 重写：2026-12-09（v1 版本归档于 `07-archive/CLAUDE-v1.md`）

## 开始任务前

- [ ] 读过 [PROJECT_STATUS.md](PROJECT_STATUS.md) 和对应进度文件
- [ ] 任务能对应到 [ADR-006](03-architecture/ADR/006-execution-plan.md) 或 [ADR-007](03-architecture/ADR/007-execution-plan.md) 的某个 goal；对不上就先问
- [ ] 知道当前检出和分支；仅 goal 模式要求 worktree 和独立分支，普通修复、调试和文档调整可直接在当前检出进行

## 工作方式

- **目标模式推进**：启动语写在两份执行计划的 §0。一次一个 goal，完成后更新进度文件并提交。
- **探索有度**：为了回答一个问题最多自主读 3 个文件；再多就先把"要找什么、为什么"说清楚，或分给子 Agent。
- **小步提交**：一次改动不超过 3 个相关文件，除非 goal 本身要求更多。
- **先列清单再删除**：任何删除类操作先把清单写进进度文件，经用户确认。

## 调试

复杂问题（同一问题修了 2 轮还没好）写 `DEBUG_LOG.md`：现象、3 个假设、每个假设的最小验证、结论。置信度不到 80% 就停下来，带着具体问题问用户。

UI 问题：先在浏览器 dev tools 里看到真实错误和行号，再用硬编码数据验证渲染，最后接真实数据。

## 文档维护

| 文档 | 何时更新 |
|------|---------|
| `WHY.md` | 不改；变更需走 `/冻结` 流程（用户） |
| `03-architecture/ADR/*-execution-progress.md` | 每个 goal 完成 |
| `PROJECT_STATUS.md` | Phase 完成或状态变化 |
| `Agents.md` | 协作规则、命令、目录变化 |
| `api/openapi.yaml` | 稳定契约 `/api/v1` 变化 |

## 提交约定

```
<type>: <subject>

<body：改动、测试数、Relates: 03-architecture/ADR/<计划>#<goal>>
```

`type` 取 `feat` / `fix` / `test` / `docs` / `refactor`。不 push、不开 PR，除非用户要求。

相关测试和类型检查通过、无新增失败后，自动合入本机 `main`，无需逐次确认。删除数据、改动非本地环境等操作仍遵守 `Agents.md` 第 5 条的确认要求。
