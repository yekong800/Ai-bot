import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { AUDIENCE_LABEL, CAPABILITIES, CHANNELS, ROLE_TEMPLATES, type Access, type BotView, type Role, type Route } from "../shared/model";
import { buddyChat, checkBotHealth, getBot, listBots, reconnectBot, removeBot, replaceCredentials, resetChat, setBotEnabled, updateBot } from "../shared/rpc";
import { AccessEditor, RoleEditor, RouteEditor } from "./editors";
import { DmModule } from "./dm";
import { Btn, ChannelMark, Field, Notice, PermissionFix, Section, Segmented, StateBadge, Toggle, UiContext, clock, stateTone, timeAgo, useStyles, useUi } from "./ui";
import { VersionChip, VersionPanel } from "./version";
import { Wizard, type AddSource } from "./wizard";

export function BotsScreen({ theme, layout, navigation }: PluginScreenProps) {
  const openAgent = navigation ? (agentId: string) => navigation.openAgent({ agentId }) : undefined;
  return (
    <UiContext.Provider value={{ theme, compact: layout.compact, openAgent }}>
      <Shell />
    </UiContext.Provider>
  );
}

function useBots() {
  const list = useRpc(listBots);
  return useQuery({ queryKey: ["ai-bot", "list"], queryFn: () => list({}), refetchInterval: 5000 });
}

type Module = "bot" | "dm" | "version";

/** Mapping key of a bot's own Buddy chat (server/policy.ts BUDDY_KEY). */
const BUDDY_CHAT = "buddy";

/** Two modules: Bot (robots that listen and answer) and 私信 (direct messages sent as you); the version pill opens 版本与更新. */
function Shell() {
  const s = useStyles();
  const [module, setModule] = useState<Module>("bot");
  const [back, setBack] = useState<Exclude<Module, "version">>("bot");
  return (
    <View style={s.screen}>
      <View style={[s.row, { paddingHorizontal: s.compact ? 12 : 20, paddingVertical: 10, borderBottomWidth: 1, borderColor: s.c.border }]}>
        <Text style={[s.title, { marginRight: 8 }]}>ai-bot</Text>
        <Segmented<Module>
          value={module}
          onChange={setModule}
          options={[
            { value: "bot", label: "Bot" },
            { value: "dm", label: "私信" },
          ]}
        />
        <View style={{ flex: 1 }} />
        <VersionChip
          active={module === "version"}
          onPress={() => {
            if (module === "version") return setModule(back);
            setBack(module);
            setModule("version");
          }}
        />
      </View>
      <View style={{ flex: 1 }}>{module === "bot" ? <Main /> : module === "dm" ? <DmModule /> : <VersionPanel onBack={() => setModule(back)} />}</View>
    </View>
  );
}

