# 像素罗盘 · 微信小程序

这是可导入微信开发者工具的原生小程序。公开仓库内置《逸剑风云决》。其他攻略由服务端按微信账号授权，私有书库正文、生产凭据和含完整正文的离线预览均不入库。

## 先体验

- 在新克隆的项目根目录运行 `node scripts/preview.js`，用浏览器打开生成的 `preview/index.html`。进度保存在本机。
- 运行 `node scripts/preview.js --demo` 可生成 `preview/300册演示.html`，用教学样例补足 300 册。两种预览的存档相互独立。
- 上述命令会覆盖对应的本地预览文件。若已有额外书目的离线版本，请先备份。
- [像素罗盘设计方案](设计方案.html) 可在生成预览后试用。iPad 横屏且窗口宽度达到 960 像素时，路标页左侧显示章节目录。竖屏和窄分屏使用单栏。

在微信开发者工具选择「导入项目」，选中包含 `project.config.json` 的这一层目录。前端目录为 `miniprogram/`，无需安装 npm 依赖。独立部署时请使用自己的 AppID 或测试号，并修改 `miniprogram/config.js` 中的服务地址。

## 接上已有后端

推荐复用已有的 MySQL / MariaDB 和 HTTPS 服务。无需开通微信云开发。实际费用取决于现有服务器、数据库和流量额度。若另选微信云开发，可对照[腾讯云官方定价](https://tcb.cloud.tencent.com/pricing)评估套餐。

1. 在测试数据库检查表名后执行 [server/schema.sql](server/schema.sql)，创建个人进度表与短期会话表。
2. 按 [自建服务说明](docs/自建服务.md) 挂载 Node.js 接口或复用现有后端实现同一契约。用真实 AppID 与微信登录对接，仅在服务端管理 AppSecret、数据库连接和鉴权。服务端需要限制请求速率、保护日志、备份数据并提供个人记录删除流程。
3. 将合法 HTTPS 域名加入小程序 request 域名清单。在 [miniprogram/config.js](miniprogram/config.js) 设置如下。示例地址须替换。若还没有扩展书库，将 `catalogUrl` 保持为空。

```js
module.exports = {
  apiBase: 'https://api.example.com/journey',
  cloudEnv: '',
  catalogUrl: 'https://api.example.com/guides'
}
```

4. 让两位测试者使用不同的微信账号访问同一册，检查任务、笔记、快照互不可见。让同一账号在两台设备读取、离线修改、重连，验证版本选择。测试聊天文件导入导出与带中文、emoji 的笔记。最后在开发者工具确认实际包体和上传校验。

| 模式 | 配置 | 权限和同步 |
|---|---|---|
| 本机 | 全空，交付默认 | 三位旅人，无密码。共享设备仅适合体验，清理小程序数据后进度可能消失 |
| 自建 | `apiBase` | 账号由微信登录在服务端确认，按账号和游戏分开读写 |
| 可选微信云开发 | 仅启用 `cloudEnv` 作为存档服务 | 见 [云存档](docs/云存档.md)。若设置了 apiBase，优先用自建接口 |

线上模式冷启动须先确认身份，失败时暂停读取。已验证会话期间发生网络中断，进度会尝试保存在本机并重试。两台设备出现冲突时进入「存档」选择保留版本。切换模式不会自动上传某位本机旅人的进度。可按游戏导出 JSON 再导入。JSON 只带当前状态，不含其他分支。总存档含分支上限为每游戏 384 KiB。

## 怎样发布第 301 册

参照 [示例攻略](docs/示例攻略.json) 写入 `content/river.json`，在项目根目录执行 `node scripts/content.js --book river`。先发布生成的带版本号正文，确认可访问后更新 `static/catalog.json`。保留 `content.lock.json`，防止更新顺序导致旧进度错位。详细字段、增量与批量发布、缓存和回退步骤见 [扩充书库](docs/扩充书库.md)。

- 目录只含名称、版本、主题、统计、系列、类型和别名等信息。检索输入支持空格组合、简称和预设简拼。
- 书库超过九册时常驻搜索和分类筛选。默认按最近游玩排序，首批 12 册，最多同屏页面渲染 24 册。分册读取与个人存档独立。
- 新内容按现有通用模板提供路标、收集、分支备份、旅途印章和笔记。游戏独有的算法需开发适配，例如现有两册空轨的回路试配与章末对账。
- 原三册更新需要保留与项目同级的 `行旅手记/` 原始 HTML，运行 `node scripts/content.js`。更新扩展不依赖原 HTML。
- 各册「存档 → 版本、范围与出处」保留来源。原资料中包含非商业和相同方式共享等授权标注。公开发布和商业化前请核实文图授权，确认存档、笔记等数据的处理说明。图标许可见 [NOTICE](miniprogram/assets/NOTICE.txt)。

## 工程验收

在项目根目录运行，推荐 Node.js 24。服务端独立安装方式见 [自建服务](docs/自建服务.md)。

| 命令 | 检查范围 |
|---|---|
| `node scripts/check.js` | 统计所有前端文件的实际字节、检查 JS/JSON、比对后端校验模块，超过 1,800,000 字节报错 |
| `node scripts/check.js --wechat` | 增加本地微信 WXML、WXSS 编译。默认匹配本机 D 盘安装，可用环境变量 WX_COMPILERS 指向含 wcc.exe 与 wcsc.exe 的目录 |
| `node scripts/check.js --release` | 上线前额外检查 AppID、存档服务及 HTTPS 前缀 |
| `node scripts/content.js --simulate 300` | 以教学样本模拟 297 册扩展目录，不写入正式书库 |
| `node scripts/content.js --check` | 对比原始 HTML、生成数据与位置锁，需要同级原稿 |
| `node --test tests/private-library.test.js tests/server.test.js tests/vault.test.js` | 在公开版中检查书库访问权限、服务端和存档 |
| `node --test tests/*.test.js` | 完整测试需要本地三册数据和目录，缺少原始 HTML 时跳过逐字段对比 |

桌面浏览器预览由 [预览脚本](scripts/preview.js) 直接复用 WXML、WXSS、JS 和本地资源，支持的微信接口边界见 [预览说明](docs/预览.md)。服务端测试使用模拟微信接口和 SQLite 内存库。仓库中的自建服务是参考实现，生产环境另有私有书库授权逻辑，部署前请先核对接口差异。
