# ai-bot

Paseo 插件 ai-bot：把飞书、企业微信机器人接到 Paseo Agent。机器人的性质（用途、角色、能力）由用户配置。

- `docs/PRD.md`：需求文档（8.0 节是实现进度）
- `docs/UI-UX.md`：界面与交互说明
- `docs/ui-prototype.html`：可点击原型
- `plugin/`：插件源码，插件 ID `ai-bot`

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

## 许可证

Apache-2.0，见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。Copyright 2026 yekong800。
