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
import { Btn, ChannelMark, Field, Notice, PermissionFix, QrCode, ReuseRestore, Section, useStyles } from "./ui";

const STEPS = ["用途", "渠道", "凭据", "路由", "权限", "确认"];

/**
 * How the bot's platform app is obtained. "new": Feishu scan creates a fresh app. "existing": an app
 * already set up on the platform, entered by App ID / Secret. Existing Feishu apps are never scanned:
 * picking one in the scan makes Feishu republish it from the personal-agent template, dropping scopes.
 */
export type AddSource = "new" | "existing";

export function Wizard({
  source,
  onSourceChange,
  lastOwner,
  onClose,
  onCreated,
}: {
  source: AddSource;
  onSourceChange: (source: AddSource) => void;
  lastOwner: string | null;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const s = useStyles();
  const [step, setStep] = useState(0);
  const [template, setTemplate] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>(roleFromTemplate("blank"));
  const [channel, setChannel] = useState<Channel | null>(null);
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
  };

  const scanned = source === "new" && channel === "feishu";
  const credsOk = scanned ? scanId !== null : tested?.ok === true;
  // The name comes from the platform (Feishu app name) once credentials check out; WeCom has none, so it is typed in.
  const canNext = [template !== null, channel !== null, credsOk && name.trim().length > 0, route.cwd.trim() !== "" && route.provider.includes("/"), true, owner.trim() !== ""][step];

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
        <Text style={s.title}>{source === "new" ? "创建 Bot" : "添加已有 Bot"}</Text>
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
                  {ch === "feishu"
                    ? source === "new"
                      ? "私聊或群里 @ 它。用飞书扫码即可新建机器人，不用去开放平台手动建应用。"
                      : "私聊或群里 @ 它。填写开放平台里已有应用的 App ID / App Secret。"
                    : source === "new"
                      ? "API 模式长连接，回复逐字显示。需要先在企业微信管理后台创建智能机器人，再填 Bot ID / Secret。"
                      : "API 模式长连接，回复逐字显示。填写已有智能机器人的 Bot ID / Secret。"}
                </Text>
                <Btn
                  label={channel === ch ? "已选择" : "选择"}
                  kind={channel === ch ? "primary" : "plain"}
                  onPress={() => {
                    setChannel(ch);
                    setTested(null);
                    setCreds({});
                    setName("");
                  }}
                />
              </Section>
            ))}
          </View>
        ) : null}

        {step === 2 && channel ? (
          <>
            {scanned ? (
              <ScanPanel
                onAttached={onCreated}
                done={scanId}
                onDone={(id, botName) => {
                  setScanId(id);
                  setName(botName ?? "");
                }}
              />
            ) : (
              <ManualCreds
                channel={channel}
                existing={source === "existing"}
                creds={creds}
                setCreds={(c) => {
                  setCreds(c);
                  setTested(null);
                }}
                tested={tested}
                setTested={(t) => {
                  setTested(t);
                  if (channel === "feishu") setName(t?.platformName ?? "");
                }}
              />
            )}
            {credsOk && channel === "feishu" && name ? (
              <Section title={`名称：${name}`}>
                <Text style={s.muted}>Bot 名称取自飞书应用名称，与飞书里显示的一致。要改名，请在飞书开放平台修改应用名称并发布版本，这里会自动同步。</Text>
              </Section>
            ) : null}
            {credsOk && channel === "feishu" && !name ? (
              <Field label="名称" value={name} onChange={setName} hint="这次没有取到飞书应用名称，先填一个；连接成功后会自动改成应用名称。" />
            ) : null}
            {credsOk && channel === "wecom" ? (
              <Field label="名称" value={name} onChange={setName} placeholder="与企业微信后台的机器人名称一致" hint="企业微信不提供机器人名称，请照企业微信后台里的名称填写，保持一致。" />
            ) : null}
            {channel === "feishu" && scanId === null ? (
              <View style={[s.row, { flexWrap: "wrap" }]}>
                <Text style={s.muted}>{source === "new" ? "这个机器人已经在开放平台建好了？" : "还没有机器人？"}</Text>
                <Btn
                  label={source === "new" ? "改为添加已有 Bot（填 App ID / Secret）" : "改为扫码创建"}
                  small
                  onPress={() => {
                    setTested(null);
                    setCreds({});
                    setName("");
                    onSourceChange(source === "new" ? "existing" : "new");
                  }}
                />
              </View>
            ) : null}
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
              <Text style={s.body}>渠道：{channel ? CHANNELS[channel].label : ""}{scanned ? " · 扫码创建" : source === "existing" ? " · 已有应用" : ""}</Text>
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
  /** Adding an app that is already set up: the platform list becomes a checklist to confirm. */
  existing: boolean;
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
  const where =
    props.channel === "feishu"
      ? "App ID / App Secret 在飞书开放平台 → 你的应用 →「凭证与基础信息」。"
      : "Bot ID / Secret 在企业微信管理后台 → 智能机器人 → API 模式设置。";
  return (
    <View style={{ gap: 12 }}>
      <Text style={s.muted}>{where}</Text>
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
      {props.existing && props.channel === "feishu" ? (
        <Notice tone="info">已有应用用填凭据的方式接入，不会改动它在开放平台上的权限和版本。同一个应用只能一处在线：如果它正在别处（如 Team Work、其他电脑）收消息，请先在那边停掉。</Notice>
      ) : null}
      <Section title={props.existing ? "确认这个应用已经配好" : "平台侧准备"}>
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
 * Feishu scan for 创建 Bot. The scanner should pick「新建机器人」: Feishu still offers existing bots, and
 * picking one republishes it from the personal-agent template. Existing apps go through 添加已有 Bot.
 */
export function ScanPanel({
  done,
  onDone,
  onAttached,
}: {
  done: string | null;
  onDone: (sessionId: string, botName: string | null) => void;
  /** The scanned app turned out to be connected as a bot here already, and its credentials were updated. */
  onAttached?: (botId: string) => void;
}) {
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
  }, [st?.state, sid]);

  if (done) {
    const check = st?.check;
    const other = st?.existingBot ?? null;
    return (
      <View style={{ gap: 10 }}>
        <Notice tone="success">{`已拿到飞书机器人${st?.platformName ? `「${st.platformName}」` : ""}${st?.appId ? `（${st.appId}）` : ""}。创建后会自动认出你是主人。`}</Notice>
        {attach.error ? <Notice tone="danger">{(attach.error as Error).message}</Notice> : null}
        {other ? (
          <View style={{ gap: 6 }}>
            <Notice tone="warning">{`这个应用已经接在本机的「${other.name}」上。不用再新建，直接把扫码结果更新到「${other.name}」（保留它的角色、工作目录和对话）。`}</Notice>
            <View style={s.row}>
              <Btn label={`更新到「${other.name}」`} kind="primary" small busy={attach.isPending} onPress={() => attach.mutate(other.id)} />
            </View>
          </View>
        ) : null}
        {check?.reused ? (
          <Notice tone="warning">手机上选的是已有机器人，不是新建。飞书已按个人智能体模板重新发布了它，下面列出被去掉的权限。以后接入已有机器人，请用「添加已有 Bot」填 App ID / Secret。</Notice>
        ) : null}
        {check?.reuse ? <ReuseRestore reuse={check.reuse} /> : null}
        {check && check.missing.length ? <PermissionFix missing={check.missing} fixUrl={check.fixUrl} /> : null}
        {check && !check.missing.length ? <Text style={s.muted}>自检通过：应用有收发消息的权限。</Text> : null}
      </View>
    );
  }
  if (session.error) return <Notice tone="danger">{`${(session.error as Error).message}。机器人已在开放平台建好的话，可以改为「添加已有 Bot」。`}</Notice>;
  if (!session.data) return <Text style={s.muted}>正在获取二维码…</Text>;
  const expired = st?.state === "expired";
  return (
    <View style={{ gap: 10, alignItems: "center" }}>
      <QrCode qr={session.data.qr} dimmed={expired} />
      <Text style={s.body}>用飞书 App 扫码，在手机上选「新建机器人」</Text>
      <Text style={s.muted}>
        {expired ? "二维码已过期" : st?.state === "denied" ? "已在手机上拒绝" : st?.state === "error" ? `出错：${st.error}` : "等待扫码…"}
      </Text>
      {expired || st?.state === "denied" || st?.state === "error" ? <Btn label="刷新二维码" onPress={() => setNonce(nonce + 1)} /> : null}
      <Notice tone="warning">不要在手机上选「已有机器人」：飞书会按个人智能体模板重新发布它，原来另开的权限和事件订阅会被去掉。要接入已有机器人，请改为「添加已有 Bot」填 App ID / Secret。</Notice>
      <Notice tone="info">要监听群里全部消息等高级权限，之后还需管理员在开放平台开通。</Notice>
    </View>
  );
}
