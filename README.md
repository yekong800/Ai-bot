# ai-bot

Paseo 插件 ai-bot：把飞书、企业微信机器人接到 Paseo Agent。机器人的性质（用途、角色、能力）由用户配置。

- `docs/PRD.md`：需求文档（8.0 节是实现进度）
- `docs/UI-UX.md`：界面与交互说明
- `docs/ui-prototype.html`：可点击原型，与当前实现一致；规划中功能的原型在 `docs/archive/ui-prototype-planned.html`
- `plugin/`：插件源码，插件 ID `ai-bot`
- `CHANGELOG.md`：更新记录，插件的「版本与更新」页从发布 tag 里读取它作为更新说明

## 开发

```bash
cd plugin
npm install --registry=https://registry.npmmirror.com   # 本机直连 npmjs.org 不通时用镜像
npm run typecheck && npm test && npm run audit
paseo plugin reload ai-bot                               # 改完代码后重载；先确认没人在忙
paseo plugin logs ai-bot
```

- 服务端代码会被 daemon 打包。飞书 / 企业微信 SDK、qrcode 不能被打进包里，统一经 `server/modules.ts` 在运行时从插件自己的 `node_modules` 加载。
- RPC 名称只能用小写字母、数字、`.`、`_`、`-`。
- 数据在 `~/.paseo/plugin-data/ai-bot-v2/`（`secrets.json` 为 0600）。`~/.paseo/plugin-data/ai-bot/` 是之前同名旧插件的数据，不要读写。

## 发布

插件的「版本与更新」页会检查本仓库的 `vX.Y.Z` tag，并在线更新从 GitHub 安装的副本。发版时：

1. 改版本号：`plugin/package.json`、`plugin/buddy-plugin/plugin.json` 和 `.claude-plugin` / `.codex-plugin` 下的 `plugin.json`，以及 `plugin/buddy-plugin/skills/ai-bot/scripts/ai-bot.mjs` 里的 `DEFAULT_REF`。
2. 在 `CHANGELOG.md` 顶部加一节 `## vX.Y.Z · 日期`。
3. 提交，打 tag `vX.Y.Z`，把 `main` 和 tag 都推送到 GitHub。

## 许可证

Apache-2.0，见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。Copyright 2026 yekong800。