function Main() {
  const s = useStyles();
  const bots = useBots();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState<AddSource | null>(null);

  if (adding)
    return (
      <Wizard
        source={adding}
        onSourceChange={setAdding}
        lastOwner={bots.data?.lastOwner ?? null}
        onClose={() => setAdding(null)}
        onCreated={(id) => {
          setAdding(null);
          setSelected(id);
          void qc.invalidateQueries({ queryKey: ["ai-bot"] });
        }}
      />
    );

  const list = bots.data?.bots ?? [];
  const bad = list.filter((b) => b.status.state === "failed" || b.status.state === "reconnecting").length;
  const showList = !s.compact || !selected;
  const showDetail = selected !== null;

  return (
    <View style={[s.screen, { flexDirection: "row" }]}>
      {showList ? (
        <ScrollView
          style={s.compact ? { flex: 1 } : { flexGrow: showDetail ? 0 : 1, flexShrink: 1, flexBasis: showDetail ? 560 : undefined }}
          contentContainerStyle={[s.page, { padding: s.compact ? 12 : 20, gap: 12 }]}
        >
          <View style={s.row}>
            <Text style={s.h2}>Bot</Text>
            {list.length ? <Text style={s.muted}>{`${list.length} 个${bad ? ` · ${bad} 个异常` : ""}`}</Text> : null}
            <Btn label="创建 Bot" kind="primary" icon="Plus" small onPress={() => setAdding("new")} />
            <Btn label="添加已有 Bot" icon="Link" small onPress={() => setAdding("existing")} />
          </View>
          {bots.error ? <Notice tone="danger">{(bots.error as Error).message}</Notice> : null}
          {bots.isLoading ? <Text style={s.muted}>加载中…</Text> : null}
          {!bots.isLoading && list.length === 0 ? (
            <View style={[s.card, { alignItems: "center", paddingVertical: 40, gap: 10 }]}>
              <Text style={s.h2}>把飞书、企业微信的机器人接到 Paseo Agent</Text>
              <Text style={[s.muted, { textAlign: "center" }]}>机器人做什么由你决定：研发助手、文档答疑、会议日程……{"\n"}在手机上私聊或 @ 它，Agent 的回复自动回到聊天里，不需要公网地址。</Text>
              <View style={s.wrap}>
                <Btn label="创建 Bot" kind="primary" icon="Plus" onPress={() => setAdding("new")} />
                <Btn label="添加已有 Bot" icon="Link" onPress={() => setAdding("existing")} />
              </View>
              <Text style={[s.muted, { textAlign: "center" }]}>还没有机器人：创建（飞书扫码即建好）。已经在开放平台建好、配好权限的：添加已有，填 App ID / Secret。</Text>
            </View>
          ) : null}
          {list.map((b) => (
            <BotCard key={b.id} bot={b} active={b.id === selected} onPress={() => setSelected(b.id)} />
          ))}
          {list.length ? <Text style={s.muted}>机器人运行在这台电脑的 Paseo 上，电脑睡眠或关机时不在线。</Text> : null}
        </ScrollView>
      ) : null}
      {showDetail ? (
        <View style={{ width: s.compact ? undefined : 520, flex: s.compact ? 1 : undefined, borderLeftWidth: s.compact ? 0 : 1, borderColor: s.c.border, backgroundColor: s.c.surface0 }}>
          <Detail id={selected!} onBack={() => setSelected(null)} />
        </View>
      ) : null}
    </View>
  );
}

function BotCard({ bot, active, onPress }: { bot: BotView; active: boolean; onPress: () => void }) {
  const s = useStyles();
  const noPerm = bot.status.health ? !bot.status.health.ok : false;
  const failing = bot.status.state === "failed" || bot.status.state === "reconnecting" || noPerm;
  const tpl = ROLE_TEMPLATES[bot.role.template];
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={[s.card, { borderColor: active ? s.c.accent : s.c.border, borderLeftWidth: failing ? 3 : 1, borderLeftColor: failing ? s.c.statusDanger : active ? s.c.accent : s.c.border }]}
    >
      <View style={s.row}>
        <ChannelMark channel={bot.channel} />
        <View style={{ flex: 1 }}>
          <Text style={s.h2}>{bot.name}</Text>
          <Text style={s.muted}>
            {tpl?.label ?? "自定义"} · {CHANNELS[bot.channel].label} · {bot.owner}
          </Text>
        </View>
        <StateBadge state={bot.status.state} retries={bot.status.retries} />
      </View>
      {bot.role.intro ? <Text style={s.body}>{bot.role.intro}</Text> : null}
      {failing && bot.status.lastError && bot.status.state !== "connected" ? <Text style={{ color: s.c.statusDanger, fontSize: 12 }}>⚠ {bot.status.lastError}</Text> : null}
      {noPerm ? <Text style={{ color: s.c.statusDanger, fontSize: 12 }}>⚠ 缺少权限：{bot.status.health!.missing.join("、")}（收不到 / 发不出消息）</Text> : null}
      <View style={s.row}>
        <Text style={[s.muted, { flex: 1 }]}>
          {bot.route.mode === "fixed" ? "一个专用 Agent" : "每个会话一个 Agent"} · {AUDIENCE_LABEL[bot.access.audience]}
          {bot.linkedDm ? ` · 私信：${bot.linkedDm}` : ""}
        </Text>
        <Text style={s.muted}>
          今日 {bot.stats.today} 条 · 最近 {timeAgo(bot.stats.lastAt)}
        </Text>
      </View>
    </Pressable>
  );
}

