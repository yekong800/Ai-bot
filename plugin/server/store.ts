import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, ChatMapping, LogEntry } from "../shared/model";

/**
 * File storage under ~/.paseo/plugin-data/ai-bot-v2. Bot settings and secrets live in separate files;
 * the secrets file is owner-only (0600) and never leaves the daemon. (`ai-bot` belongs to an earlier,
 * unrelated plugin with the same id; its data is left untouched.)
 */
export class Store {
  readonly dir: string;
  private writes = new Map<string, Promise<void>>();

  constructor(dir = path.join(os.homedir(), ".paseo", "plugin-data", "ai-bot-v2")) {
    this.dir = dir;
  }

  private file(name: string) {
    return path.join(this.dir, name);
  }

  async readJson<T>(name: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await fs.readFile(this.file(name), "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
      throw error;
    }
  }

  /** Writes are serialized per file and land atomically through a temp file. */
  writeJson(name: string, value: unknown, mode = 0o644): Promise<void> {
    const previous = this.writes.get(name) ?? Promise.resolve();
    const next = previous.then(async () => {
      await fs.mkdir(path.dirname(this.file(name)), { recursive: true, mode: 0o700 });
      const tmp = `${this.file(name)}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(value, null, 2), { mode });
      await fs.rename(tmp, this.file(name));
      await fs.chmod(this.file(name), mode);
    });
    this.writes.set(name, next.catch(() => {}));
    return next;
  }

  // Bots -------------------------------------------------------------------

  async bots(): Promise<Bot[]> {
    return (await this.readJson<{ bots: Bot[] }>("bots.json", { bots: [] })).bots;
  }

  async saveBots(bots: Bot[]): Promise<void> {
    await this.writeJson("bots.json", { bots });
  }

  async updateBot(id: string, fn: (bot: Bot) => Bot): Promise<Bot> {
    const bots = await this.bots();
    const index = bots.findIndex((b) => b.id === id);
    if (index < 0) throw new Error("Bot 不存在");
    const next = { ...fn(bots[index]!), updatedAt: new Date().toISOString() };
    bots[index] = next;
    await this.saveBots(bots);
    return next;
  }

  // Secrets ------------------------------------------------------------------

  async secrets(id: string): Promise<Record<string, string> | null> {
    const all = await this.readJson<Record<string, Record<string, string>>>("secrets.json", {});
    return all[id] ?? null;
  }

  async saveSecrets(id: string, value: Record<string, string> | null): Promise<void> {
    const all = await this.readJson<Record<string, Record<string, string>>>("secrets.json", {});
    if (value) all[id] = value;
    else delete all[id];
    await this.writeJson("secrets.json", all, 0o600);
  }

  // Chat → agent mappings ----------------------------------------------------

  async mappings(botId: string): Promise<ChatMapping[]> {
    const all = await this.readJson<Record<string, ChatMapping[]>>("mappings.json", {});
    return all[botId] ?? [];
  }

  async saveMappings(botId: string, list: ChatMapping[] | null): Promise<void> {
    const all = await this.readJson<Record<string, ChatMapping[]>>("mappings.json", {});
    if (list) all[botId] = list;
    else delete all[botId];
    await this.writeJson("mappings.json", all);
  }

  // Message log ----------------------------------------------------------------

  async logs(botId: string, limit = 200): Promise<LogEntry[]> {
    const list = await this.readJson<LogEntry[]>(path.join("logs", `${botId}.json`), []);
    return list.slice(-limit).reverse();
  }

  /** Inserts or replaces an entry by id; keeps the newest 1000 entries within 7 days. */
  async putLog(botId: string, entry: LogEntry): Promise<void> {
    const name = path.join("logs", `${botId}.json`);
    const list = await this.readJson<LogEntry[]>(name, []);
    const index = list.findIndex((e) => e.id === entry.id);
    if (index >= 0) list[index] = entry;
    else list.push(entry);
    const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
    const kept = list.filter((e) => Date.parse(e.at) >= cutoff).slice(-1000);
    await this.writeJson(name, kept);
  }

  async removeLogs(botId: string): Promise<void> {
    await fs.rm(this.file(path.join("logs", `${botId}.json`)), { force: true });
  }

  // Misc --------------------------------------------------------------------

  async meta(): Promise<{ lastOwner: string | null }> {
    return this.readJson("meta.json", { lastOwner: null });
  }

  async saveMeta(value: { lastOwner: string | null }): Promise<void> {
    await this.writeJson("meta.json", value);
  }
}
