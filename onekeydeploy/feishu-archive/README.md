# 飞书原件归档

Mac mini 从 VM46 的两个 `/root/.openclaw/workspace/{98wiki,99wiki}/feishu/` 目录单向拉取文件。接收目录为 `~/Archives/content-pipeline/{98wiki,99wiki}/feishu/`。同步按源文件 SHA-256 校验，下载进入私有暂存目录，校验成功后原子发布。源端删除时本地保留原件，同名文件更新时旧版本保存在 `.state/objects/<来源>/<SHA-256>`。来源目录只表示出处。

在 Mac mini 上，`com.contentpipeline.feishu-archive.sync` 用户 LaunchAgent 登录后每 900 秒运行一次。它依赖本机对 VM46 的 SSH 主机校验和只读访问。日志在 `~/Library/Application Support/content-pipeline/feishu-archive/logs/`。同步同一批时查看日志中的 `downloaded_objects` 和 `published`。源端 macOS 辅助文件、Git 元数据与符号链接不参与归档。

## 笔记本解析

MacBook 的用户级服务 `com.contentpipeline.feishu-archive.worker` 每 60 秒从 Mac mini 领取任务。运行目录是 `~/Library/Application Support/content-pipeline/feishu-archive-worker/`。专用 SSH 身份在 VM46 只能接入 Mac mini 的回程连接，在 Mac mini 只能调用 `broker.py` 的归档操作。两端均应固定 SSH 主机密钥。

- Mac mini 上运行 `install-mini.sh broker <已确认的69个会议文件哈希的JSON数组>`，再运行 `install-mini.sh clearance <本机author环境文件>` 安装公开标记复核程序。部署端使用仓库已有依赖和 macOS PDFKit 构建 `worker.tar.gz`，内含 Intel 和 Apple Silicon 版本的 PDF 提取器。
- 在笔记本的私有目录中通过 `ssh -F ssh.conf -T archive-mini bundle` 下载并核对部署端提供的 SHA-256，解包。以绝对路径运行 `python3 launchd_agent.py worker 60 "$PWD" <python3> "$PWD/worker.py" <node>`。Word、PowerPoint 与带文字层的 PDF 在笔记本提取；扫描件没有可提取文字时会记录失败。已完成的回报保存在私有目录，连接恢复后可重送。
- Bella 试点名单保存在 Mac mini 私有目录的 `bella-permits.json`。每条决定包含来源、文件 SHA-256、工作区和已确认的资产 ID。Mac mini 发单前实时复核公开标记，只交付最多 5 条带位置的摘录，每条最多 360 字。每份文件和提示版本只签发一次模型调用。确认丢失时只重送原回执。
- 笔记本从 `bella-candidate.json` 读取已有 Bella 专用 Claude Code CLI 包装器的绝对路径 `wrapper`、已核实的 `wrapperSha256` 和模型 `glm-5.3-flash`。执行 `python3 bella.py bella-candidate.json` 后应得到真实模型标识和有效引用数，再将配置改名为 `bella.json`。模型和引用校验失败的结果不会入库。正文提取与网关调用各自记录结果。
