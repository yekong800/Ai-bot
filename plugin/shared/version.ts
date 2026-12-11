import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Where releases are published: tags vX.Y.Z on this GitHub repo, plugin in its `plugin/` folder. */
export const RELEASE_REPO = "yekong800/Ai-bot";

export const InstallKindSchema = z.enum(["git", "directory", "npm", "unknown"]);
export type InstallKind = z.infer<typeof InstallKindSchema>;

export const UpdateRecordSchema = z.object({
  state: z.enum(["running", "done", "failed"]),
  target: z.string(),
  from: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  message: z.string().nullable(),
});
export type UpdateRecord = z.infer<typeof UpdateRecordSchema>;

export const VersionStateSchema = z.object({
  /** Version of the running plugin (package.json), e.g. "0.2.0". */
  current: z.string(),
  install: z.object({
    kind: InstallKindSchema,
    /** Git remote, directory path or npm package. */
    source: z.string().nullable(),
    revision: z.string().nullable(),
  }),
  latest: z.object({ tag: z.string(), notes: z.string().nullable() }).nullable(),
  updateAvailable: z.boolean(),
  checkedAt: z.string().nullable(),
  checkError: z.string().nullable(),
  canUpdate: z.boolean(),
  cannotUpdateReason: z.string().nullable(),
  update: UpdateRecordSchema.nullable(),
});
export type VersionState = z.infer<typeof VersionStateSchema>;

/** Installed vs latest release. `refresh` asks GitHub now instead of using the last check. */
export const versionState = defineRpc({
  name: "version.state",
  input: z.object({ refresh: z.boolean().optional() }),
  output: VersionStateSchema,
});

/** Update this daemon's ai-bot to a released tag. The plugin restarts; poll version.state for the result. */
export const versionUpdate = defineRpc({
  name: "version.update",
  input: z.object({ tag: z.string().regex(/^v\d+\.\d+\.\d+$/) }),
  output: z.object({ ok: z.literal(true) }),
});
