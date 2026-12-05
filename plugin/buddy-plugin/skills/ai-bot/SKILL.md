---
name: ai-bot
description: 安装、更新、卸载 Paseo / Kinyo Buddy 插件 ai-bot（飞书、企业微信机器人接 Paseo Agent，飞书本人私信；github:yekong800/Ai-bot）。用户说「安装 ai-bot」「更新 ai-bot 插件」「卸载 ai-bot」「ai-bot 装好了吗」「飞书机器人插件」时使用。
---

# ai-bot 插件：安装与维护

ai-bot 是一个 Paseo 插件：把飞书应用机器人、企业微信智能机器人接到 Paseo Agent，私聊或在群里 @ 机器人即可交给 Agent 处理；机器人用途和能力由用户配置；授权飞书本人账号后，可以在会话里让 Agent 代本人发私信。代码在 https://github.com/yekong800/Ai-bot （插件在 `plugin/` 目录），Apache-2.0 许可。

所有操作都通过本 Skill 自带的脚本完成，不要手写 `paseo plugin` 命令，也不要直接改 `~/.paseo/config.json`。

```bash
node "<本 Skill 目录>/scripts/ai-bot.mjs" <命令> [--ref vX.Y.Z] [--yes]
```

| 命令 | 作用 |
|---|---|
| `status` | 查看 Paseo 版本、npm、是否已安装、来源、版本、最新发布、数据目录 |
| `install` | 从 GitHub 安装（默认最新发布版，可用 `--ref` 指定）；Paseo 会自动装飞书 / 企业微信 SDK |
| `update` | 更新已从 GitHub 安装的插件，机器人配置和凭据保留 |
| `uninstall` | 移除插件；机器人配置和凭据留在本机数据目录 |

## 必须遵守的流程

1. **先运行 `status`。** 把结果用一两句话告诉用户：装没装、什么版本、有没有新版。
2. **改动前先确认。** `install`、`update`、`uninstall` 会改动这台机器上的 Paseo Daemon，所有连接这台 Daemon 的人都会受影响：插件带有会话打开钩子，装上、更新或移除后，这台 Daemon 上已经打开的会话会在下次空闲时重新打开。先不带 `--yes` 运行一次，脚本只会演练并说明将要做什么。把这段说明告诉用户，用户明确同意后，再带 `--yes` 运行。用户在请求里已经明确说了「安装」「更新到 vX」等具体动作时，可以视为同意，但仍要先告诉用户会影响共用这台 Daemon 的人。
3. **只在运行 Daemon 的机器上执行。** 脚本操作的是本机的 `paseo` 命令所连的 Daemon。如果用户要装到另一台主机，请用户在那台主机上的会话里操作。
4. **不要做的事。** 不要重启或停止 Paseo Daemon；不要动其他插件；不要读取、复述或删除 `~/.paseo/plugin-data/ai-bot-v2/` 里的凭据（`secrets.json`）。
5. **完成后核对。** 脚本最后会确认插件状态是 running。把版本和后续步骤告诉用户（见下）。

## 装好之后

1. 让使用这台 Daemon 的人重新加载 Kinyo Buddy / Paseo App，左侧栏打开「ai-bot」。
2. 「Bot」里点添加：先选用途，再选飞书（可扫码创建应用）或企业微信（填 BotID 和 Secret），按向导填角色和使用范围。
3. **不要复用已经被其他程序（例如 Team Work 部门助理）用长连接接收消息的飞书 App ID**：同一个应用有两条长连接时，消息会被随机分给其中一条。
4. 需要代本人发飞书私信时，在「私信」里授权本人飞书账号，再在会话里输入 `/dm 开启`。

## 常见情况

- **提示找不到 paseo**：当前会话不在运行 Daemon 的机器上，或 `paseo` 不在 PATH。不要尝试自己安装 Paseo，告诉用户原因。
- **Paseo 低于 0.15**：无法安装，请用户升级 Kinyo Buddy / Paseo。
- **提示找不到 npm 或安装依赖失败**：Paseo 安装时会在插件目录运行 `npm ci` 装 SDK，Daemon 的 PATH 里要有 npm。失败时插件不会被装上，原来的版本保持不变；把错误原文告诉用户，请用户装好 Node.js 后重试。
- **连不上 GitHub**：`status` 会显示内置的默认版本。`install` 和 `update` 需要 Daemon 能访问 GitHub；失败时把错误原文告诉用户，稍后重试，不要换用其他来源。
- **已经安装但来源不是 GitHub**（例如作者本机从目录安装）：`update` 会拒绝，保持不动。
- **数据**：机器人配置、私信授权和凭据存在 `~/.paseo/plugin-data/ai-bot-v2/`。更新和卸载都不会删除它；重新安装后自动沿用。用户要彻底清除时，请用户自己删除这个目录。
- **回滚**：`update --ref` 指定旧版本即可。