const TABS = ["概览", "角色", "路由", "权限", "会话", "日志", "设置"] as const;
type Tab = (typeof TABS)[number];

function Detail({ id, onBack }: { id: string; onBack: () => void }) {
  const s = useStyles();
  const get = useRpc(getBot);
  const q = useQuery({ queryKey: ["ai-bot", "bot", id], queryFn: () => get({ id }), refetchInterval: 2500 });
  const [tab, setTab] = useState<Tab>("概览");
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["ai-bot"] });
  const enable = useRpc(setBotEnabled);
  const reconnect = useRpc(reconnectBot);
  const toggle = useMutation({ mutationFn: (enabled: boolean) => enable({ id, enabled }), onSettled: refresh });
  const retry = useMutation({ mutationFn: () => reconnect({ id }), onSettled: refresh });
  const { openAgent } = useUi();
  const openChat = useRpc(buddyChat);
  const chat = useMutation({
    mutationFn: () => openChat({ id }),
    onSuccess: ({ agentId }) => {
      openAgent?.(agentId);
      void refresh();
    },
  });

  if (q.error) return <Notice tone="danger">{(q.error as Error).message}</Notice>;
  if (!q.data) return <Text style={[s.muted, { padding: 20 }]}>加载中…</Text>;
  const { bot, chats, logs } = q.data;

  return (
    <View style={{ flex: 1 }}>
      <View style={{ padding: s.compact ? 12 : 16, gap: 10, borderBottomWidth: 1, borderColor: s.c.border }}>
        <View style={s.row}>
          {s.compact ? <Btn label="返回" icon="ChevronLeft" small onPress={onBack} /> : null}
          <ChannelMark channel={bot.channel} />
          <View style={{ flexShrink: 1 }}>
            <Text style={s.h2}>{bot.name}</Text>
            <Text style={s.muted}>
              {ROLE_TEMPLATES[bot.role.template]?.label ?? "自定义"} · {CHANNELS[bot.channel].label}
            </Text>
          </View>
          <StateBadge state={bot.status.state} retries={bot.status.retries} />
        </View>
        <View style={s.wrap}>
          {openAgent ? <Btn label="在 Buddy 中聊天" kind="primary" icon="MessageCircle" small busy={chat.isPending} onPress={() => chat.mutate()} /> : null}
          <Btn label={bot.enabled ? "停用" : "启用"} small busy={toggle.isPending} onPress={() => toggle.mutate(!bot.enabled)} />
          {bot.enabled ? <Btn label="重连" small busy={retry.isPending} onPress={() => retry.mutate()} /> : null}
          {!s.compact ? <Btn label="关闭" small onPress={onBack} /> : null}
        </View>
        {chat.error ? <Notice tone="danger">{(chat.error as Error).message}</Notice> : null}
      </View>
      <ScrollView horizontal style={{ flexGrow: 0, borderBottomWidth: 1, borderColor: s.c.border }} contentContainerStyle={{ paddingHorizontal: 8 }}>
        {TABS.map((t) => (
          <Pressable key={t} accessibilityRole="tab" accessibilityState={{ selected: t === tab }} onPress={() => setTab(t)} style={{ paddingHorizontal: 10, paddingVertical: 10, borderBottomWidth: 2, borderColor: t === tab ? s.c.accent : "transparent" }}>
            <Text style={{ color: t === tab ? s.c.foreground : s.c.foregroundMuted, fontSize: 13 }}>{t}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <ScrollView contentContainerStyle={{ padding: s.compact ? 12 : 16, gap: 12 }}>
        {tab === "概览" ? <Overview bot={bot} logs={logs} /> : null}
        {tab === "角色" ? <RoleTab bot={bot} /> : null}
        {tab === "路由" ? <RouteTab bot={bot} /> : null}
        {tab === "权限" ? <AccessTab bot={bot} /> : null}
        {tab === "会话" ? <ChatsTab bot={bot} chats={chats} /> : null}
        {tab === "日志" ? <LogsTab logs={logs} /> : null}
        {tab === "设置" ? <SettingsTab bot={bot} onRemoved={onBack} /> : null}
      </ScrollView>
    </View>
  );
}

function Overview({ bot, logs }: { bot: BotView; logs: { id: string; at: string; chatName: string; senderName: string; text: string; status: string }[] }) {
  const s = useStyles();
  const st = bot.status;
  const check = useRpc(checkBotHealth);
  const qc = useQueryClient();
  const recheck = useMutation({ mutationFn: () => check({ id: bot.id }), onSettled: () => qc.invalidateQueries({ queryKey: ["ai-bot"] }) });
  const kpi = (label: string, value: string, color?: string) => (
    <View style={[s.card, { flex: 1, minWidth: 100, gap: 2 }]}>
      <Text style={{ color: color ?? s.c.foreground, fontSize: 18, fontWeight: "600", fontFamily: "Menlo" }}>{value}</Text>
      <Text style={s.muted}>{label}</Text>
    </View>
  );
  return (
    <>
      <Section title="连接">
        <View style={s.row}>
          <StateBadge state={st.state} retries={st.retries} />
          <Text style={s.muted}>{st.since ? `· ${timeAgo(st.since)}` : ""}</Text>
        </View>
        {st.platformName ? <Text style={s.muted}>平台上的名字：{st.platformName}</Text> : null}
        {st.lastError && st.state !== "connected" ? <Notice tone="danger">{st.lastError}</Notice> : null}
        {st.health && !st.health.ok ? (
          <PermissionFix missing={st.health.missing} fixUrl={st.health.fixUrl} onRecheck={() => recheck.mutate()} rechecking={recheck.isPending} />
        ) : null}
        {st.health?.versionChanged ? (
          <Notice tone="warning">{`飞书应用在 ${clock(st.health.versionChanged.at)} 被重新发布：${st.health.versionChanged.from} → ${st.health.versionChanged.to}。重新发布可能改动权限，请确认机器人还能正常收发。`}</Notice>
        ) : null}
        {st.health ? (
          <View style={s.row}>
            <Text style={[s.muted, { flexShrink: 1 }]}>
              {st.health.error ? `权限检查失败：${st.health.error}` : st.health.ok ? "权限检查：收发消息权限正常" : "权限检查：有缺失"}
              {st.health.version ? ` · 应用版本 ${st.health.version}` : ""} · {timeAgo(st.health.checkedAt)}检查
            </Text>
            {st.health.ok ? <Btn label="重新检查" small busy={recheck.isPending} onPress={() => recheck.mutate()} /> : null}
          </View>
        ) : null}
      </Section>
      {bot.claimCode && !bot.ownerPlatformId ? (
        <Notice tone="warning">{`还没有认领本人身份。在${CHANNELS[bot.channel].short}里私聊这个机器人，发送「认领 ${bot.claimCode}」。认领后「仅我」等权限才能认出你。`}</Notice>
      ) : null}
      {bot.channel === "feishu" ? (
        <Section title="私信">
          {bot.linkedDm ? (
            <Text style={s.body}>已关联「{bot.linkedDm}」的私信账号（同一个飞书账号）。在飞书里对这个 Bot 说"把 xx 发给 xxx"，会以 {bot.linkedDm} 本人身份发出；只有 {bot.linkedDm} 本人发消息时才会代发。</Text>
          ) : bot.ownerPlatformId ? (
            <Text style={s.muted}>未关联私信。到「私信 → 私信账号」用同一个飞书账号（{bot.ownerPlatformName || "Bot 的主人"}）扫码授权后自动关联。</Text>
          ) : (
            <Text style={s.muted}>Bot 还没有认领主人，无法关联私信。先完成认领。</Text>
          )}
        </Section>
      ) : null}
      <View style={s.wrap}>
        {kpi("今日收到", String(bot.stats.today))}
        {kpi("已回复", String(bot.stats.replied))}
        {kpi("失败", String(bot.stats.failed), bot.stats.failed ? s.c.statusDanger : undefined)}
        {kpi("平均耗时", bot.stats.avgMs === null ? "—" : `${(bot.stats.avgMs / 1000).toFixed(1)}s`)}
      </View>
      <Section title="最近消息">
        {logs.length === 0 ? <Text style={s.muted}>还没有消息。去{CHANNELS[bot.channel].short}里私聊它试试。</Text> : null}
        {logs.slice(0, 5).map((l) => (
          <View key={l.id} style={s.row}>
            <Text style={[s.muted, { width: 72 }]}>{clock(l.at)}</Text>
            <Text style={[s.body, { flex: 1 }]} numberOfLines={1}>
              {l.senderName ? `${l.senderName}：` : ""}
              {l.text}
            </Text>
            <LogStatus status={l.status} />
          </View>
        ))}
      </Section>
    </>
  );
}

const LOG_LABEL: Record<string, string> = { pending: "处理中", replied: "已回复", denied: "已拒绝", failed: "失败", command: "命令", ignored: "未处理" };

function LogStatus({ status }: { status: string }) {
  const s = useStyles();
  const color = status === "replied" ? s.c.statusSuccess : status === "failed" ? s.c.statusDanger : status === "pending" ? s.c.statusWarning : s.c.foregroundMuted;
  return <Text style={{ color, fontSize: 12 }}>{LOG_LABEL[status] ?? status}</Text>;
}

function useSave(id: string) {
  const update = useRpc(updateBot);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: { name?: string; owner?: string; role?: Role; route?: Route; access?: Access }) => update({ id, patch }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ai-bot"] }),
  });
}

