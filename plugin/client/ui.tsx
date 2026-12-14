import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, Icon } from "@getpaseo/plugin/client/ui";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Linking, Pressable, Text, TextInput, View, type TextStyle, type ViewStyle } from "react-native";
import type { ConnState } from "../shared/model";
import { CONN_LABEL } from "../shared/model";
import type { QrMatrix, ReuseSchema } from "../shared/rpc";
import { describeScope } from "../shared/scopes";
import type { z } from "zod";

export interface Ui {
  theme: PluginTheme;
  compact: boolean;
  /** Opens an agent in Buddy's own chat window; absent on hosts without client navigation. */
  openAgent?: (agentId: string) => void;
}

export const UiContext = createContext<Ui | null>(null);

export function useUi() {
  const ui = useContext(UiContext);
  if (!ui) throw new Error("UiContext missing");
  return ui;
}

export const PAGE_MAX = 760;

export function useStyles() {
  const { theme, compact } = useUi();
  const c = theme.colors;
  return useMemo(
    () => ({
      c,
      compact,
      screen: { flex: 1, backgroundColor: c.surface0 } as ViewStyle,
      /** Keeps a column of content and its buttons close together on wide windows. */
      page: { width: "100%", maxWidth: PAGE_MAX } as ViewStyle,
      title: { color: c.foreground, fontSize: compact ? 17 : 19, fontWeight: "600" } as TextStyle,
      h2: { color: c.foreground, fontSize: 14, fontWeight: "600" } as TextStyle,
      body: { color: c.foreground, fontSize: 13, lineHeight: 19 } as TextStyle,
      muted: { color: c.foregroundMuted, fontSize: 12, lineHeight: 17 } as TextStyle,
      label: { color: c.foregroundMuted, fontSize: 12, marginBottom: 4 } as TextStyle,
      card: { backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 10, padding: compact ? 12 : 14, gap: 8 } as ViewStyle,
      row: { flexDirection: "row", alignItems: "center", gap: 8 } as ViewStyle,
      wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 } as ViewStyle,
      input: {
        color: c.foreground,
        backgroundColor: c.surface0,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13,
      } as TextStyle,
    }),
    [c, compact],
  );
}

export function Btn(props: { label: string; onPress: () => void; kind?: "primary" | "danger" | "plain"; icon?: string; disabled?: boolean; busy?: boolean; small?: boolean }) {
  const s = useStyles();
  const kind = props.kind ?? "plain";
  const bg = kind === "primary" ? s.c.accent : s.c.surface1;
  const fg = kind === "primary" ? s.c.accentForeground : kind === "danger" ? s.c.statusDanger : s.c.foreground;
  const off = props.disabled || props.busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      disabled={off}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: props.small ? 30 : 36,
        paddingHorizontal: props.small ? 10 : 14,
        borderRadius: 8,
        backgroundColor: bg,
        borderWidth: kind === "primary" ? 0 : 1,
        borderColor: s.c.border,
        opacity: off ? 0.45 : pressed ? 0.8 : 1,
      })}
    >
      {props.busy ? <ActivityIndicator size="small" color={fg} /> : props.icon ? <Icon name={props.icon} size={14} color={fg} /> : null}
      <Text style={{ color: fg, fontSize: 13, fontWeight: kind === "primary" ? "600" : "400" }}>{props.label}</Text>
    </Pressable>
  );
}

export function Field(props: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; secret?: boolean; multiline?: boolean; hint?: string }) {
  const s = useStyles();
  return (
    <View style={{ gap: 2 }}>
      <Text style={s.label}>{props.label}</Text>
      <TextInput
        accessibilityLabel={props.label}
        value={props.value}
        onChangeText={props.onChange}
        placeholder={props.placeholder}
        placeholderTextColor={s.c.foregroundMuted}
        secureTextEntry={props.secret}
        multiline={props.multiline}
        autoCapitalize="none"
        autoCorrect={false}
        style={[s.input, props.multiline ? { minHeight: 64, textAlignVertical: "top" } : null]}
      />
      {props.hint ? <Text style={s.muted}>{props.hint}</Text> : null}
    </View>
  );
}

