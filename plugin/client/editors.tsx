import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  AUDIENCE_LABEL,
  CAPABILITIES,
  ROLE_TEMPLATES,
  roleFromTemplate,
  type Access,
  type Audience,
  type Capability,
  type Role,
  type Route,
} from "../shared/model";
import { checkDirectory, listProviders } from "../shared/rpc";
import { Field, Notice, Segmented, Toggle, useStyles } from "./ui";

/** Template cards. Nothing is preselected: the user decides what the bot is. */
export function TemplatePicker({ value, onPick }: { value: string | null; onPick: (key: string) => void }) {
  const s = useStyles();
  return (
    <View style={s.wrap}>
      {Object.entries(ROLE_TEMPLATES).map(([key, t]) => {
        const on = value === key;
        return (
          <Pressable
            key={key}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => onPick(key)}
            style={{
              width: s.compact ? "47%" : 200,
              borderWidth: 1,
              borderColor: on ? s.c.accent : s.c.border,
              backgroundColor: s.c.surface1,
              borderRadius: 10,
              padding: 12,
              gap: 4,
            }}
          >
            <View style={s.row}>
              <Icon name={t.icon} size={15} color={on ? s.c.accent : s.c.foreground} />
              <Text style={s.h2}>{t.label}</Text>
            </View>
            <Text style={s.muted}>{t.desc}</Text>
            <Text style={[s.muted, { fontSize: 11 }]}>{t.role.capabilities.map((c) => CAPABILITIES[c].label).join(" · ") || "自定义"}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function RoleEditor({ role, onChange, botName }: { role: Role; onChange: (r: Role) => void; botName: string }) {
  const s = useStyles();
  const set = (patch: Partial<Role>) => onChange({ ...role, ...patch });
  const toggleCap = (c: Capability) =>
    set({ capabilities: role.capabilities.includes(c) ? role.capabilities.filter((x) => x !== c) : [...role.capabilities, c] });
  const pending = role.capabilities.filter((c) => !CAPABILITIES[c].ready);
  return (
    <View style={{ flexDirection: s.compact ? "column" : "row", gap: 16 }}>
      <View style={{ flex: 1, gap: 12 }}>
        <Field label="一句话介绍（同事看到的）" value={role.intro} onChange={(intro) => set({ intro })} placeholder="例如：金运项目研发助手，可以查代码、跑测试" />
        <Field label="角色说明（交给 Agent 的提示）" value={role.instructions} onChange={(instructions) => set({ instructions })} multiline placeholder="身份、口吻、边界，例如：只回答金运项目相关的问题" />
        <View style={{ gap: 4 }}>
          <Text style={s.label}>能力（都不选就只能介绍自己）</Text>
          {(Object.keys(CAPABILITIES) as Capability[]).map((c) => {
            const cap = CAPABILITIES[c];
            return (
              <Toggle
                key={c}
                value={role.capabilities.includes(c)}
                onChange={() => toggleCap(c)}
                label={`${cap.label}${cap.ready ? "" : "（即将支持）"}`}
                desc={`${cap.desc} · 飞书权限：${cap.scopes}`}
              />
            );
          })}
        </View>
        {pending.length ? <Notice tone="warning">{`「${pending.map((c) => CAPABILITIES[c].label).join("、")}」还在开发中。现在勾选只会写进介绍，同事在聊天里使用时会被告知暂不可用。`}</Notice> : null}
        <Toggle value={role.confirmWrites} onChange={(confirmWrites) => set({ confirmWrites })} label="写操作前先确认" desc="改文件、提交代码、对外发消息等，先说明要做什么，等对方回复「确认」" />
        <Field label="欢迎语（首次私聊时发送，企业微信）" value={role.welcome} onChange={(welcome) => set({ welcome })} multiline />
      </View>
      <View style={{ width: s.compact ? undefined : 240, gap: 6 }}>
        <Text style={s.label}>同事看到的样子</Text>
        <View style={[s.card, { gap: 4 }]}>
          <Text style={s.h2}>{botName || "新 Bot"}</Text>
          <Text style={s.body}>{role.intro || "（填写一句话介绍）"}</Text>
          <Text style={s.muted}>我能做：{role.capabilities.filter((c) => CAPABILITIES[c].ready).map((c) => CAPABILITIES[c].label).join("、") || "暂无"}</Text>
          <Text style={s.muted}>发 /help 查看用法</Text>
        </View>
      </View>
    </View>
  );
}

export function useProviders() {
  const list = useRpc(listProviders);
  return useQuery({ queryKey: ["ai-bot", "providers"], queryFn: () => list({}), staleTime: 60_000 });
}

export function RouteEditor({ route, onChange }: { route: Route; onChange: (r: Route) => void }) {
  const s = useStyles();
  const providers = useProviders();
  const check = useRpc(checkDirectory);
  const dir = useQuery({
    queryKey: ["ai-bot", "dir", route.cwd],
    queryFn: () => check({ path: route.cwd }),
    enabled: route.cwd.trim().length > 0,
  });
  const models = providers.data?.models ?? [];
  const providerIds = [...new Set(models.map((m) => m.value.split("/")[0]!))];
  const current = route.provider.split("/")[0] || providerIds[0] || "";
  const pickProvider = (p: string) => {
    const first = models.find((m) => m.value.startsWith(`${p}/`) && m.isDefault) ?? models.find((m) => m.value.startsWith(`${p}/`));
    if (first) onChange({ ...route, provider: first.value });
  };
  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <Text style={s.label}>消息交给谁</Text>
        <Segmented
          value={route.mode}
          onChange={(mode) => onChange({ ...route, mode })}
          options={[
            { value: "fixed", label: "一个专用 Agent" },
            { value: "per_chat", label: "每个会话一个 Agent" },
          ]}
        />
        <Text style={s.muted}>
          {route.mode === "fixed"
            ? "所有私聊和群的消息都交给同一个 Agent，由插件新建，不会接管你已有的会话。"
            : "每个群、每个私聊第一次发消息时新建一个 Agent，各自保留上下文；聊天里发 /new 可以重开。"}
        </Text>
      </View>
      <Field
        label="工作目录（Agent 在这里工作）"
        value={route.cwd}
        onChange={(cwd) => onChange({ ...route, cwd })}
        placeholder="~/workspace/my-project"
        hint={route.cwd.trim() ? (dir.data ? (dir.data.exists ? `✓ ${dir.data.resolved}` : `目录不存在：${dir.data.resolved}`) : "检查中…") : undefined}
      />
      <View style={{ gap: 4 }}>
        <Text style={s.label}>Agent 模型</Text>
        {providers.isLoading ? <Text style={s.muted}>读取可用模型…</Text> : null}
        {providerIds.length > 1 ? (
          <Segmented value={current} onChange={pickProvider} options={providerIds.map((p) => ({ value: p, label: models.find((m) => m.value.startsWith(`${p}/`))?.label.split(" · ")[0] ?? p }))} />
        ) : null}
        <View style={s.wrap}>
          {models.filter((m) => m.value.startsWith(`${current}/`)).map((m) => {
            const on = m.value === route.provider;
            return (
              <Pressable
                key={m.value}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => onChange({ ...route, provider: m.value })}
                style={{ borderWidth: 1, borderColor: on ? s.c.accent : s.c.border, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 }}
              >
                <Text style={{ color: on ? s.c.accent : s.c.foreground, fontSize: 12 }}>{m.label.split(" · ").slice(1).join(" · ") || m.label}</Text>
              </Pressable>
            );
          })}
        </View>
        {!providers.isLoading && models.length === 0 ? (
          <Field label="手动填写（provider/model）" value={route.provider} onChange={(provider) => onChange({ ...route, provider })} placeholder="claude/opus" />
        ) : null}
      </View>
    </View>
  );
}

export function AccessEditor({ access, onChange, ownerClaimed }: { access: Access; onChange: (a: Access) => void; ownerClaimed: boolean }) {
  const s = useStyles();
  const set = (patch: Partial<Access>) => onChange({ ...access, ...patch });
  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <Text style={s.label}>谁能使用</Text>
        <Segmented<Audience>
          value={access.audience}
          onChange={(audience) => set({ audience })}
          options={(Object.keys(AUDIENCE_LABEL) as Audience[]).map((a) => ({ value: a, label: AUDIENCE_LABEL[a] }))}
        />
        {access.audience === "owner" && !ownerClaimed ? (
          <Text style={s.muted}>扫码创建的机器人会自动认出你；手填凭据的，创建后在私聊里给机器人发「认领 认领码」即可。</Text>
        ) : null}
        {access.audience === "people" ? (
          <ListEditor label="允许的人（飞书 open_id 或企业微信 userid）" items={access.people} onChange={(people) => set({ people })} />
        ) : null}
        {access.audience === "chats" ? <ListEditor label="允许的群（chat_id）" items={access.chats} onChange={(chats) => set({ chats })} /> : null}
        {access.audience === "people" || access.audience === "chats" ? <Text style={s.muted}>本人始终可以使用。会话页里也能从最近会话中直接加入。</Text> : null}
      </View>
      <Toggle value={access.requireMention} onChange={(requireMention) => set({ requireMention })} label="群里必须 @ 机器人才回复" />
      <Field label="每个会话每分钟最多处理" value={String(access.perMinute)} onChange={(v) => set({ perMinute: Math.max(1, Math.min(120, Number(v.replace(/\D/g, "")) || 1)) })} />
      <Field label="没有权限时回复（留空则不回复）" value={access.denyReply} onChange={(denyReply) => set({ denyReply })} placeholder="抱歉，你没有使用这个机器人的权限" />
    </View>
  );
}

function ListEditor({ label, items, onChange }: { label: string; items: { id: string; name: string }[]; onChange: (v: { id: string; name: string }[]) => void }) {
  const s = useStyles();
  // Keep the raw text locally so typing spaces and blank lines is not normalized away mid-edit.
  const [text, setText] = useState(() => items.map((i) => (i.name && i.name !== i.id ? `${i.id} ${i.name}` : i.id)).join("\n"));
  return (
    <Field
      label={label}
      value={text}
      multiline
      placeholder="每行一个，可以在 ID 后面空格写名字"
      onChange={(v) => {
        setText(v);
        onChange(
          v
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
              const [id, ...rest] = line.split(/\s+/);
              return { id: id!, name: rest.join(" ") || id! };
            }),
        );
      }}
      hint={s.compact ? undefined : `${items.length} 项`}
    />
  );
}

export { roleFromTemplate };
