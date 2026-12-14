import type { PaseoApi } from "@getpaseo/client";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { DmMcpServer } from "./server/dm/mcp";
import { DmService } from "./server/dm/service";
import { BotManager } from "./server/manager";
import { initModules } from "./server/modules";
import { ScanSessions } from "./server/scan";
import { Store } from "./server/store";
import { VersionService } from "./server/version";
import {
  beginScan,
  buddyChat,
  checkBotHealth,
  checkDirectory,
  createBot,
  getBot,
  listBots,
  listProviders,
  pollScan,
  reconnectBot,
  removeBot,
  replaceCredentials,
  rescanBot,
  resetChat,
  setBotEnabled,
  testCredentials,
  updateBot,
} from "./shared/rpc";
import { dmAuthBegin, dmAuthPoll, dmRemoveAccount, dmSetAgent, dmState, dmUpdateSettings } from "./shared/dm";
import { versionState, versionUpdate } from "./shared/version";

const NATIVE_TOOL_PROVIDERS = new Set(["claude", "codex"]);

export default function contribute(server: PluginServerContext) {
  initModules((server as unknown as { directory?: string }).directory);
  const store = new Store();
  const scans = new ScanSessions();
  const manager = new BotManager(store, scans);

  // Kinyo Buddy's plugin host passes a Paseo connection at startup (not in the 0.15.3 typings), so bots
  // can connect before anyone opens the screen. Handlers attach theirs too, as a fallback.
  manager.attachPaseo((server as unknown as { paseo?: PaseoApi }).paseo);
  const withPaseo =
    <I, O>(fn: (input: I) => Promise<O>) =>
    async (input: I, ctx: PluginHandlerContext) => {
      manager.attachPaseo(ctx.paseo);
      return fn(input);
    };

  server.handle(listBots, withPaseo(() => manager.list()));
  server.handle(getBot, withPaseo(({ id }) => manager.get(id)));
  server.handle(createBot, withPaseo(({ draft }) => manager.create(draft)));
  server.handle(updateBot, withPaseo(({ id, patch }) => manager.update(id, patch)));
  server.handle(setBotEnabled, withPaseo(({ id, enabled }) => manager.setEnabled(id, enabled)));
  server.handle(reconnectBot, withPaseo(({ id }) => manager.reconnect(id)));
  server.handle(buddyChat, withPaseo(({ id }) => manager.buddyChat(id)));
  server.handle(checkBotHealth, withPaseo(({ id }) => manager.checkHealth(id)));
  server.handle(removeBot, withPaseo(({ id, archiveAgents }) => manager.remove(id, archiveAgents)));
  server.handle(replaceCredentials, withPaseo(({ id, credentials }) => manager.replaceCredentials(id, credentials)));
  server.handle(testCredentials, withPaseo(({ channel, credentials }) => manager.test(channel, credentials)));
  server.handle(resetChat, withPaseo(({ id, chatKey }) => manager.resetChat(id, chatKey)));
  server.handle(listProviders, withPaseo(() => manager.providers()));
  server.handle(checkDirectory, withPaseo(({ path }) => manager.checkDirectory(path)));
  server.handle(rescanBot, withPaseo(({ id, scanSessionId }) => manager.rescan(id, scanSessionId)));
  server.handle(beginScan, withPaseo(() => scans.begin()));
  server.handle(
    pollScan,
    withPaseo(async ({ sessionId }) => {
      const s = await scans.poll(sessionId);
      return {
        state: s.state,
        appId: s.result?.appId ?? null,
        platformName: s.result?.platformName ?? null,
        ownerName: null,
        error: s.state === "error" ? s.error : null,
        check: s.result?.check ?? null,
        existingBot: s.result ? await manager.botForApp(s.result.appId) : null,
      };
    }),
  );

  const startup = server as unknown as { paseo?: unknown; directory?: string };
  // 私信 ----------------------------------------------------------------------
  const dm = new DmService(store, () => store.bots(), () => manager.paseo);
  const dmMcp = new DmMcpServer();
  server.handle(dmState, withPaseo(() => dm.state()));
  server.handle(dmAuthBegin, withPaseo(({ botId, owner }) => dm.authBegin(botId, owner)));
  server.handle(dmAuthPoll, withPaseo(({ sessionId }) => dm.authPoll(sessionId)));
  server.handle(dmRemoveAccount, withPaseo(({ id }) => dm.removeAccount(id)));
  server.handle(dmUpdateSettings, withPaseo((patch) => dm.updateSettings(patch)));
  server.handle(dmSetAgent, withPaseo(({ agentId, enabled, accountId, who }) => dm.setAgent(agentId, enabled, accountId, who)));

  // The daemon is shared by several people: tools go only to sessions whose owner turned 私信 on.
  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    manager.attachPaseo(paseo);
    if (request.purpose === "history") return;
    const account = await dm.accountForAgent({ agentId: request.agentId, cwd: request.cwd, labels: request.labels }).catch(() => null);
    if (!account) return;
    const tools = dm.tools(account, Boolean(request.labels["ai-bot/bot"]));
    // Claude Code and Codex take plugin tools natively; other providers (e.g. Team Work's DeepSeek bridge)
    // ignore them, so those get the same tools as a local MCP server.
    if (NATIVE_TOOL_PROVIDERS.has(request.provider)) {
      console.log(`[ai-bot] 私信 tools → agent ${request.agentId} (${account.name}, ${request.provider})`);
      return { ...request, tools: [...request.tools, ...tools] };
    }
    await dmMcp.start();
    const url = dmMcp.bind({ id: request.agentId, cwd: request.cwd, title: request.title }, tools);
    console.log(`[ai-bot] 私信 MCP → agent ${request.agentId} (${account.name}, ${request.provider})`);
    return { ...request, mcpServers: { ...request.mcpServers, "ai-bot-dm": { type: "http", url, alwaysLoad: true } } };
  });

  // 版本 ----------------------------------------------------------------------
  const version = VersionService.readCurrent(startup.directory).then((current) => {
    const service = new VersionService(store, current);
    service.start();
    return service;
  });
  server.handle(versionState, async ({ refresh }) => (await version).state(refresh));
  server.handle(versionUpdate, async ({ tag }) => (await version).update(tag));

  void manager.startAll().then(() => console.log(`[ai-bot] server ready (paseo at startup: ${startup.paseo ? "yes" : "no"}, dir: ${startup.directory ?? "?"})`));

  return async () => {
    removeOpenHook();
    (await version).stop();
    await dmMcp.stop();
    await manager.stopAll();
  };
}