export function Segmented<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  const s = useStyles();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", borderWidth: 1, borderColor: s.c.border, borderRadius: 8, overflow: "hidden", alignSelf: "flex-start" }}>
      {props.options.map((o) => {
        const on = o.value === props.value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => props.onChange(o.value)}
            style={{ paddingHorizontal: 12, paddingVertical: 7, backgroundColor: on ? s.c.accent : "transparent" }}
          >
            <Text style={{ color: on ? s.c.accentForeground : s.c.foregroundMuted, fontSize: 12 }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Toggle(props: { value: boolean; onChange: (v: boolean) => void; label: string; desc?: string }) {
  const s = useStyles();
  return (
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: props.value }} onPress={() => props.onChange(!props.value)} style={[s.row, { paddingVertical: 4 }]}>
      <View style={{ width: 34, height: 20, borderRadius: 10, backgroundColor: props.value ? s.c.accent : s.c.border, padding: 2, alignItems: props.value ? "flex-end" : "flex-start" }}>
        <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: "#fff" }} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={s.body}>{props.label}</Text>
        {props.desc ? <Text style={s.muted}>{props.desc}</Text> : null}
      </View>
    </Pressable>
  );
}

export function stateTone(state: ConnState, c: PluginTheme["colors"]) {
  if (state === "connected") return c.statusSuccess;
  if (state === "failed") return c.statusDanger;
  if (state === "off") return c.foregroundMuted;
  return c.statusWarning;
}

export function StateBadge({ state, retries }: { state: ConnState; retries?: number }) {
  const s = useStyles();
  const color = stateTone(state, s.c);
  const hollow = state === "off" || state === "reconnecting";
  return (
    <View style={s.row}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: hollow ? "transparent" : color, borderWidth: 2, borderColor: color }} />
      <Text style={{ color: s.c.foreground, fontSize: 12 }}>
        {CONN_LABEL[state]}
        {state === "reconnecting" && retries ? `（第 ${retries} 次）` : ""}
      </Text>
    </View>
  );
}

export function Notice({ tone, children }: { tone: "warning" | "danger" | "success" | "info"; children: ReactNode }) {
  const s = useStyles();
  const color = tone === "warning" ? s.c.statusWarning : tone === "danger" ? s.c.statusDanger : tone === "success" ? s.c.statusSuccess : s.c.accent;
  return (
    <View style={{ borderWidth: 1, borderColor: color, borderRadius: 8, padding: 10, backgroundColor: s.c.surface1 }}>
      <Text style={{ color, fontSize: 12, lineHeight: 18 }}>{children}</Text>
    </View>
  );
}

export function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  const s = useStyles();
  return (
    <View style={s.card}>
      <View style={[s.row, { flexWrap: "wrap" }]}>
        <Text style={s.h2}>{title}</Text>
        {right}
      </View>
      {children}
    </View>
  );
}

/** QR code drawn as a grid of views. White background so it scans in dark themes too. */
export function QrCode({ qr, size = 200, dimmed }: { qr: QrMatrix; size?: number; dimmed?: boolean }) {
  const quiet = 2;
  const n = qr.size + quiet * 2;
  const cell = Math.floor(size / n);
  const rows: ReactNode[] = [];
  for (let y = 0; y < qr.size; y++) {
    const cells: ReactNode[] = [];
    let x = 0;
    while (x < qr.size) {
      const on = qr.cells[y * qr.size + x] === "1";
      let run = 1;
      while (x + run < qr.size && (qr.cells[y * qr.size + x + run] === "1") === on) run++;
      cells.push(<View key={x} style={{ width: cell * run, height: cell, backgroundColor: on ? "#111" : "#fff" }} />);
      x += run;
    }
    rows.push(
      <View key={y} style={{ flexDirection: "row" }}>
        {cells}
      </View>,
    );
  }
  return (
    <View style={{ padding: cell * quiet, backgroundColor: "#fff", borderRadius: 8, alignSelf: "center", opacity: dimmed ? 0.2 : 1 }} accessibilityLabel="飞书扫码二维码">
      {rows}
    </View>
  );
}

/** Missing platform permissions with a one-tap link to grant them. */
export function PermissionFix({ missing, fixUrl, onRecheck, rechecking }: { missing: string[]; fixUrl: string | null; onRecheck?: () => void; rechecking?: boolean }) {
  const s = useStyles();
  return (
    <View style={{ borderWidth: 1, borderColor: s.c.statusDanger, borderRadius: 8, padding: 10, gap: 6, backgroundColor: s.c.surface1 }}>
      <Text style={{ color: s.c.statusDanger, fontSize: 12, lineHeight: 18 }}>
        {`缺少权限：${missing.join("、")}。连接显示正常，但飞书不会把消息推给这个机器人，它发的消息也会被拒绝。`}
      </Text>
      <Text style={s.muted}>到飞书开放平台在「应用身份」下开通这些权限，然后创建新版本并发布（企业应用可能需要管理员审批）。</Text>
      <View style={s.row}>
        {fixUrl ? <Btn label="去开通权限" kind="primary" small onPress={() => void Linking.openURL(fixUrl)} /> : null}
        {onRecheck ? <Btn label="重新检查" small busy={rechecking} onPress={onRecheck} /> : null}
      </View>
    </View>
  );
}

