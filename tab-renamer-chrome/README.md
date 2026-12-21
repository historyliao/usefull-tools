# 标签页改名 — Chrome 扩展

![标签页改名弹窗预览](docs/popup.png)

给当前标签页起一个容易辨认的名字。只改浏览器标签上显示的标题，不改网页正文，也不需要联网。

## 功能

- 三种入口：工具栏图标、默认快捷键，以及 Chrome 150+ 标签栏原生右键菜单里的 **“重命名此标签页…”**。
- 在弹窗里输入名称，点击“应用名称”或按 Enter 生效。
- 最多 80 个字符，按用户看到的字素计数（组合 emoji 算一个字符）；纯空白和超长输入会被拦截。
- 一键“恢复原标题”，不刷新页面。恢复的是页面**最新**的自然标题，而不是第一次改名时的死快照。
- 刷新当前页、同源页内跳转后仍保留自定义名称。
- 页面脚本或 SPA 路由后续修改 `document.title` 时，标签仍显示自定义名称。
- 每个标签页独立保存；名称不会影响书签、历史记录、其他标签页或其他设备。
- 跟随系统亮/暗主题；可配置快捷键。

## 安装

无需构建，也没有运行依赖：

1. 打开 `chrome://extensions/`，打开右上角的“开发者模式”。
2. 点击“加载已解压的扩展程序”，选择本目录下的 **`src`** 文件夹。
3. 建议把工具栏上的“标签页改名”图标固定出来。

如果已装过旧版（0.1.0），打开 `chrome://extensions/`，在“标签页改名”卡片上点 **刷新** 按钮加载 0.2.0 即可。

扩展最低支持 **Chrome 150**（标签栏右键菜单的 `tab` 上下文从 Chrome 150 起提供）。默认建议快捷键是 `Ctrl+Shift+Y`（macOS 为 `⌘⇧Y`）；如果与已有快捷键冲突，可以在 `chrome://extensions/shortcuts` 重新设置。

## 使用

1. 打开一个普通网页（`http://` 或 `https://`）。
2. 任选一种入口打开改名弹窗：
   - **标签栏右键菜单**：在标签上点右键 → “重命名此标签页…”。如果点的是后台标签，会先切换到它，再打开现有弹窗。
   - 点击工具栏图标，或按默认建议快捷键。
3. 输入名称后按 Enter 或点“应用名称”。
4. 需要撤销时，再次打开弹窗点击“恢复原标题”。

## 行为与边界

| 场景 | 行为 |
| --- | --- |
| 标签栏右键菜单 | 在 Chrome 原生标签右键菜单增加“重命名此标签页…”；后台标签会先激活再打开现有弹窗。多选标签时只打开一次弹窗，不做批量改名。 |
| 刷新当前页 | 保留自定义名称；后台在页面加载完成后重新应用。 |
| 同源跳转（协议、主机、端口一致） | 保留，并把“原标题”更新为跳转后页面自然的标题。 |
| 跨源跳转 | Chrome 收回 `activeTab` 授权，旧名称自动清理，页面展示自己的自然标题。 |
| 页面脚本 / SPA 修改标题 | 守卫拦回自定义名称，同时记住页面最新的自然标题；“恢复原标题”时还原它。 |
| 点击“恢复原标题” | 立即还原最新自然标题并停止拦截，不刷新页面。 |
| 关闭标签页 / 重启浏览器 | 对应记录被清理或随浏览器会话清空，不写入磁盘持久存储。 |
| 打开弹窗时页面还在加载 | 先显示等待态；加载完成后自动重试。若 Chrome 没把加载前的授权带到新页面，会提示关闭再打开一次弹窗。 |
| `chrome://`、新标签页、扩展商店、受保护的 PDF 查看器 | Chrome 不允许扩展注入，弹窗会说明原因并禁用表单。 |
| `file://` 本地页面 | 需要在扩展详情里手动开启“**允许访问文件网址**”。这是 Chrome 的权限开关，端到端测试未自动覆盖。 |

标题按标签页保存，不是按网站保存：同一网站的两个标签页可以分别叫不同的名字。只修改主文档的 `document.title`，不改 iframe 内的标题。

## 权限与隐私

| 权限 | 用途 |
| --- | --- |
| `activeTab` | 用户点击工具栏图标、执行快捷键或选择右键菜单项时，Chrome 临时授予**当前这一个标签页**的访问权；没有申请任何全站 `host_permissions`。 |
| `contextMenus` | 在标签栏右键菜单注册一项“重命名此标签页…”（`contexts: ["tab"]`）；选中后聚焦窗口、激活被点击的标签并打开现有弹窗。 |
| `scripting` | 向当前标签页注入两段很小的函数：设置标题并安装标题守卫，或恢复自然标题。 |
| `storage` | 用 `chrome.storage.session` 保存 `标签页 ID → { 自定义名称, 原标题 }`；关闭标签页和浏览器会话后清理。 |

清单没有静态内容脚本、没有全站主机权限、没有远程代码。扩展代码不发起 `fetch` / XHR / WebSocket，不收集也不上传标题、URL 或浏览记录。弹窗仅使用 Chrome 提供的 `tab.favIconUrl` 显示当前站点的图标，图标的加载由浏览器完成。

