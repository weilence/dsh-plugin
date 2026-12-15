# 两层用户 patch 约定

本文件承载写用户层配置插件共用的 patch 机制；强制约定（round-trip、`config` 整体替换）见根 AGENTS.md「强制约定」。

写用户层配置的插件直接编辑两层用户 patch：在远端做同类合并的 dsh-remote（dsh-mcp 曾在此列：MCP 服务器管理回归官方 Connectors 页、插件改为其动作区的 JSON 导入后不再写用户层配置；dsh-zhipu-tools 也曾在此列：provider 选择回归官方设置页、插件并入 dsh-subscriptions 后已不写用户层配置，目录亦已删除）。

直接编辑 patch 的插件共用这一机制：

- 写入目标是两层用户 patch：profile 层 `<profile>/cordis.patch.yml` 与 home 层 `$DSH_HOME/cordis.patch.yml`，按官方语义 fold（后层覆盖前层；bundle / `--patch` 引入的行只读）。
- 生效链路：写盘 → HMR patch watcher 在线重整，宿主未启用 HMR 时需重启；写操作后面板补偿刷新两次（约 1.2s / 4s），覆盖 watcher → 重挂载的窗口期。