type Reuse = z.infer<typeof ReuseSchema>;

/**
 * Scanning with "选已有机器人" makes Feishu re-apply the personal-agent template and publish a new
 * version, which drops scopes the app had before. Shows what was dropped and a one-paste restore.
 */
export function ReuseRestore({ reuse }: { reuse: Reuse }) {
  const s = useStyles();
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  const lost = [...reuse.dropped.tenant.map((x) => ({ x, t: "应用" })), ...reuse.dropped.user.map((x) => ({ x, t: "用户" }))];
  if (!reuse.republished) return null;
  return (
    <View style={{ borderWidth: 1, borderColor: lost.length ? s.c.statusWarning : s.c.border, borderRadius: 8, padding: 10, gap: 6, backgroundColor: s.c.surface1 }}>
      <Text style={s.body}>{`接入的是已有应用：飞书把它重新发布为 ${reuse.newVersion ?? "新版本"}${reuse.previousVersion ? `（之前是 ${reuse.previousVersion}）` : ""}。`}</Text>
      {lost.length ? (
        <>
          <Text style={{ color: s.c.statusWarning, fontSize: 12, lineHeight: 18 }}>{`这次发布去掉了 ${lost.length} 项原有权限：`}</Text>
          <View style={{ gap: 2 }}>
            {lost.map(({ x, t }) => (
              <View key={t + x} style={s.row}>
                <Text style={{ color: s.c.foreground, fontSize: 12, fontFamily: "Menlo", width: s.compact ? 150 : 250 }} selectable>{x}</Text>
                <Text style={[s.muted, { flex: 1 }]}>{`${describeScope(x)}（${t}身份）`}</Text>
              </View>
            ))}
          </View>
          <Text style={s.muted}>恢复：复制权限清单 → 打开权限管理 →「批量导入/导出权限」→ 粘贴导入 → 创建版本并发布。清单是新旧版本的合集，不会删掉新版本需要的权限。</Text>
          <View style={s.row}>
            {reuse.restoreJson ? (
              <Btn
                label={copied === "ok" ? "已复制" : "复制权限清单"}
                kind="primary"
                small
                onPress={() => copyText(reuse.restoreJson!).then(() => setCopied("ok"), () => setCopied("fail"))}
              />
            ) : null}
            <Btn label="打开权限管理" small onPress={() => void Linking.openURL(reuse.permissionPage)} />
          </View>
          {copied === "fail" ? <Text style={[s.muted, { fontFamily: "Menlo" }]} selectable>{reuse.restoreJson}</Text> : null}
        </>
      ) : (
        <Text style={s.muted}>对比上一个版本，权限没有减少。</Text>
      )}
      {reuse.dropped.events.length ? (
        <View style={{ gap: 4 }}>
          <Text style={{ color: s.c.statusWarning, fontSize: 12 }}>{`事件订阅也被去掉了：${reuse.dropped.events.join("、")}。到「事件与回调」重新添加（订阅方式选长连接）。`}</Text>
          <View style={s.row}>
            <Btn label="打开事件与回调" small onPress={() => void Linking.openURL(reuse.eventPage)} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function channelColor(channel: "feishu" | "wecom") {
  return channel === "feishu" ? "#3370ff" : "#07c160";
}

export function ChannelMark({ channel }: { channel: "feishu" | "wecom" }) {
  return (
    <View style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: channelColor(channel), alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: "#fff", fontSize: 12, fontWeight: "700" }}>{channel === "feishu" ? "飞" : "企"}</Text>
    </View>
  );
}

export function timeAgo(iso: string | null): string {
  if (!iso) return "—";
  const d = (Date.now() - Date.parse(iso)) / 1000;
  if (d < 60) return "刚刚";
  if (d < 3600) return `${Math.floor(d / 60)} 分钟前`;
  if (d < 86400) return `${Math.floor(d / 3600)} 小时前`;
  return `${Math.floor(d / 86400)} 天前`;
}

export function clock(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  const today = new Date().toDateString() === d.toDateString();
  return `${today ? "" : `${d.getMonth() + 1}/${d.getDate()} `}${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
