// Deployment configuration only: where the server listens, where its data and
// mounts are, and its secrets. Everything about your network (machines,
// sites, metrics, the LAN) is in data/settings.json, see settings.ts.

const env = process.env;

function list(value: string | undefined, fallback: string[]): string[] {
  return value ? value.split(",").map((s) => s.trim()).filter(Boolean) : fallback;
}

export const CONFIG = {
  listenHost: env.HOLONET_LISTEN_HOST ?? "127.0.0.1",
  /** Names the server answers to whatever the settings say, for the first visit through a proxy. */
  allowedHosts: list(env.HOLONET_ALLOWED_HOSTS, []).map((h) => h.toLowerCase()),
  port: Number(env.HOLONET_PORT ?? 8095),
  /** File with a Grafana service account token (read-only alerts). */
  grafanaTokenFile: env.HOLONET_GRAFANA_TOKEN_FILE ?? "",
  /** vulnwatch API tokens: the read one (CVE details) and the VEX one ("not applicable" statements). */
  vulnwatchTokenFile: env.HOLONET_VULNWATCH_TOKEN_FILE ?? "",
  vulnwatchVexTokenFile: env.HOLONET_VULNWATCH_VEX_TOKEN_FILE ?? "",
  /** Optional GitHub token (read-only: pull requests, checks) for the state of the sessions' PRs. */
  githubTokenFile: env.HOLONET_GITHUB_TOKEN_FILE ?? "",
  /** Optional Home Assistant token (of a plain user): names of the LAN devices it knows. */
  haTokenFile: env.HOLONET_HA_TOKEN_FILE ?? "",
  /** Optional file with TG_BOT_TOKEN and TG_CHAT_ID: notices about passkeys. */
  telegramFile: env.HOLONET_TELEGRAM_FILE ?? "",
  /** Socket of the launcher (launcher/main.ts), which opens Claude sessions; without it there is no button. */
  launcherSocket: env.HOLONET_LAUNCHER_SOCKET ?? "",
  /** How long to wait for the launcher to do something... */
  launcherWaitMs: 100_000,
  /** ...and for how long after that what it had already started may still happen: longer than any program it runs is given. */
  launcherLateMs: 90_000,
  /** How long what it answers at once may take. */
  launcherSoonMs: 5_000,
  settleMs: 5_000,
  /** Bearer token the hooks on other machines send. */
  // "change-me" was in the example file: anybody can read it there, so it opens nothing
  hookToken: env.HOLONET_HOOK_TOKEN?.startsWith("change-me") ? "" : (env.HOLONET_HOOK_TOKEN ?? ""),
  /** Claude Code config dirs whose sessions/ registry is read. */
  claudeDirs: list(env.HOLONET_CLAUDE_DIRS, [`${env.HOME}/.claude`, `${env.HOME}/.claude-rc`]),
  /** /proc of the machine the registries belong to (mounted at /host/proc in Docker). */
  procDir: env.HOLONET_PROC_DIR ?? "/proc",
  dataDir: env.HOLONET_DATA_DIR ?? "./data",
  webDir: env.HOLONET_WEB_DIR ?? "./web/dist",
  refreshMs: 20_000,
  routeRefreshMs: 120_000,
  lanRefreshMs: 15 * 60_000,
  healthRefreshMs: 5 * 60_000,
  trendsRefreshMs: 10 * 60_000,
  prRefreshMs: 60_000,
  pullsRefreshMs: 60_000,
  worktreesRefreshMs: 10 * 60_000,
  quotasRefreshMs: 5 * 60_000,
  /** Hook sessions with no event for this long are shown as offline... */
  hookOfflineMs: 6 * 3600_000,
  /** ...and dropped after this long. */
  hookForgetMs: 24 * 3600_000,
};