function SaveBar({ dirty, save, onSave }: { dirty: boolean; save: ReturnType<typeof useSave>; onSave: () => void }) {
  const s = useStyles();
  return (
    <View style={s.row}>
      <Btn label="保存" kind="primary" disabled={!dirty} busy={save.isPending} onPress={onSave} />
      {save.isSuccess && !dirty ? <Text style={s.muted}>已保存，下一条消息起生效</Text> : null}
      {save.error ? <Text style={{ color: s.c.statusDanger, fontSize: 12, flex: 1 }}>{(save.error as Error).message}</Text> : null}
    </View>
  );
}

function RoleTab({ bot }: { bot: BotView }) {
  const [role, setRole] = useState(bot.role);
  const save = useSave(bot.id);
  useEffect(() => setRole(bot.role), [bot.id]);
  const dirty = JSON.stringify(role) !== JSON.stringify(bot.role);
  return (
    <>
      <RoleEditor role={role} onChange={setRole} botName={bot.name} />
      <Notice tone="info">已有会话的 Agent 保留创建时的角色说明；新的会话（或发 /new 后）使用新设置。</Notice>
      <SaveBar dirty={dirty} save={save} onSave={() => save.mutate({ role })} />
    </>
  );
}

function RouteTab({ bot }: { bot: BotView }) {
  const [route, setRoute] = useState(bot.route);
  const save = useSave(bot.id);
  useEffect(() => setRoute(bot.route), [bot.id]);
  const dirty = JSON.stringify(route) !== JSON.stringify(bot.route);
  return (
    <>
      <RouteEditor route={route} onChange={setRoute} />
      <SaveBar dirty={dirty} save={save} onSave={() => save.mutate({ route })} />
    </>
  );
}

