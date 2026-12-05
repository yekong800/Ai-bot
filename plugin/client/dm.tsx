import { useRpc } from "@getpaseo/plugin/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { dmAuthBegin, dmAuthPoll, dmRemoveAccount, dmSetAgent, dmState, dmUpdateSettings, type DmAccountView } from "../shared/dm";
import { Btn, Field, Notice, QrCode, Section, Segmented, clock, timeAgo, useStyles } from "./ui";

type Tab = "accounts" | "scope" | "sent";

function useDmState() {
  const get = useRpc(dmState);
  return useQuery({ queryKey: ["ai-bot", "dm"], queryFn: () => get({}), refetchInterval: 5000 });
}

/** 私信 module: send messages and files as yourself, by asking an agent in a conversation. */
export function DmModule() {
  const s = useStyles();
  const [tab, setTab] = useState<Tab>("accounts");
  const q = useDmState();
  return (
    <ScrollView contentContainerStyle={{ padding: s.compact ? 12 : 20, gap: 12 }}>
      <View style={s.row}>
        <Text style={[s.h2, { flex: 1 }]}>私信</Text>
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: "accounts", label: "私信账号" },
            { value: "scope", label: "开启范围" },
            { value: "sent", label: "发件记录" },
          ]}
        />
      </View>
      {q.error ? <Notice tone="danger">{(q.error as Error).message}</Notice> : null}
      {!q.data ? <Text style={s.muted}>加载中…</Text> : tab === "accounts" ? <Accounts data={q.data} /> : tab === "scope" ? <Scope data={q.data} /> : <Sent data={q.data} />}
    </ScrollView>
  );
}

type State = NonNullable<ReturnType<typeof useDmState>["data"]>;

function HowTo() {
  const s = useStyles();
  return (
    <View style={[s.card, { gap: 6 }]}>
      <Text style={s.h2}>怎么用</Text>
      <Text style={s.body}>1. 在任意 Paseo 会话里输入 /dm 开启（这台电脑有多个私信账号时：/dm 开启 你的名字）。</Text>
      <Text style={s.body}>2. 对 Agent 说："把 docs/PRD.md 发给张三，跟他说请今天看完"。</Text>
      <Text style={s.body}>3. Agent 给出草稿（以谁的身份、发给谁、正文、附件），你回复「确认」后才发送。</Text>
      <Text style={s.muted}>也可以给 Bot 勾选「代我发消息」能力，在飞书里对自己的 Bot 说同样的话。</Text>
    </View>
  );
}

function Accounts({ data }: { data: State }) {
  const s = useStyles();
  const [adding, setAdding] = useState(false);
  const qc = useQueryClient();
  const remove = useRpc(dmRemoveAccount);
  const doRemove = useMutation({ mutationFn: (id: string) => remove({ id }), onSettled: () => qc.invalidateQueries({ queryKey: ["ai-bot", "dm"] }) });
  return (
    <>
      <Text style={s.body}>私信以你本人的飞书身份发出，对方看到的就是你。一台电脑可以授权多个人的账号，每个会话只用其中一个。同一个飞书账号的私信和 Bot 自动关联。</Text>
      {data.accounts.map((a) => (
        <AccountCard key={a.id} account={a} onRemove={() => doRemove.mutate(a.id)} />
      ))}
      {data.accounts.length === 0 && !adding ? <Notice tone="info">还没有私信账号。扫码授权你的飞书账号后就能在会话里发私信。</Notice> : null}
      {adding ? <AuthPanel bots={data.feishuBots} onDone={() => setAdding(false)} /> : <Btn label="扫码授权飞书账号" kind="primary" icon="QrCode" onPress={() => setAdding(true)} />}
      <HowTo />
    </>
  );
}

function AccountCard({ account, onRemove }: { account: DmAccountView; onRemove: () => void }) {
  const s = useStyles();
  const [confirm, setConfirm] = useState(false);
  const expired = account.status === "expired";
  return (
    <Section title={`${account.name}（飞书本人）`} right={<Text style={{ color: expired ? s.c.statusDanger : s.c.statusSuccess, fontSize: 12 }}>{expired ? "授权已过期" : "可用"}</Text>}>
      <Text style={s.muted}>
        归属：{account.owner} · 授权所用应用：{account.botName} · 授权到期：{clock(account.refreshExpiresAt)}
      </Text>
      <Text style={s.muted}>
        关联的 Bot：{account.linkedBots.length ? account.linkedBots.join("、") : "无（同一个飞书账号认领的飞书 Bot 会自动关联）"}
      </Text>
      <Text style={s.muted}>权限：{account.scope || "—"}</Text>
      {expired ? <Text style={{ color: s.c.statusDanger, fontSize: 12 }}>请重新扫码授权（会更新这个账号）。</Text> : null}
      <View style={s.row}>
        {confirm ? (
          <>
            <Btn label="确认撤销" kind="danger" small onPress={onRemove} />
            <Btn label="取消" small onPress={() => setConfirm(false)} />
          </>
        ) : (
          <Btn label="撤销授权" kind="danger" small onPress={() => setConfirm(true)} />
        )}
      </View>
    </Section>
  );
}