注入的函数只操作 `document.title`、`<title>` 所在的 `<head>`，以及监听 `<head>` / `<html>` 的子节点变化；不读取或改写网页正文。

## 工作方式

Chrome 标签上显示的标题来自页面的 `document.title`，所以扩展直接设置这个标准字段：

1. 弹窗把 `{ tabId, title }` 发给 service worker。service worker 做校验后，用 `chrome.scripting.executeScript` 在当前标签页的 isolated world 里安装标题守卫。
2. 守卫把 `document.title` 设为自定义名称，并用 `MutationObserver` 监听 `<head>`（以及 `<head>` 被整体替换的情况）。页面自己改标题时先被它拦回，同时把页面想用的标题记入 `naturalTitle`。
3. 刷新或同源跳转后，旧文档里的守卫已经消失；service worker 在 `chrome.tabs.onUpdated` 的 `complete` 阶段重新注入。此时若 `activeTab` 已被 Chrome 收回，就删除该标签页的记录，让页面保持自然标题。
4. 标签栏右键菜单在 `runtime.onInstalled` / `runtime.onStartup` 时用 `contexts: ["tab"]` 注册。选中“重命名此标签页…”后，service worker 依次把所在窗口聚焦、把被点击的标签设为活动标签、调用 `chrome.action.openPopup()` 复用现有弹窗；这次菜单点击本身会按 Chrome 的 `activeTab` 规则授予临时访问权。
5. `chrome.tabs.onRemoved` 清理关闭的标签页；`chrome.tabs.onReplaced` 迁移被替换标签页的记录。
6. 用户点“恢复原标题”时，守卫断开观察、恢复最新的 `naturalTitle` 并删除会话记录。若守卫已经不在了，就用记录里的 `originalTitle` 兜底。

为什么不用 `chrome.tabs.update` 改标题：Chrome 的 tabs API 没有用于设置标签标题的字段，`document.title` 才是标准入口。为什么能恢复“最新”原标题：守卫在每次拦回页面改标题之前，都会先记下页面刚刚设置的值。

## 开发与测试

扩展本身零依赖、无需构建；测试只需要 Node.js 22+：

```bash
cd tab-renamer-chrome

npm test            # 15 项：字素计数、校验、URL 限制、右键菜单逻辑、清单/资源/语法
npm run test:e2e    # 42 项：真实 Chrome 窗口 + 真实扩展弹窗
```

`npm run test:e2e` 使用临时 Chrome 配置和本地测试站点，自动关闭窗口并清理。它通过 CDP 的 `Extensions.loadUnpacked` 和 `Extensions.triggerAction` 完成“装扩展、点工具栏图标”这两步，因此常规弹窗测试面对的是**真正被授予 `activeTab` 的弹窗**，而不是把弹窗当普通网页打开：

- 覆盖：标签栏右键菜单注册、后台标签激活与弹窗复用、打开/关闭弹窗、输入校验、80 字上限、保存与恢复、页面自身改标题、刷新、同源跳转、跨站清理、多标签页会话隔离、tab 关闭清理、`chrome://` 受限页、页面加载中的等待与恢复。
- 原生标签栏右键菜单弹层无法由 CDP 直接点选：e2e 用 `contextMenus.update` 确认 Chrome 里已注册真实菜单项，导入生产用的点击处理器验证窗口聚焦、后台标签激活与打开弹窗请求的顺序，并单独验证 `chrome.action.openPopup()`。首次安装后仍建议手动右键一次标签做冒烟测试。
- 需要 Chrome 150+（标签栏 `tab` 上下文和 `Extensions.triggerAction`），本仓库在 Chrome 159 / macOS 上验证过。
- 可用 `CHROME_BIN=/path/to/chrome` 指定浏览器；Linux 默认从 PATH 找 `google-chrome`。
- 如果当前环境禁止 Chrome 自己的沙箱（例如在受限的自动化工作区里运行），可以临时加 `CHROME_NO_SANDBOX=1`；它只影响本次启动的临时测试浏览器。
- `TAB_RENAMER_SCREENSHOT="$PWD/docs/popup.png" npm run test:e2e` 可重新生成 README 的弹窗截图。

也可以用 `make test`、`make e2e`。

## 目录

```text
tab-renamer-chrome/
  src/
    manifest.json          MV3 清单：activeTab + contextMenus + scripting + storage
    background.js          service worker：注入、重注入、会话状态与清理
    tab-menu.js            标签栏右键菜单处理器：聚焦窗口 → 激活标签 → 打开弹窗
    popup.html / popup.css / popup.js
                           弹窗界面、状态机与可访问性
    title-utils.js         共享纯函数：规范化、字素计数、校验、受限 URL 判定
    icons/                 SVG 源文件与 16/32/48/128 PNG 图标
  test/
    title-utils.test.mjs   标题处理与 URL 限制单测
    tab-menu.test.mjs      标签右键菜单点击顺序、防抖与错误处理单测
    extension.test.mjs     清单权限、资源引用、语法检查
    e2e.mjs                真实 Chrome 端到端测试
  docs/popup.png           界面截图
  Makefile
  package.json
  README.md
```
