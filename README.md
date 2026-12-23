# usefull-tools

一些日常开发和运维工具，涵盖 Markdown 阅读、Chrome 标签页改名与页面标记、SSH 隧道管理、远程目录挂载和 Kubernetes 网络排查。

| 工具 | 适用环境 | 功能简介 |
| --- | --- | --- |
| [Markdown Viewer](md-viewer-chrome/README.md) | Chrome | 直接渲染本地文件和远程 raw 链接中的 Markdown，支持 GFM、代码高亮、数学公式和 Mermaid 图。 |
| [标签页改名](tab-renamer-chrome/README.md) | Chrome 150+ | 通过标签栏右键菜单、工具栏图标或快捷键给标签页改名，支持恢复原标题，刷新或同源跳转后仍会保留。 |
| [页面标记](page-marker-chrome/README.md) | Chrome 150+ | 在网页右侧显示可拖拽的彩色文字书签并替换标签页 favicon，按主机和端口记住自由标记。 |
| [SSH Proxy Manager](ssh-proxy-manager/README.md) | macOS | 通过原生界面或命令行管理 SSH 本地转发、反向转发和 SOCKS 代理，支持复用 SSH 目标和查看日志。 |
| [SSH Mount Manager](ssh-mount-manager/README.md) | macOS | 通过 sshfs 将远端目录挂载到本地，支持窗口、菜单栏和命令行管理，以及复用 SSH 目标。 |
| [nsenter 脚本](nsenter/nsenter.sh) | Linux / Kubernetes 节点 | 定位 Pod 容器并进入其网络命名空间，执行 `ip`、`tcpdump` 等命令，辅助排查网络问题。 |

“标签页改名”和“页面标记”是两个独立扩展，可以分别安装或同时加载。安装和使用方式见各工具的说明；`nsenter` 脚本可通过 `-h` 查看用法。