function AuthPanel({ bots, onDone }: { bots: State["feishuBots"]; onDone: () => void }) {
  const s = useStyles();
  const [botId, setBotId] = useState<string | null>(bots.length === 1 ? bots[0]!.id : null);
  const [owner, setOwner] = useState(bots.find((b) => b.id === botId)?.owner ?? "");
  const [started, setStarted] = useState(0);
  const begin = useRpc(dmAuthBegin);
  const poll = useRpc(dmAuthPoll);
  const qc = useQueryClient();
  const session = useQuery({
    queryKey: ["ai-bot", "dm-auth", started],
    queryFn: () => begin({ botId: botId!, owner: owner.trim() }),
    enabled: started > 0 && botId !== null,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const sid = session.data?.sessionId ?? null;
  const status = useQuery({
    queryKey: ["ai-bot", "dm-auth-poll", sid],
    queryFn: () => poll({ sessionId: sid! }),
    enabled: sid !== null,
    refetchInterval: (q) => (q.state.data && q.state.data.state !== "pending" ? false : 3000),
  });
  useEffect(() => {
    if (status.data?.state === "done") void qc.invalidateQueries({ queryKey: ["ai-bot", "dm"] });
  }, [status.data?.state]);

  if (bots.length === 0)
    return <Notice tone="warning">私信授权需要一个飞书应用。先在「Bot」里添加一个飞书机器人（推荐扫码创建），再回来授权。</Notice>;
  const st = status.data;
  return (
    <Section title="扫码授权飞书账号">
      {started === 0 ? (
        <>
          <Text style={s.label}>用哪个飞书应用授权（应用需要开通「以用户身份发消息」「搜索用户」「上传图片和文件」权限）</Text>
          <View style={s.wrap}>
            {bots.map((b) => (
              <Pressable
                key={b.id}
                accessibilityRole="button"
                onPress={() => {
                  setBotId(b.id);
                  if (!owner) setOwner(b.owner);
                }}
                style={{ borderWidth: 1, borderColor: botId === b.id ? s.c.accent : s.c.border, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 }}
              >
                <Text style={{ color: botId === b.id ? s.c.accent : s.c.foreground, fontSize: 12 }}>{b.name}</Text>
              </Pressable>
            ))}
          </View>
          <Field label="你的名字（这台电脑多人共用，用来标明账号归属）" value={owner} onChange={setOwner} />
          <View style={s.row}>
            <Btn label="生成二维码" kind="primary" disabled={!botId || !owner.trim()} onPress={() => setStarted(started + 1)} />
            <Btn label="取消" onPress={onDone} />
          </View>
        </>
      ) : session.error ? (
        <>
          <Notice tone="danger">{(session.error as Error).message}</Notice>
          <Btn label="重试" onPress={() => setStarted(started + 1)} />
        </>
      ) : !session.data ? (
        <Text style={s.muted}>正在获取二维码…</Text>
      ) : st?.state === "done" ? (
        <>
          <Notice tone="success">{`已授权：${st.name ?? ""}。现在可以在会话里输入 /dm 开启。`}</Notice>
          <Btn label="完成" kind="primary" onPress={onDone} />
        </>
      ) : (
        <View style={{ alignItems: "center", gap: 8 }}>
          <QrCode qr={session.data.qr} dimmed={st?.state === "expired"} />
          <Text style={s.body}>用飞书 App 扫码，在手机上同意授权</Text>
          <Text style={s.muted}>
            {st?.state === "expired" ? "二维码已过期" : st?.state === "denied" ? "已在手机上拒绝" : st?.state === "error" ? `出错：${st.error}` : "等待扫码…"}
          </Text>
          <Text style={s.muted}>⚠ 二维码等同登录凭证，请勿截图转发</Text>
          {st && st.state !== "pending" ? <Btn label="刷新二维码" onPress={() => setStarted(started + 1)} /> : null}
          <Btn label="取消" small onPress={onDone} />
        </View>
      )}
    </Section>
  );
}

function Scope({ data }: { data: State }) {
  const s = useStyles();
  const qc = useQueryClient();
  const setAgent = useRpc(dmSetAgent);
  const update = useRpc(dmUpdateSettings);
  const [path, setPath] = useState("");
  const off = useMutation({ mutationFn: (agentId: string) => setAgent({ agentId, enabled: false }), onSettled: () => qc.invalidateQueries({ queryKey: ["ai-bot", "dm"] }) });
  const save = useMutation({ mutationFn: (patch: Parameters<typeof update>[0]) => update(patch), onSettled: () => qc.invalidateQueries({ queryKey: ["ai-bot", "dm"] }) });
  const name = (id: string) => data.accounts.find((a) => a.id === id)?.name ?? "（已撤销）";
  const st = data.settings;
  const [signature, setSignature] = useState(st.signature);
  const [limit, setLimit] = useState(String(st.perPersonPerHour));
  return (
    <>
      <Text style={s.body}>私信工具只会出现在这里列出的会话里。别人的会话拿不到。</Text>
      <Section title="已开启私信的会话">
        {st.enabledAgents.length === 0 ? <Text style={s.muted}>还没有。在会话里输入 /dm 开启。</Text> : null}
        {st.enabledAgents.map((e) => (
          <View key={e.agentId} style={s.row}>
            <View style={{ flex: 1 }}>
              <Text style={s.body}>{e.title}</Text>
              <Text style={s.muted}>
                {e.cwd} · 以 {name(e.accountId)} 发送 · {timeAgo(e.enabledAt)}开启
              </Text>
            </View>
            <Btn label="关闭" small busy={off.isPending} onPress={() => off.mutate(e.agentId)} />
          </View>
        ))}
      </Section>
      <Section title="自动开启的工作区">
        <Text style={s.muted}>这些目录下的会话自动开启私信（以第一个私信账号发送）。</Text>
        {st.autoWorkspaces.map((w) => (
          <View key={w.path} style={s.row}>
            <Text style={[s.body, { flex: 1 }]}>
              {w.path} · {name(w.accountId)}
            </Text>
            <Btn label="移除" small onPress={() => save.mutate({ autoWorkspaces: st.autoWorkspaces.filter((x) => x.path !== w.path) })} />
          </View>
        ))}
        {data.accounts.length ? (
          <View style={s.row}>
            <View style={{ flex: 1 }}>
              <Field label="添加工作区" value={path} onChange={setPath} placeholder="~/workspace/my-project" />
            </View>
            <Btn
              label="添加"
              disabled={!path.trim()}
              onPress={() => {
                save.mutate({ autoWorkspaces: [...st.autoWorkspaces, { path: path.trim(), accountId: data.accounts[0]!.id }] });
                setPath("");
              }}
            />
          </View>
        ) : null}
      </Section>
      <Section title="发送规则">
        <Text style={s.muted}>每条私信都先给你看草稿，你回复「确认」后才发送。</Text>
        <Field label="自动签名（加在正文末尾，留空不加）" value={signature} onChange={setSignature} placeholder="— 由 AI 助手代发" />
        <Field label="同一个人每小时最多" value={limit} onChange={setLimit} />
        <Btn
          label="保存"
          kind="primary"
          disabled={signature === st.signature && limit === String(st.perPersonPerHour)}
          busy={save.isPending}
          onPress={() => save.mutate({ signature, perPersonPerHour: Math.max(1, Math.min(60, Number(limit.replace(/\D/g, "")) || 1)) })}
        />
      </Section>
    </>
  );
}

function Sent({ data }: { data: State }) {
  const s = useStyles();
  if (data.sent.length === 0) return <Text style={s.muted}>还没有发过私信。</Text>;
  return (
    <>
      {data.sent.map((m) => (
        <View key={m.id} style={s.card}>
          <View style={s.row}>
            <Text style={[s.muted, { width: 80 }]}>{clock(m.at)}</Text>
            <Text style={[s.body, { flex: 1 }]}>
              → {m.to.map((t) => `${t.name}${t.ok ? "" : "（失败）"}`).join("、")}
            </Text>
            {m.asBot ? <Text style={{ color: s.c.statusWarning, fontSize: 12 }}>机器人代发</Text> : null}
          </View>
          {m.text ? <Text style={s.body}>{m.text}</Text> : null}
          {m.files.map((f) => (
            <Text key={f.name} style={s.muted}>
              📎 {f.name}（{Math.max(1, Math.round(f.size / 1024))} KB）
            </Text>
          ))}
          {m.to
            .filter((t) => !t.ok)
            .map((t) => (
              <Text key={t.id} style={{ color: s.c.statusDanger, fontSize: 12 }}>
                {t.name}：{t.error}
              </Text>
            ))}
          <Text style={s.muted}>来自 {m.source}</Text>
        </View>
      ))}
    </>
  );
}