function AccessTab({ bot }: { bot: BotView }) {
  const s = useStyles();
  const [access, setAccess] = useState(bot.access);
  const save = useSave(bot.id);
  useEffect(() => setAccess(bot.access), [bot.id]);
  const dirty = JSON.stringify(access) !== JSON.stringify(bot.access);
  return (
    <>
      <Section title="本人身份">
        {bot.ownerPlatformId ? (
          <Text style={s.body}>已认领：{bot.ownerPlatformName || bot.ownerPlatformId}</Text>
        ) : (
          <Text style={s.body}>未认领。私聊机器人发送「认领 {bot.claimCode}」。</Text>
        )}
      </Section>
      <AccessEditor access={access} onChange={setAccess} ownerClaimed={Boolean(bot.ownerPlatformId)} />
      <SaveBar dirty={dirty} save={save} onSave={() => save.mutate({ access })} />
    </>
  );
}

function ChatsTab({ bot, chats }: { bot: BotView; chats: { chatKey: string; chatId: string; chatName: string; chatType: string; agentId: string | null; lastActive: string; count: number }[] }) {
  const s = useStyles();
  const reset = useRpc(resetChat);
  const save = useSave(bot.id);
  const qc = useQueryClient();
  const rebuild = useMutation({ mutationFn: (chatKey: string) => reset({ id: bot.id, chatKey }), onSettled: () => qc.invalidateQueries({ queryKey: ["ai-bot"] }) });
  const { openAgent } = useUi();
  const allowChat = (c: { chatId: string; chatName: string }) =>
    save.mutate({ access: { ...bot.access, chats: [...bot.access.chats.filter((x) => x.id !== c.chatId), { id: c.chatId, name: c.chatName }] } });
  if (chats.length === 0) return <Text style={s.muted}>还没有会话。有人给机器人发消息后，这里会列出每个会话和它的 Agent。</Text>;
  return (
    <>
      {chats.map((c) => (
        <View key={c.chatKey} style={s.card}>
          <View style={s.row}>
            <Text style={[s.h2, { flex: 1 }]}>{c.chatName}</Text>
            <Text style={s.muted}>{timeAgo(c.lastActive)}</Text>
          </View>
          <Text style={s.muted}>
            {c.chatKey === BUDDY_CHAT
              ? `在 Buddy 里和这个 Bot 对话，不经过${CHANNELS[bot.channel].label}，与平台上的对话互不影响 · ${c.agentId ? `Agent ${c.agentId.slice(0, 8)}` : "下次点「在 Buddy 中聊天」时新建"}`
              : `${c.count} 条消息 · ${c.agentId ? `Agent ${c.agentId.slice(0, 8)}` : "下一条消息时新建 Agent"}`}
          </Text>
          <View style={s.wrap}>
            {c.chatKey === BUDDY_CHAT && c.agentId && openAgent ? <Btn label="在 Buddy 中打开" small onPress={() => openAgent(c.agentId!)} /> : null}
            {c.agentId ? <Btn label="重建 Agent" small busy={rebuild.isPending} onPress={() => rebuild.mutate(c.chatKey)} /> : null}
            {c.chatType === "group" && bot.access.audience === "chats" && !bot.access.chats.some((x) => x.id === c.chatId) ? (
              <Btn label="允许这个群" small onPress={() => allowChat(c)} />
            ) : null}
          </View>
        </View>
      ))}
      <Text style={s.muted}>重建会归档旧 Agent，下一条消息开始新的对话。在 Paseo 里也能直接打开这些 Agent 查看完整过程。</Text>
    </>
  );
}

