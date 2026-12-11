import { useRpc } from "@getpaseo/plugin/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import {
  AUDIENCE_LABEL,
  CAPABILITIES,
  CHANNELS,
  ROLE_TEMPLATES,
  defaultAccess,
  roleFromTemplate,
  type Access,
  type Channel,
  type Role,
  type Route,
} from "../shared/model";
import { beginScan, createBot, pollScan, rescanBot, testCredentials } from "../shared/rpc";
import { AccessEditor, RoleEditor, RouteEditor, TemplatePicker, useProviders } from "./editors";
import { Btn, ChannelMark, Field, Notice, PermissionFix, QrCode, ReuseRestore, Segmented, Section, useStyles } from "./ui";

const STEPS = ["用途", "渠道", "凭据", "路由", "权限", "确认"];

export function Wizard({ lastOwner, onClose, onCreated }: { lastOwner: string | null; onClose: () => void; onCreated: (id: string) => void }) {
  const s = useStyles();
  const [step, setStep] = useState(0);
  const [template, setTemplate] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>(roleFromTemplate("blank"));
  const [channel, setChannel] = useState<Channel | null>(null);
  const [credMode, setCredMode] = useState<"scan" | "manual">("scan");
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [scanId, setScanId] = useState<string | null>(null);
  const [tested, setTested] = useState<{ ok: boolean; platformName: string | null; error: string | null; warning: string | null } | null>(null);
  const [route, setRoute] = useState<Route>({ mode: "fixed", cwd: "", provider: "" });
  const [access, setAccess] = useState<Access>(defaultAccess("owner"));
  const [owner, setOwner] = useState(lastOwner ?? "");
  const providers = useProviders();

  useEffect(() => {
    if (route.provider || !providers.data?.models.length) return;
    const models = providers.data.models;
    // Prefer a plain Claude Code Opus model; fall back to the daemon's default.
    const def = models.find((m) => /^claude\/claude-opus/.test(m.value)) ?? models.find((m) => m.isDefault) ?? models[0]!;
    setRoute((r) => ({ ...r, provider: def.value }));
  }, [providers.data, route.provider]);

  const pickTemplate = (key: string) => {
    const t = ROLE_TEMPLATES[key]!;
    setTemplate(key);
    setRole(roleFromTemplate(key));
    setRoute((r) => ({ ...r, mode: t.routeMode }));
    setAccess(defaultAccess(t.audience));
    if (!name || Object.values(ROLE_TEMPLATES).some((x) => x.label === name)) setName(key === "blank" ? "" : t.label);
  };

  const scanned = credMode === "scan" && channel === "feishu";
  const credsOk = scanned ? scanId !== null : tested?.ok === true;
  const canNext = [template !== null && name.trim().length > 0, channel !== null, credsOk, route.cwd.trim() !== "" && route.provider.includes("/"), true, owner.trim() !== ""][step];

  const create = useRpc(createBot);
  const submit = useMutation({
    mutationFn: () =>
      create({
        draft: {
          name: name.trim(),
          owner: owner.trim(),
          channel: channel!,
          credentials: scanned ? {} : creds,
          scanSessionId: scanned ? (scanId ?? undefined) : undefined,
          role,
          route,
          access,
        },
      }),
    onSuccess: (res) => onCreated(res.id),
  });

  return (
    <View style={s.screen}>
      <View style={[s.row, { padding: s.compact ? 12 : 20, borderBottomWidth: 1, borderColor: s.c.border }]}>
        <Text style={s.title}>添加 Bot</Text>
        <Text style={s.muted}>
          {step + 1}/{STEPS.length} {STEPS[step]}
        </Text>
        <Btn label="取消" onPress={onClose} small />
      </View>
      {!s.compact ? (
        <View style={[s.row, s.page, { paddingHorizontal: 20, paddingTop: 12 }]}>
          {STEPS.map((label, i) => (
            <View key={label} style={{ flex: 1, borderTopWidth: 3, borderColor: i <= step ? s.c.accent : s.c.border, paddingTop: 6 }}>
              <Text style={{ color: i <= step ? s.c.foreground : s.c.foregroundMuted, fontSize: 12 }}>
                {i + 1} {label}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      <ScrollView contentContainerStyle={[s.page, { padding: s.compact ? 12 : 20, gap: 14 }]}>
        {step === 0 ? (
          <>
            <Text style={s.body}>这个 Bot 用来做什么？由你决定。模板只是预先填好，选完每一项都能改。</Text>
            <TemplatePicker value={template} onPick={pickTemplate} />
            {template ? (
              <>
                <Field label="名称" value={name} onChange={setName} placeholder="给 Bot 起个名字" />
                <RoleEditor role={role} onChange={setRole} botName={name} />
              </>
            ) : null}
          </>
        ) : null}

        {step === 1 ? (
          <View style={s.wrap}>
            {(Object.keys(CHANNELS) as Channel[]).map((ch) => (
              <Section key={ch} title={CHANNELS[ch].label} right={<ChannelMark channel={ch} />}>
                <Text style={s.muted}>
                  {ch === "feishu" ? "私聊或群里 @ 它。支持扫码新建或接入已有机器人，不用去开放平台手动建应用。" : "API 模式长连接，回复逐字显示。需要在企业微信管理后台创建智能机器人。"}
                </Text>
                <Btn
                  label={channel === ch ? "已选择" : "选择"}
                  kind={channel === ch ? "primary" : "plain"}
                  onPress={() => {
                    setChannel(ch);
                    setTested(null);
                    setCreds({});
                    setCredMode(ch === "feishu" ? "scan" : "manual");
                  }}
                />
              </Section>
            ))}
          </View>
        ) : null}

        {step === 2 && channel ? (
          <>
            {channel === "feishu" ? (
              <Segmented
                value={credMode}
                onChange={(m) => {
                  setCredMode(m);
                  setTested(null);
                }}
                options={[
                  { value: "scan", label: "扫码（新建或选已有，推荐）" },
                  { value: "manual", label: "手填凭据" },
                ]}
              />
            ) : null}
            {scanned ? (
              <ScanPanel
                onAttached={onCreated}
                done={scanId}
                onDone={(id, botName) => {
                  setScanId(id);
                  if (botName && !name) setName(botName);
                }}
              />
            ) : (
              <ManualCreds channel={channel} creds={creds} setCreds={(c) => { setCreds(c); setTested(null); }} tested={tested} setTested={setTested} />
            )}
          </>
        ) : null}

        {step === 3 ? <RouteEditor route={route} onChange={setRoute} /> : null}
        {step === 4 ? <AccessEditor access={access} onChange={setAccess} ownerClaimed={scanned} /> : null}

        {step === 5 ? (
          <>
            <Field label="你的名字（这台电脑多人共用，用来标明 Bot 归属）" value={owner} onChange={setOwner} placeholder="例如：夜空" />
            <Section title="摘要">
              <Text style={s.body}>名称：{name}</Text>
              <Text style={s.body}>用途：{ROLE_TEMPLATES[template ?? "blank"]?.label}（{role.capabilities.map((c) => CAPABILITIES[c].label).join("、") || "未选能力"}）</Text>
              <Text style={s.body}>渠道：{channel ? CHANNELS[channel].label : ""}{scanned ? " · 扫码接入" : ""}</Text>
              <Text style={s.body}>路由：{route.mode === "fixed" ? "一个专用 Agent" : "每个会话一个 Agent"} · {route.cwd} · {route.provider}</Text>
              <Text style={s.body}>谁能使用：{AUDIENCE_LABEL[access.audience]}{access.requireMention ? " · 群里需 @" : ""}</Text>
            </Section>
            {submit.error ? <Notice tone="danger">{(submit.error as Error).message}</Notice> : null}
          </>
        ) : null}
      </ScrollView>
      <View style={[s.row, { padding: s.compact ? 12 : 16, paddingLeft: s.compact ? 12 : 20, borderTopWidth: 1, borderColor: s.c.border }]}>
        {step > 0 ? <Btn label="上一步" onPress={() => setStep(step - 1)} /> : null}
        {step < STEPS.length - 1 ? (
          <Btn label="下一步" kind="primary" disabled={!canNext} onPress={() => setStep(step + 1)} />
        ) : (
          <Btn label="创建并启用" kind="primary" disabled={!canNext} busy={submit.isPending} onPress={() => submit.mutate()} />
        )}
      </View>
    </View>
  );
}

function ManualCreds(props: {
  channel: Channel;
  creds: Record<string, string>;
  setCreds: (c: Record<string, string>) => void;
  tested: { ok: boolean; platformName: string | null; error: string | null; warning: string | null } | null;
  setTested: (t: { ok: boolean; platformName: string | null; error: string | null; warning: string | null } | null) => void;
}) {
  const s = useStyles();
  const test = useRpc(testCredentials);
  const run = useMutation({ mutationFn: () => test({ channel: props.channel, credentials: props.creds }), onSuccess: props.setTested });
  const prep =
    props.channel === "feishu"
      ? ["开放平台创建企业自建应用，添加「机器人」能力", "事件与回调：订阅方式选「使用长连接接收事件」", "添加事件 im.message.receive_v1", "开通权限：接收私聊消息、接收群里 @机器人 的消息、以应用身份发消息", "创建版本并发布"]
      : ["管理后台创建智能机器人，选择 API 模式", "连接方式选「长连接」，复制 Bot ID 和 Secret", "把机器人加到目标群，或设置可见范围"];
  return (
    <View style={{ gap: 12 }}>
      {CHANNELS[props.channel].credFields.map((f) => (
        <Field key={f.key} label={f.label} value={props.creds[f.key] ?? ""} secret={f.secret} onChange={(v) => props.setCreds({ ...props.creds, [f.key]: v })} />
      ))}
      <View style={s.row}>
        <Btn label="测试连接" onPress={() => run.mutate()} busy={run.isPending} />
        <Text style={s.muted}>会建立一次长连接确认能收到消息</Text>
      </View>
      {props.tested?.ok ? <Notice tone="success">{`连接成功${props.tested.platformName ? `：${props.tested.platformName}` : ""}`}</Notice> : null}
      {props.tested?.warning ? <Notice tone="warning">{props.tested.warning}</Notice> : null}
      {props.tested && !props.tested.ok ? <Notice tone="danger">{props.tested.error ?? "测试未通过"}</Notice> : null}
      {run.error ? <Notice tone="danger">{(run.error as Error).message}</Notice> : null}
      <Section title="平台侧准备">
        {prep.map((p, i) => (
          <Text key={p} style={s.muted}>
            {i + 1}. {p}
          </Text>
        ))}
      </Section>
      <Text style={s.muted}>密钥只保存在这台电脑上（daemon 侧），界面不会再显示原文。</Text>
    </View>
  );
}

/**
 * Feishu scan. Without `attachTo` it feeds bot creation; with `attachTo` it re-attaches that bot.
 * Feishu lets the scanner create a new bot or pick an existing one; both come back the same way.
 */
export function ScanPanel({ done, onDone, attachTo, onAttached }: { done: string | null; onDone: (sessionId: string, botName: string | null) => void; attachTo?: string; onAttached?: (botId: string) => void }) {
  const s = useStyles();
  const begin = useRpc(beginScan);
  const poll = useRpc(pollScan);
  const rescan = useRpc(rescanBot);
  const qc = useQueryClient();
  const [nonce, setNonce] = useState(0);
  const session = useQuery({ queryKey: ["ai-bot", "scan", nonce], queryFn: () => begin({}), staleTime: Infinity, gcTime: 0, retry: false, enabled: done === null });
  const sid = session.data?.sessionId ?? null;
  const status = useQuery({
    queryKey: ["ai-bot", "scan-poll", sid],
    queryFn: () => poll({ sessionId: sid! }),
    enabled: sid !== null && done === null,
    refetchInterval: (q) => (q.state.data && q.state.data.state !== "pending" ? false : 3000),
  });
  const st = status.data;
  const attach = useMutation({
    mutationFn: (botId: string) => rescan({ id: botId, scanSessionId: sid! }).then(() => botId),
    onSuccess: (botId) => {
      void qc.invalidateQueries({ queryKey: ["ai-bot"] });
      onAttached?.(botId);
    },
  });
  useEffect(() => {
    if (st?.state !== "done" || !sid) return;
    onDone(sid, st.platformName);
    if (attachTo) attach.mutate(attachTo);
  }, [st?.state, sid]);

  if (done) {
    const check = st?.check;
    const other = !attachTo && st?.existingBot ? st.existingBot : null;
    return (
      <View style={{ gap: 10 }}>
        <Notice tone="success">{`已拿到飞书机器人${st?.platformName ? `「${st.platformName}」` : ""}${st?.appId ? `（${st.appId}）` : ""}。${attachTo ? (attach.isSuccess ? "已重新接入并连接。" : attach.isPending ? "正在重新接入…" : "") : "创建后会自动认出你是主人。"}`}</Notice>
        {attach.error ? <Notice tone="danger">{(attach.error as Error).message}</Notice> : null}
        {other ? (
          <View style={{ gap: 6 }}>
            <Notice tone="warning">{`这个应用已经接在本机的「${other.name}」上。不用再新建，直接把扫码结果更新到「${other.name}」（保留它的角色、工作目录和对话）。`}</Notice>
            <View style={s.row}>
              <Btn label={`更新到「${other.name}」`} kind="primary" small busy={attach.isPending} onPress={() => attach.mutate(other.id)} />
            </View>
          </View>
        ) : null}
        {check?.reuse ? <ReuseRestore reuse={check.reuse} /> : check?.reused ? (
          <Notice tone="warning">{`这是飞书账号下已有的应用（已发布过 ${check.versions} 个版本）。如果它正在别的地方（如 Team Work、其他电脑）使用，那边会受影响；同一个应用只能一处在线。`}</Notice>
        ) : null}
        {check && check.missing.length ? <PermissionFix missing={check.missing} fixUrl={check.fixUrl} /> : null}
        {check && !check.missing.length ? <Text style={s.muted}>自检通过：应用有收发消息的权限。</Text> : null}
      </View>
    );
  }
  if (session.error) return <Notice tone="danger">{`${(session.error as Error).message}。可以改用「手填凭据」。`}</Notice>;
  if (!session.data) return <Text style={s.muted}>正在获取二维码…</Text>;
  const expired = st?.state === "expired";
  return (
    <View style={{ gap: 10, alignItems: "center" }}>
      <QrCode qr={session.data.qr} dimmed={expired} />
      <Text style={s.body}>用飞书 App 扫码，在手机上选「新建机器人」或「选已有机器人」</Text>
      <Text style={s.muted}>
        {expired ? "二维码已过期" : st?.state === "denied" ? "已在手机上拒绝" : st?.state === "error" ? `出错：${st.error}` : "等待扫码…"}
      </Text>
      {expired || st?.state === "denied" || st?.state === "error" ? <Btn label="刷新二维码" onPress={() => setNonce(nonce + 1)} /> : null}
      <Notice tone="warning">选「已有机器人」时，飞书会按个人智能体模板重新发布它，原来另开的权限和事件订阅可能被去掉。扫码后 ai-bot 会对比发布前后的版本，列出被去掉的权限，并给出一键复制的恢复清单。这个应用如果正在别处（如 Team Work、其他电脑）在线，那边会断开。</Notice>
      <Notice tone="info">要监听群里全部消息等高级权限，之后还需管理员在开放平台开通。</Notice>
    </View>
  );
}
