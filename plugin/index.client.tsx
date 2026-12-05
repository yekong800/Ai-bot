import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { BotsScreen } from "./client/screen";
import { dmSetAgent } from "./shared/dm";
import { z } from "zod";
import { Text, View } from "react-native";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";

function BotsItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return <SidebarRow icon="Bot" active={currentScreen?.screenId === "bots"} onPress={() => openScreen({ screenId: "bots" })} />;
}

function DmNotice({ item, theme }: PluginTimelineItemProps<{ text: string }>) {
  return (
    <View style={{ borderLeftWidth: 3, borderColor: theme.colors.accent, paddingLeft: 10, paddingVertical: 4, marginVertical: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>ai-bot · 私信</Text>
      <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{item.data.text}</Text>
    </View>
  );
}

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addScreen({ id: "bots", title: "ai-bot", Component: BotsScreen }),
    client.addSidebarHeaderItem({ id: "bots", title: "ai-bot", Component: BotsItem }),
    client.addTimelineRenderer({
      kind: "ai-bot-dm-notice",
      version: 1,
      schema: z.object({ text: z.string() }),
      Component: DmNotice,
    }),
    client.addSlashCommand({
      name: "dm",
      description: "私信：在这个会话开启 / 关闭以你本人飞书身份发消息、发文件",
      argumentHint: "开启 [姓名] | 关闭",
      context: "agent",
      async onSubmit({ args, agent, rpc }) {
        const [verb = "", ...rest] = args.trim().split(/\s+/);
        const enabled = !/^(关闭|off|disable|停)/i.test(verb);
        const res = await rpc(dmSetAgent, { agentId: agent.id, enabled, who: rest.join(" ") || (enabled && verb && !/^(开启|on|enable|开)/i.test(verb) ? verb : undefined) });
        if (!res.ok) throw new Error(res.message);
      },
    }),
    client.addCommandCenterItem({
      id: "open-bots",
      title: "打开 ai-bot",
      icon: "Bot",
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: "bots" });
      },
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
