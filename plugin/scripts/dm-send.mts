/**
 * Manual 私信 test through the plugin's real code path.
 *   npx tsx scripts/dm-send.mts <account-name> <recipient> <text> [--send]
 * Without --send it only builds the draft (looks the recipient up), nothing is sent.
 */
import { DmService } from "../server/dm/service";
import { Store } from "../server/store";

const [accountName, to, text, flag] = process.argv.slice(2);
if (!accountName || !to || !text) throw new Error("usage: dm-send.mts <account-name> <recipient> <text> [--send]");
const store = new Store();
const dm = new DmService(store, () => store.bots(), () => null);
const accounts = await store.readJson<{ id: string; name: string }[]>("dm-accounts.json", []);
const account = accounts.find((a) => a.name === accountName);
if (!account) throw new Error(`no 私信 account named ${accountName}; have: ${accounts.map((a) => a.name).join(", ")}`);
const draft = await dm.prepare(account as never, "cli-test", process.cwd(), { to: [to], text });
console.log(JSON.stringify(draft, null, 1));
if (draft.ok && flag === "--send") {
  const out = await dm.send(account as never, "cli-test", draft.draft.id, "命令行测试");
  console.log(JSON.stringify(out, null, 1));
}