function LogsTab({ logs }: { logs: { id: string; at: string; chatName: string; senderName: string; text: string; status: string; ms: number | null; steps: string[]; error: string | null }[] }) {
  const s = useStyles();
  const [filter, setFilter] = useState<string>("all");
  const [open, setOpen] = useState<string | null>(null);
  const shown = logs.filter((l) => filter === "all" || l.status === filter);
  return (
    <>
      <View style={s.wrap}>
        {[
          ["all", "全部"],
          ["replied", "已回复"],
          ["failed", "失败"],
          ["denied", "已拒绝"],
        ].map(([v, label]) => (
          <Btn key={v} label={label!} small kind={filter === v ? "primary" : "plain"} onPress={() => setFilter(v!)} />
        ))}
      </View>
      {shown.length === 0 ? <Text style={s.muted}>没有记录。日志保留最近 7 天、最多 1000 条。</Text> : null}
      {shown.map((l) => (
        <Pressable key={l.id} onPress={() => setOpen(open === l.id ? null : l.id)} style={[s.card, { gap: 4 }]}>
          <View style={s.row}>
            <Text style={[s.muted, { width: 72 }]}>{clock(l.at)}</Text>
            <Text style={[s.muted, { flex: 1 }]} numberOfLines={1}>
              {l.chatName}
              {l.senderName ? ` · ${l.senderName}` : ""}
            </Text>
            <LogStatus status={l.status} />
            <Text style={s.muted}>{l.ms !== null ? `${(l.ms / 1000).toFixed(1)}s` : ""}</Text>
          </View>
          <Text style={s.body} numberOfLines={open === l.id ? undefined : 2}>
            {l.text}
          </Text>
          {open === l.id ? (
            <View style={{ borderLeftWidth: 2, borderColor: s.c.border, paddingLeft: 10, gap: 2 }}>
              {l.steps.map((step, i) => (
                <Text key={i} style={s.muted}>
                  {step}
                </Text>
              ))}
              {l.error ? <Text style={{ color: s.c.statusDanger, fontSize: 12 }}>{l.error}</Text> : null}
            </View>
          ) : null}
        </Pressable>
      ))}
    </>
  );
}

