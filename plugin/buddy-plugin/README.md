# ai-bot · 安装插件包

Kinyo Buddy「组织工具」/ Claude Code / Codex 插件包。里面只有一个 Skill：`skills/ai-bot`，用来安装、更新、卸载 Paseo 插件 ai-bot（本仓库 `plugin/` 目录）。

## ai-bot 能做什么

- **机器人接 Agent**：飞书应用机器人、企业微信智能机器人，私聊或在群里 @ 它，消息交给 Paseo Agent 处理，回复自动回到原聊天。
- **性质由你定**：添加时先选用途（通用助手、研发助手、文档答疑、会议日程、问题跟踪，或空白），再填介绍、角色说明和能力。
- **飞书扫码创建**：不用去开放平台手动建应用。
- **灵活分派**：每个机器人交给一个专用 Agent，或为每个群、每个私聊单独新建 Agent；可限制为仅本人、指定人员、指定群或所有人。
- **飞书私信**：授权飞书本人账号后，在会话里说「把 xx 发给某某」，Agent 起草，你回复确认后以本人身份发出。
- **不需要公网**：都走长连接；凭据只保存在 daemon 所在电脑，界面只显示后四位。

## 安装

加载后对 AI 说「安装 ai-bot 插件」「更新 ai-bot」「卸载 ai-bot」即可。AI 会先查看状态、说明影响，确认后再操作。

- 组织工具导入地址（插件包）：`https://github.com/yekong800/Ai-bot/tree/main/plugin/buddy-plugin`
- 只导入 Skill：`https://github.com/yekong800/Ai-bot/tree/main/plugin/buddy-plugin/skills/ai-bot`
- 不经过 AI：`node skills/ai-bot/scripts/ai-bot.mjs status`

需要 Kinyo Buddy（Paseo 0.15 或更高），运行 daemon 的电脑要装有 npm（安装时自动装飞书 / 企业微信 SDK）。

Apache License 2.0，见 LICENSE 和 NOTICE。
