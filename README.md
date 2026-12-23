# usefull-tools

一些日常开发和运维工具。为了让每个工具都能被单独检索、安装和发布，原来的工具目录已拆分为独立仓库，本仓库作为导航页保留。

## 本地工作区

本仓库通过 git submodule 关联下面的独立仓库，`<工具>/` 子目录分别检出对应仓库的 `main` 分支。克隆时带上子模块：

```bash
git clone --recurse-submodules git@github.com:historyliao/usefull-tools.git

# 已克隆过本仓库时
git submodule update --init --recursive
```

拉取各子模块远程默认分支的最新提交：`git submodule update --remote --merge`。修改某个工具时，先在该子模块内提交并推送到它自己的 GitHub 仓库，再在父仓库提交子模块指针更新。

| 工具 | 环境 | 简介 |
| --- | --- | --- |
| [Markdown Viewer (GFM)](https://github.com/historyliao/md-viewer-chrome) | Chrome | 直接渲染本地文件和远程 raw 链接中的 Markdown，支持 GFM、代码高亮、数学公式和 Mermaid 图。 |
| [标签页改名](https://github.com/historyliao/tab-renamer-chrome) | Chrome 150+ | 通过标签栏右键菜单、工具栏图标或快捷键给标签页改名，支持恢复原标题，刷新或同源跳转后仍会保留。 |
| [页面标记](https://github.com/historyliao/page-marker-chrome) | Chrome 150+ | 在网页右侧显示可拖拽的彩色文字书签并替换标签页 favicon，按主机和端口记住自由标记。 |
| [SSH Proxy Manager](https://github.com/historyliao/ssh-proxy-manager) | macOS / Windows 10 | 通过原生界面或命令行管理 SSH 本地转发、反向转发和 SOCKS 代理，支持复用 SSH 目标和查看日志。 |
| [SSH Mount Manager](https://github.com/historyliao/ssh-mount-manager) | macOS | 通过 sshfs 将远端目录挂载到本地，支持窗口、菜单栏和命令行管理，以及复用 SSH 目标。 |
| [nsenter](https://github.com/historyliao/nsenter) | Linux / Kubernetes 节点 | 定位 Pod 容器并进入其网络命名空间，执行 `ip`、`tcpdump` 等命令，辅助排查网络问题。 |

每个独立仓库包含自己的 README、安装说明、测试和许可证。安装方式请进入对应仓库查看。

## License

本索引仓库以及各工具仓库采用 [MITNC-1.0](LICENSE)（MIT + NO CLAUDE）；各工具仓库根目录的 `LICENSE` 为对应仓库的许可文本。许可证属于 source-available，不是 OSI 认证的开源许可证。