function SettingsTab({ bot, onRemoved }: { bot: BotView; onRemoved: () => void }) {
  const s = useStyles();
  const save = useSave(bot.id);
  const feishu = bot.channel === "feishu";
  const [name, setName] = useState(bot.name);
  const [owner, setOwner] = useState(bot.owner);
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [replacing, setReplacing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState("");
  const [archive, setArchive] = useState(true);
  const replace = useRpc(replaceCredentials);
  const remove = useRpc(removeBot);
  const qc = useQueryClient();
  const doReplace = useMutation({ mutationFn: () => replace({ id: bot.id, credentials: creds }), onSuccess: () => { setReplacing(false); setCreds({}); void qc.invalidateQueries({ queryKey: ["ai-bot"] }); } });
  const doRemove = useMutation({ mutationFn: () => remove({ id: bot.id, archiveAgents: archive }), onSuccess: () => { onRemoved(); void qc.invalidateQueries({ queryKey: ["ai-bot"] }); } });
  return (
    <>
      {feishu ? (
        <View style={{ gap: 2 }}>
          <Text style={s.label}>名称</Text>
          <Text style={s.body}>{bot.name}</Text>
          <Text style={s.muted}>取自飞书应用名称，与飞书里显示的一致。要改名，请在飞书开放平台修改应用名称并发布版本，这里会自动同步。</Text>
        </View>
      ) : (
        <Field label="名称" value={name} onChange={setName} hint="企业微信不提供机器人名称，请与企业微信后台里的名称保持一致。" />
      )}
      <Field label="归属人" value={owner} onChange={setOwner} />
      <Btn
        label="保存"
        kind="primary"
        disabled={(feishu || name === bot.name) && owner === bot.owner}
        busy={save.isPending}
        onPress={() => save.mutate(feishu ? { owner } : { name, owner })}
      />
      <Section
        title="凭据"
        right={
          !replacing ? <Btn label="手填替换" small onPress={() => setReplacing(true)} /> : null
        }
      >
        <Text style={s.body}>
          {CHANNELS[bot.channel].credFields[0]!.label}：{bot.credHint}
        </Text>
        <Text style={s.muted}>密钥只保存在这台电脑上，不会显示原文。</Text>
        {replacing ? (
          <View style={{ gap: 8 }}>
            {CHANNELS[bot.channel].credFields.map((f) => (
              <Field key={f.key} label={f.label} value={creds[f.key] ?? ""} secret={f.secret} onChange={(v) => setCreds({ ...creds, [f.key]: v })} />
            ))}
            <View style={s.row}>
              <Btn label="测试并替换" kind="primary" busy={doReplace.isPending} onPress={() => doReplace.mutate()} />
              <Btn label="取消" onPress={() => setReplacing(false)} />
            </View>
            {doReplace.error ? <Notice tone="danger">{(doReplace.error as Error).message}</Notice> : null}
          </View>
        ) : null}
      </Section>
      <Section title="删除 Bot">
        <Text style={s.muted}>断开连接，删除配置、凭据和日志。</Text>
        <Toggle value={archive} onChange={setArchive} label="同时归档这个 Bot 创建的 Agent" />
        <Field label={`输入「${bot.name}」确认`} value={confirmDelete} onChange={setConfirmDelete} />
        <Btn label="删除" kind="danger" disabled={confirmDelete !== bot.name} busy={doRemove.isPending} onPress={() => doRemove.mutate()} />
        {doRemove.error ? <Notice tone="danger">{(doRemove.error as Error).message}</Notice> : null}
      </Section>
      <Text style={s.muted}>
        能力：{bot.role.capabilities.map((c) => CAPABILITIES[c].label).join("、") || "无"} · 状态色 <Text style={{ color: stateTone(bot.status.state, s.c) }}>●</Text>
      </Text>
    </>
  );
}
