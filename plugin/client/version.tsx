import { useRpc } from "@getpaseo/plugin/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { versionState, versionUpdate, type VersionState } from "../shared/version";
import { Btn, Notice, Section, timeAgo, useStyles } from "./ui";

const KEY = ["ai-bot", "version"];
const DAY = 24 * 3600_000;

function useVersion(refetchMs: number) {
  const get = useRpc(versionState);
  return useQuery({
    queryKey: KEY,
    queryFn: () => get({}),
    // While an update runs the plugin restarts; keep polling quickly until it settles.
    refetchInterval: (q) => ((q.state.data as VersionState | undefined)?.update?.state === "running" ? 3000 : refetchMs),
    retry: true,
  });
}

/** Header pill: current version, or the newer release when there is one. */
export function VersionChip({ active, onPress }: { active: boolean; onPress: () => void }) {
  const s = useStyles();
  const v = useVersion(10 * 60_000).data;
  if (!v) return null;
  const running = v.update?.state === "running";
  const fresh = v.updateAvailable && !running;
  const label = running ? `更新中 → ${v.update!.target}` : fresh ? `新版本 ${v.latest!.tag}` : `v${v.current}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`版本：${label}`}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        minHeight: 26,
        borderRadius: 13,
        borderWidth: 1,
        borderColor: fresh || active ? s.c.accent : s.c.border,
        backgroundColor: fresh ? s.c.accent : s.c.surface1,
        opacity: pressed ? 0.8 : 1,
      })}
    >
      {running ? <ActivityIndicator size="small" color={s.c.foregroundMuted} /> : null}
      <Text style={{ fontSize: 12, color: fresh ? s.c.accentForeground : s.c.foregroundMuted }}>{label}</Text>
    </Pressable>
  );
}

const SOURCE_LABEL: Record<VersionState["install"]["kind"], string> = { git: "GitHub 发布", directory: "本地目录（开发）", npm: "npm", unknown: "未知" };

/** 版本: installed vs latest release, release notes, and a confirmed one-click update. */
export function VersionPanel({ onBack }: { onBack: () => void }) {
  const s = useStyles();
  const qc = useQueryClient();
  const v = useVersion(60_000);
  const get = useRpc(versionState);
  const update = useRpc(versionUpdate);
  const [confirming, setConfirming] = useState(false);
  const refresh = useMutation({ mutationFn: () => get({ refresh: true }), onSuccess: (d) => qc.setQueryData(KEY, d) });
  const doUpdate = useMutation({
    mutationFn: (tag: string) => update({ tag }),
    onSuccess: () => {
      setConfirming(false);
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });

  const d = v.data;
  const running = d?.update?.state === "running";
  const recent = d?.update && d.update.state !== "running" && d.update.finishedAt && Date.now() - Date.parse(d.update.finishedAt) < DAY ? d.update : null;

  return (
    <ScrollView style={s.screen} contentContainerStyle={[s.page, { padding: s.compact ? 12 : 20, gap: 12 }]}>
      <View style={s.row}>
        <Btn label="返回" icon="ChevronLeft" small onPress={onBack} />
        <Text style={[s.h2, { flex: 1 }]}>版本与更新</Text>
      </View>
      {v.isLoading ? <Text style={s.muted}>加载中…</Text> : null}
      {/* During an update the plugin restarts and the call fails for a moment; that is expected. */}
      {v.error && !d ? <Notice tone="danger">{(v.error as Error).message}</Notice> : null}
      {d ? (
        <>
          <Section
            title="当前版本"
            right={<Btn label="检查更新" icon="RefreshCw" small busy={refresh.isPending} disabled={running} onPress={() => refresh.mutate()} />}
          >
            <Text style={s.body}>{`v${d.current}`}</Text>
            <Text style={s.muted}>
              {`安装来源：${SOURCE_LABEL[d.install.kind]}${d.install.revision ? ` · 提交 ${d.install.revision.slice(0, 7)}` : ""}`}
            </Text>
            <Text style={s.muted}>
              {d.latest ? `最新发布：${d.latest.tag}` : "最新发布：未知"}
              {d.checkedAt ? ` · ${timeAgo(d.checkedAt)}检查` : ""}
            </Text>
            {d.checkError ? <Notice tone="warning">{`${d.checkError}。稍后再点「检查更新」。`}</Notice> : null}
          </Section>

          {running ? (
            <Notice tone="info">
              {`正在更新到 ${d.update!.target}：Paseo 正在下载并安装依赖，约 1–2 分钟。完成后 ai-bot 会自动重启，期间机器人暂停收消息。`}
            </Notice>
          ) : null}
          {recent?.state === "done" ? <Notice tone="success">{`已从 ${recent.from} 更新到 ${recent.target}。界面没有变化的话，重新加载 App。`}</Notice> : null}
          {recent?.state === "failed" ? <Notice tone="danger">{recent.message ?? "更新失败。"}</Notice> : null}

          {d.updateAvailable && !running ? (
            <Section title={`新版本 ${d.latest!.tag}`}>
              {d.latest!.notes ? <Text style={s.body}>{d.latest!.notes.replace(/^## /gm, "")}</Text> : <Text style={s.muted}>这个版本没有附更新说明。</Text>}
              {!d.canUpdate ? (
                <Notice tone="warning">{d.cannotUpdateReason ?? "当前安装方式不支持在线更新。"}</Notice>
              ) : confirming ? (
                <>
                  <Notice tone="warning">
                    更新会影响这台电脑上所有使用 ai-bot 的人：插件重启约 1–2 分钟，期间机器人暂停收消息；已打开的会话会在下次空闲时重新打开。机器人配置、凭据和对话都保留。
                  </Notice>
                  <View style={s.wrap}>
                    <Btn label={`确认更新到 ${d.latest!.tag}`} kind="primary" busy={doUpdate.isPending} onPress={() => doUpdate.mutate(d.latest!.tag)} />
                    <Btn label="取消" onPress={() => setConfirming(false)} />
                  </View>
                </>
              ) : (
                <View style={s.wrap}>
                  <Btn label={`更新到 ${d.latest!.tag}`} kind="primary" icon="Download" onPress={() => setConfirming(true)} />
                </View>
              )}
              {doUpdate.error ? <Notice tone="danger">{(doUpdate.error as Error).message}</Notice> : null}
            </Section>
          ) : null}

          {!d.updateAvailable && d.latest && !running ? <Notice tone="success">{`已是最新版本（${d.latest.tag}）。每 6 小时自动检查一次。`}</Notice> : null}
        </>
      ) : null}
    </ScrollView>
  );
}
