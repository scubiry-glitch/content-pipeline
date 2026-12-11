# 会议纪要原件流转与任务清单

## 流程与查看入口

```text
vm46 的 98wiki / 99wiki 归档来源
    │ feishu-archive.sync，每 15 分钟
    ▼
~/Archives/content-pipeline（文件镜像及指纹清单）
    │ 尚未配置自动转存到会议目录
    ▼
~/feishu-workspace/Weekly/会议档案（本机已有会议原件）
    │ meeting-archive-watch，每 60 秒
    ▼
文件指纹去重 → 提取可读文字 → 会议上传接口
    │ 新会议提交自动解析，重复文件复用既有会议
    ▼
会议解析队列 → 实际写回 → 会议库详情
```

网页入口为会议「生成中心 → 原件流转」(`/meeting/generation-center?tab=archive`)。超级管理员可查看本机全局清单、监听任务是否加载、最近退出码、待处理和待重试数，以及当前工作区已关联会议的解析状态和链接。读取失败显示未知，不按零处理。

服务器同步记录仍在知识库 `/kb/runs` 的「文档归档链路」。会议总览提供该入口，并明确提示镜像到会议目录的自动转存尚未配置。往知识库发布文档与导入会议是两条独立消费路径。

## 来源与本机落点

- 同步脚本为 `~/Library/Application Support/content-pipeline/feishu-archive/sync.py`，仓库版本在 `onekeydeploy/feishu-archive/sync.py`。
- 服务器为 vm46，98wiki 飞书来源根目录为 `/root/.openclaw/workspace/98wiki/feishu/`，包含 `周报与会议原始资料/` 子目录。
- 99wiki 同样参与每 15 分钟同步，来源包括 `/root/.openclaw/workspace/99wiki/feishu/`、`wechat/` 和 `projects/`，本机对应 `~/Archives/content-pipeline/99wiki/`。导入会议前仍需明确会议目录及对应工作区。
- 本机镜像为 `~/Archives/content-pipeline/98wiki/feishu/`，同步清单为 `~/Archives/content-pipeline/.state/catalog.sqlite3`。
- 会议监听目录为 `~/feishu-workspace/Weekly/会议档案`。当前没有从上述镜像批量自动转存的任务。

## 会议目录监听

| 项目 | 位置或行为 |
|---|---|
| 任务 | `com.contentpipeline.meeting-archive-watch`，每 60 秒 |
| 定义 | `~/Library/LaunchAgents/com.contentpipeline.meeting-archive-watch.plist` |
| 脚本 | `~/Library/Application Support/content-pipeline/meeting-archive-watch/watch.py` |
| 状态 | 同目录 `watch.sqlite3`，保存文件状态、指纹及会议/run 回执 |
| 接收记录 | 同目录 `watch.log` |
| 失败记录 | 同目录 `errors.log` |
| 上传入口 | `/api/v1/meeting-notes/sources/upload-task` |
| 解析队列 | `/meeting/generation-center?tab=queue` |
| 结果 | `/meeting/library`，单篇 `/meeting/<UUID>/a` |

首次初始化将已有文件登记为基线，保留已有分析。新增文件先等待文件状态稳定，再计算 SHA-256。相同指纹复用回执，上传接口返回重复会议时复用已有会议。请求结果丢失后先查询已提交任务，避免重复入队。失败指数退避，最长一小时后再试。这里的待重试文件仍属于待处理总数。

清单变动时间表示 SQLite 文件最后变动，不能当作扫描心跳。监听器目前没有每轮心跳或逐轮扫描统计，所以网页不会据此声称最近一次扫描成功。基线指纹也没有自动关联会议 ID，网页的解析统计仅覆盖已有回执关联的当前工作区会议，并不代表全部历史会议。

## 网页接口

`GET /api/v1/meeting-notes/archive/status`，仅超级管理员，禁用缓存。只读本机状态与数据库，不触发同步、上传或重跑。会议和 run 查询显式限定当前工作区。页面每分钟刷新，也可手动刷新。接口不返回日志正文、原件内容或凭证。
