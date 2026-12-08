# 飞书原件归档

Mac mini 从 VM46 的两个 `/root/.openclaw/workspace/{98wiki,99wiki}/feishu/` 目录单向拉取文件。接收目录为 `~/Archives/content-pipeline/{98wiki,99wiki}/feishu/`。同步按源文件 SHA-256 校验，下载进入私有暂存目录，校验成功后原子发布。源端删除时本地保留原件，同名文件更新时旧版本保存在 `.state/objects/<来源>/<SHA-256>`。来源目录只表示出处。

在 Mac mini 上，`com.contentpipeline.feishu-archive.sync` 用户 LaunchAgent 登录后每 900 秒运行一次。它依赖本机对 VM46 的 SSH 主机校验和只读访问。日志在 `~/Library/Application Support/content-pipeline/feishu-archive/logs/`。同步同一批时查看日志中的 `downloaded_objects` 和 `published`。源端 macOS 辅助文件、Git 元数据与符号链接不参与归档。
