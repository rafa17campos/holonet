# holonet

A live tactical map of a homelab, drawn as a pixel-art galaxy. It shows the
hosts, the containers on each one, their vulnerabilities and pending updates,
the public routes, the firing alerts, and every Claude Code session (and
whether Remote Control is on for it).

## How the galaxy maps to the homelab

The map has fixed places; in **Settings (⚙)** you choose which of your
machines stands in each one. A machine with no place still shows in the panel
and in text mode, and its pilots stand next to the pod.

| Place on the map | Meant for |
|---|---|
| **Home** (dashed outline) | the machines at home |
| Jedi base (walls) | a host whose VM is the bridge (a Hyper-V or Proxmox box) |
| Command bridge, at the holotable | the machine holonet runs on: everything running on it lives in this room; the wall screen shows its last 24 h of CPU and RAM and when its disk fills up |
| Computer room, red-eyed terminal | a box of its own, such as the NAS |
| Hangar: the freighter, and its copilot standing by it | a desktop and a VM of it; engine glow = CPU/GPU load |
| Pod, floating outside home | a laptop that comes and goes; lights up when it is on or has sessions |
| Planets 1 and 2 | remote servers, with their units on the surface |
| Outer Rim gate | the internet: one beacon per watched site |
| Hyperspace lanes | links from home to the planets |
| Radar room | the devices of the home network |

| Unit | Meaning |
|---|---|
| Rebel pilot | a Claude Code session (see "The pilots' office" below) |
| Protocol droid | user-facing apps |
| Astromech | data: databases, caches, sync |
| Probe droid | monitoring and observability |
| Imperial trooper | edge: proxies, tunnels, CrowdSec, socket proxies |
| Bounty hunter | scrapers and downloaders |
| BB-8 | Hermes |
| Jawa | anything no rule matches (see `FACTION_RULES` in `server/settings.ts`; pick a type for a container from its card) |
| Sith fighter | a container with a CVE **to deal with** (parked on its card; see below) |
| Sith lord | firing Grafana alerts on that host |
| Sith ship adrift by the gate | firing alerts that belong to no machine (no `host` or `instance` label that names one); they have a group of their own in the panel |
| Yellow ▲ | an image update is available (WUD) |
| Imperial blockade | routes failing TLS from home: the LaLiga blocking of Cloudflare IPs, not an outage |

Containers with something to look at (stopped, a critical CVE with a
patch or one being exploited, an update) get a card that says what it is; the healthy ones stand
below in formation, one row per kind, always with their names. When a
machine's WUD stops reporting, its last known containers stay, greyed out,
with how old the data is.

A critical CVE with a patched package is not always something to do: what
counts is whether there is an image that has it (`shared/fix.ts`).

| Case | Shown | What it says |
|---|---|---|
| WUD knows a newer image | red, Sith fighter | update; it *may* bring the fix (the new image is not scanned) |
| The image is built on the machine | red, Sith fighter | rebuild it |
| Already on the newest image | amber | wait for a new image |
| Its update is put off | amber | the update is put off |
| A CVE of any severity in CISA's KEV catalogue | red, Sith fighter | it is being exploited, and which of the above applies |

An image counts as built on the machine when Docker has no registry digest for
it. With the containerd image store every image has one, so there it is a plain
name (`app`, not `owner/app`) with a tag that is no version and that WUD finds
in no registry. An official image with a moving tag could pass for one if its
registry stops answering WUD.

What moves means something: a shuttle flies from the gate to a machine when a
container is deployed or comes back, smoke rises from a machine above 90 %
CPU, and nothing moves with reduced motion.

### The pilots' office

Every room with sessions has a small office; the pilots move about it as
their sessions change:

| Where | Session |
|---|---|
| At a console, with its title, project, state and how long | working (cyan screen, blinking square) or waiting for you (gold `!`, listed first) |
| In the *Free* list below, standing, with its title | free: it finished its turn |
| In the same list, sitting, with a `z` | free for more than 2 hours, or no signal (6 h without news: ghost) |
| At the end of the list, as a ghost | ended |

When a state changes the pilot gets up and walks to its new spot (it jumps
there with reduced motion). The `RC` tag of a console says whether Remote
Control is on (blue), off (red, crossed) or unknown (dashed). Clicking a
pilot opens the session's card, with a direct link to it on claude.ai when
Remote Control is on, and its pull request.

### Finding out quickly

- **Since your last visit**: after 30 minutes away, a summary of what happened
  meanwhile (alerts, finished missions, deployments, new devices). The time of
  the last visit is kept per browser.
- **Search** (`/` or Ctrl+K): machines, containers, sessions, sites, devices,
  alerts, pull requests, worktrees, backups, sources and what happened.
- **Copy task for Claude**, on containers with a problem and on alerts: copies a
  prompt with the context, to paste in a session.
- **Put off** (☾) an alert or an update until a date, until the next version or
  until the alert resolves, with a reason: it leaves every view and count and
  waits in a folded list, from where it can be brought back. Only owners can,
  it is written to the audit log, and it changes nothing outside holonet:
  Grafana, Telegram and WUD go on as they were.
- **Hand to Claude** (optional, see below): opens that session on the server,
  confirmed with a passkey. holonet itself never updates or restarts anything.

## Quick start

You need Docker with Compose (the image is `ghcr.io/rafa17campos/holonet`, for
amd64), a Prometheus that scrapes your machines (node_exporter or
windows_exporter, and [WUD](https://getwud.github.io/wud/) for the
containers), a Grafana for the alerts, and a reverse proxy with https in front.

WUD only tells of the containers that are running, so by default one that stops
just disappears. Set `WUD_WATCHER_<NAME>_WATCHALL=true` in each WUD to have the
stopped ones on the map, marked as such, until you remove them.

```sh
mkdir -p ~/docker/holonet/data ~/docker/docker-compose/holonet
cp deploy/docker-compose.yml ~/docker/docker-compose/holonet/
cp deploy/env.example ~/docker/docker-compose/holonet/.env   # edit it: listen address, the name you will open it by, tokens, time zone
chmod 600 ~/docker/docker-compose/holonet/.env
docker compose --project-directory ~/docker/docker-compose/holonet up -d
docker exec -it holonet node server/auth.ts set-password <user>
```

Open it at its https address (the name must be in `HOLONET_ALLOWED_HOSTS`, or
the answer is 421), log in, and fill in the sources and the
machines in **Settings (⚙)**. Add a passkey first (see [Accounts](#accounts)):
the addresses that get a stored token (Grafana's, for one) are only saved with
it. Everything else (CVEs, pull requests, LAN,
Telegram, the launcher) is optional and stays off until it is set up.

## Data sources

All read-only.

- **Prometheus**: node and windows exporters, OpenHardwareMonitor (GPU),
  `wud_containers` (containers and updates per Docker host), `vulnwatch_*`
  (CVEs per container), cloudflared tunnel connections. Each machine names its
  jobs and WUD watcher in the settings. Also, each optional: restic backups and
  checks, SMART disks, Tailscale key expiry, web certificates, one row per certificate, and
  pending reboots (`node_reboot_required`, from `apt_info.py` of the
  node_exporter textfile collectors; on Debian, the package
  `prometheus-node-exporter-collectors`). They make the *Backups, disks,
  expiries and reboots* list (`server/health.ts`). One that was there and has been
  missing for 12 minutes, or whose query fails for that long, turns amber and says *no data*
  and from when the last are, for 14 days; after that it is taken for something you no longer
  have. And the last 24 hours of
  every machine with a forecast of when its disk fills up, from the slope of
  the last 14 days (`server/trends.ts`): without new numbers it says from when it is, and
  after 6 hours that there is no data.
- **Grafana** alert API: firing and pending alerts. Without a token it is off.
- **Local session registries** (`~/.claude/sessions`, `~/.claude-rc/sessions`
  of the machine holonet runs on): every live session there, with or without
  Remote Control, plus its transcript for the first prompt, last prompt,
  last PR and, while it waits for you, the command or question it is about
  (shown, but only the tool's name goes to the event log).
- **GitHub** (optional, a read-only token): whether the pull request of a session
  is open, merged or closed, and its checks, plus every open pull request in
  the repositories you own (only the ones the token can see). The ones that
  need you get a chip: no session is at work on them and they are red, in
  conflict, or green and ready to merge. Without a token the cards just link
  to it.
- **Worktrees** (optional, through the launcher): what each Claude session left
  behind on disk, see "Forgotten worktrees".
- **Quotas** (optional, through the launcher): what is spent of the plans of
  Claude Code, Codex and Antigravity, see "Quota used".
- **Hooks** on other machines post session events to `/api/hook`. Up to 50
  machines and 200 sessions each are kept; yours in the settings go first.
- **vulnwatch API** (optional, `vulnwatchUrl` in the settings): the CRITICAL
  and HIGH findings of each container with what each one is (its title, in
  English) and their fixed versions, and the
  "not applicable" marks (`/v1/report`, cached 20 s). Marks are the only
  writes holonet sends anywhere (see below).
- **Site probes**: a GET to each watched URL every 2 minutes. Anything below
  500 counts as up, because Access redirects and logins mean the route works.
- **Home Assistant** (optional, `homeAssistantUrl` in the settings and
  `HOLONET_HA_TOKEN_FILE`): name, maker, model and area of the LAN devices it
  knows, matched by MAC on every scan (`server/homeassistant.ts`). It only lists
  two registries, so use the token of a plain user, not an administrator's.
- **What a device showed before**: names, services and ports of earlier scans stay
  on its card, a vague type never replaces a better earlier one, and
  `lan-presence.json` counts how often it answers, by hour of the day (of the
  time zone in `TZ`; UTC without one).
- **Home LAN scan** (`server/lan.ts`, every 15 minutes, first one 10 s after
  start) from the server's network, unprivileged and with no extra tools: a
  TCP connect to port 80 of every address of the home network in the
  settings (empty turns it off; only 10/8, 172.16/12, 192.168/16 and 100.64/10
  are taken) so the kernel ARPs them, then
  `/proc/net/arp`; mDNS (legacy unicast), SSDP/UPnP and NetBIOS names; about 30
  common TCP ports with the page title, TLS certificate and SSH banner; the
  maker from the MAC prefix (Wireshark's `manuf`, downloaded to the data dir
  and refreshed monthly). Rules in `classify()` turn that into a kind and a
  `what` code the client words in es/en. Devices are kept 30 days after they
  were last seen (`lan.jsonl`, one line per device when it changes or every 6
  h); a MAC never seen before logs a `lan_new` event (not on the first scan).
  On the map they are the **radar room** (bottom right; at the end on phones):
  one pixel icon per kind of device with its name, new devices first with a
  blinking gold mark, devices not seen now in grey. From a device's card you
  can say what it is: a name, a type, the machine it is, a note. A device you
  have described is not news any more.

A source that is set up and does not answer gets a chip, on the phone too:
"All clear" is only said when everything was asked and everything answered.

## Settings

Everything about your network lives in `settings.json` in the data folder,
and is edited from the interface: the ⚙ button (sources, machines, watched
sites, processes outside Docker, container types, accepted names) and the
**Edit** button on the cards of a machine, a container or a LAN device. The
code ships with none of it; a new install starts empty.

- A save sends the whole document with the revision it started from; if
  somebody saved in between, the server answers 409 and nothing is lost.
- It is validated (URLs, ids, addresses, places, references between machines,
  sites and labels) and written atomically; the previous version is kept as
  `settings.json.prev`.
- Saves are only accepted from holonet's own page (an `Origin` with the same
  host and an `X-Holonet-Write` header, which no other site can send without
  a CORS preflight the server never answers) and from an owner, see
  Accounts.
- A save that would send a stored token (Grafana's, vulnwatch's, Home
  Assistant's) to another address is confirmed with a passkey, for those very
  addresses, and told on Telegram if that is set up.
- `localhost`, `127.0.0.1`, the listen address and the names in
  `HOLONET_ALLOWED_HOSTS` are always accepted, and a
  save that would shut out the name you are using is refused, so a mistake in
  the accepted names cannot lock you out.

A machine that always runs with its memory nearly full (a hypervisor with
fixed-size VMs) can have its own **normal RAM** (50 to 99 %): its gauge only turns
amber above that.

## Accounts

Nothing is shown without logging in, with a passkey (the device's
fingerprint, face or PIN) or a user and password. Open holonet at its https
address: browsers drop the session cookie over plain http, except on
localhost. Accounts are only made on the server's machine, never from the
page:

```sh
docker exec -it holonet node server/auth.ts set-password <user>   # create, or change the password
docker exec holonet node server/auth.ts set-role <user> owner|agent
docker exec holonet node server/auth.ts invite <user>              # one-time code to add a passkey
docker exec holonet node server/auth.ts list
docker exec holonet node server/auth.ts remove <user>
```

An **owner** can do everything; an **agent** looks and marks CVEs, but does not
touch the settings. The first account is an owner and later ones agents until
`set-role` says otherwise; **accounts made before roles existed are agents**, so
run it once for yours after updating. Give each person and each agent (an
assistant that triages CVEs, say) an account of its own: the audit log and
every mark say who did it, and `remove` ends that account's sessions at once.

To add the first passkey, log in, open **Settings → Add a passkey** and type
the code `invite` prints (once, 10 minutes, five tries). For the next ones no
terminal is needed: **Add another device** asks for a passkey you already have
and shows a code to type on the other one. Removing a passkey is confirmed
with a passkey too, so a stolen password or a browser left open is not enough
to leave one behind or take yours away. If you lose them all, `invite` is the
way back. A passkey only works at the address it was made at: with more than one
name, make one for each (get the code with **Add another device** at the address
that has one, and type it at the other in **Settings → I have a code**). The list
says which address each is for; one made by an older version says it after its
next use. The same place lists the devices logged in and closes them.

With `HOLONET_TELEGRAM_HOST_FILE` (a file with `TG_BOT_TOKEN=` and
`TG_CHAT_ID=` lines, and `TG_TOPIC_ID=` for a topic of a group) every passkey added or removed and every
change of the addresses that get stored tokens is told on Telegram.

Passwords need 8 characters or more and are stored as scrypt hashes in
`holonet.db` (mode 600) in the data folder, with the public half of the
passkeys. A login gives an HttpOnly, Secure, SameSite=Strict cookie: owners
stay in for 30 days since their last visit (180 at most), agents for 12 hours.
Sessions survive restarts (only their hashes are kept); a new password
closes all of them, and removing a passkey closes the ones it opened. After 5 failed passwords every attempt waits 2, 4, 8…
seconds (up to 15 minutes), whoever it is for; passkeys still work. Logging in
forgets the failures of that account only; the rest are forgotten all at once,
after a day without any. Logins, failures, saves and
marks go to the audit log.

## Giving tasks to Claude

**Hand to Claude**, next to *Copy task for Claude*, opens a Claude Code session
on the server about an alert, a container (its status, fixable CVEs and update)
or all the pending updates. The session investigates and proposes; it has Remote
Control on, so you follow it on claude.ai or in the app. Off by default: without
the launcher there is no button.

holonet runs in a container and cannot open sessions, so a small program on the
host does it, `launcher/main.ts` (Node 24 or newer, no dependencies). To
install it as a systemd user service:

```sh
launcher/install.sh ~/projects/homelab    # the folder the sessions open in
```

Claude Code must already trust that folder (open it there once). The script
finds Node (nvm included, so updating it needs nothing) and Claude Code,
writes `~/.config/holonet/launcher.env` and says which line to add to
holonet's `.env`. `launcher/install.sh --remove` undoes it. More options are in
`deploy/launcher.env.example`.

What keeps it in bounds:

- only an **owner** can launch, and every launch is confirmed with a **passkey**
  for that very task: an open browser or a stolen password is not enough;
- the page names the thing, holonet looks up the facts and the launcher checks
  their shape and writes the prompt from a template: **no free text** goes in.
  Alert texts do come from outside: they are marked as data in the prompt, cut
  to 120 characters each, and only the ten worst go in;
- sessions run with `--permission-mode manual` unless you choose another, never
  with the default of the machine. Manual asks for nearly every command; with
  `LAUNCHER_PERMISSION_MODE=auto` in `launcher.env` a classifier lets the safe
  ones through and stops the risky ones, and the prompt still tells Claude to
  wait for your OK before changing anything. `bypassPermissions` is refused.
  Rules you have *allowed* in Claude Code's own settings still apply, so keep
  those few;
- the launcher listens on a Unix socket only you can open, with at most 3
  sessions at once and 10 launches an hour, and only closes sessions it opened;
- every launch goes to the audit log and, if configured, to Telegram. One that takes too
  long is *not known yet* until holonet finds its session in the launcher's list, or
  sees that there is none. After an hour without an answer it stays unknown.

A launcher that is set up but stopped, or older than holonet, is one of the data
sources that do not answer. If you no longer use it, take `HOLONET_LAUNCHER_HOST_DIR`
out of holonet's `.env`.

The templates are in `launcher/templates` (`alert`, `container` and `updates`,
in `es` and `en`). To change them, copy the ones you want to a folder of yours,
set `LAUNCHER_TEMPLATES` to it, and keep `{{facts}}` where the facts go. What
Claude should know about your network belongs in the `CLAUDE.md` of
`LAUNCHER_WORKDIR`.

## Merging pull requests

With the launcher running and `LAUNCHER_MERGE=your-github-user` in
`~/.config/holonet/launcher.env`, the open pull requests that are green, without
conflicts, not a draft and with no session at work on them get a **Merge**
button, on the map, in the console (`M`) and on phones. It squashes the pull
request into one commit and, unless you untick it, deletes its branch. List in `LAUNCHER_DEPLOYS` the
repositories where a merge into `main` goes to production (`you/app#release` for
another branch), and the button says so first, next to the branch it goes into.

- only an **owner** can merge, and every merge is confirmed with a **passkey**
  for that very commit and target branch: if either changed since, it is refused;
- the GitHub token of holonet stays read-only. The launcher merges, with the
  `gh` of your user and its login, only in the repositories of the owners you
  listed, and asks GitHub again whether it is ready before doing it;
- the button and its dialog say who wrote it. One that comes from a fork, which anybody can
  open, says so and is not merged from here unless `LAUNCHER_MERGE_FORKS=1`;
- at most 10 merges an hour (`LAUNCHER_MAX_MERGES`);
- the passkey is checked by holonet, not by the launcher: for whoever gets into the container
  or into your user on the host, the limits above are the only ones;
- even when ticked, the branch stays when another open pull request builds on it (deleting it
  would close that one), when it got newer commits, or when it is in a fork;
- things wait their turn in the launcher, and nothing is started once holonet has stopped
  waiting (100 s). When it is not known how a merge that had started went, the page says
  so and holonet asks GitHub until it knows; the audit log and Telegram get it then. It
  stays unknown when GitHub does not say for an hour, when it is still in a merge queue
  after a day, and when the launcher is older than holonet and may still do it;
- what GitHub refuses is shown in its own words. A login of `gh` without the
  `workflow` scope, for instance, may not merge changes to workflows;
- every merge goes to the audit log and, if configured, to Telegram.

## Forgotten worktrees

Claude Code can give each session a git worktree of its own, and they pile up.
With the launcher running and `LAUNCHER_REPOS` in `~/.config/holonet/launcher.env`
(folders with git repositories, `:` between them), the **Systems** tab lists
them with the session and the pull request each one was for and the space
deleting it would free (files shared with a cache through hard links do not
count).

The ones under *Nothing pending* have no session, no lock, nothing uncommitted,
no commit that is only there (a merged pull request at the same commit counts
as elsewhere), no open pull request, and nobody has touched them in 3 days.
Whether there is a pull request is asked to GitHub: when it has not said for 35
minutes, or without a token (see Settings), the worktree is marked *PR not
known* and is never among them. Nor is any once the launcher has been silent
for that long: they stay listed, as they were. One whose repository is not on GitHub has none. Files git
ignores, a local `.env` for instance, are not looked at: check before deleting.
From 5 GB on there is a chip about it. holonet only tells; `git worktree remove
<folder>` is yours to run.

## Quota used

With the launcher running and `LAUNCHER_QUOTAS=claude,codex,agy` in
`~/.config/holonet/launcher.env` (the ones you use; `codex=/path/to/codex` when
it is not in the PATH), the **Fleet** tab, the phone's home and the console
show how much is spent of each plan's 5-hour and weekly limits and when they
start again. On the map they are fuel, piped to the bridge: a tank per tool with
what is left of its 5 hours, and a store with a rack per tool for its week, a
barrel for each 10 %. Both are split when a tool's groups of models have separate
limits, and a tanker comes to fill what starts again.
With two or more tools answering, a headline says who to give the next job to:
of those with more than a quarter left now, the one with the most to spare over
an even pace on its longest limit, which would otherwise go to waste. It is worked out
from the last reading; none is kept. The mark on each bar is where spending evenly until then would have
it: a bar that goes past its mark is being used too fast, and the note next to it (on
the map, its tooltip) says by how many points. From 90 % used on
there is a chip about it. The launcher reads its file, and its own code, only
when it starts: after changing one or updating holonet,
`systemctl --user restart holonet-launcher` (the open sessions go on).

Every 5 minutes the launcher runs each program and asks it, without sending any
prompt: it uses none of the quota, and holonet never sees a credential. The
interfaces are not documented (`get_usage` of Claude Code, `account/rateLimits/read`
of Codex's app server, `agy usage --json`), so an update may break one: its row
then says it is not answering and from when the last numbers are, and there is
a chip if it goes on for more than a few minutes.

## CVEs and "not applicable"

With vulnwatch's URL in the settings and its tokens mounted, the card of a
container lists its CRITICAL and HIGH CVEs (the HIGH ones folded) with the
installed version and the one that fixes each, or "no fix yet", and whether
WUD offers an update. **Not applicable** opens a short form:

- **why**: one of the five OpenVEX justifications (the code never runs, an
  attacker cannot reach it, already mitigated, the vulnerable code is not
  there, the component is not there), each explained in the form;
- **applies to**: this image, future versions included, or the package in
  every image;
- an optional **note** (the OpenVEX `impact_statement`): say why.

holonet stores nothing: vulnwatch keeps the marks as a standard OpenVEX
document (the same file works with `trivy --vex`) and applies them itself,
so a marked CVE leaves its counts, its metrics (the Sith fighters and the
CVE chip here), its Grafana alerts and the summary Hermes
reads. Marked CVEs are listed apart in the card with the reason, who marked
them and when; **Undo** removes the statement. Counts on the map follow once
Prometheus scrapes vulnwatch again (a minute or two); the card changes at
once.

Any account can mark, agents too (see Accounts); the account name
goes into the statement as its author and into the audit log. Without the
VEX token the list is read-only. holonet's server is the only holder of
vulnwatch's tokens: the page never sees them.

### Marking from a script or an agent

Give every agent its own account, so its marks can be told apart and undone
together, and have it go through holonet's API instead of vulnwatch's (that
keeps the login, the audit log and the author). A login is a JSON POST from
holonet's own origin:

```sh
U=https://holonet.example.org; J=$(mktemp)
H=(-H "Origin: $U" -H "X-Holonet-Write: 1" -H "Content-Type: application/json")
# log in (the password from a file only the agent can read)
jq -n --arg p "$(cat ~/.config/holonet/agent.password)" '{user:"agent",password:$p}' |
  curl -s -c "$J" "${H[@]}" --data-binary @- "$U/api/login"
# what a container has
curl -s -b "$J" "$U/api/vulns?host=server1&container=webapp" | jq '.findings[:5], .assessed'
# mark one (package and vulnerability exactly as listed; scope image|package)
curl -s -b "$J" "${H[@]}" -X POST "$U/api/vex" -d '{
  "vulnerability": "CVE-2026-12345", "host": "server1", "container": "webapp",
  "package": "libfoo", "scope": "image",
  "justification": "vulnerable_code_not_in_execute_path",
  "impactStatement": "Why, with links"}'
# undo: the statement id from .assessed[].statement.id
curl -s -b "$J" "${H[@]}" -X DELETE "$U/api/vex" -d '{"id": "<statement id>", "host": "server1", "container": "webapp"}'
curl -s -b "$J" "${H[@]}" -X POST "$U/api/logout" -d '{}'; rm -f "$J"
```

Only mark with a concrete reason in the note; anything doubtful is for a
person to decide.

## Layout

```
server/   Node 26 (type stripping, no runtime dependencies): collectors, state, API
shared/   types shared by server and web
web/      Vite + TypeScript canvas client, Spanish and English
launcher/ optional program for the host: opens the Claude Code sessions asked for
hooks/    Claude Code hooks for other machines (Python and PowerShell)
deploy/   docker-compose, env example and deploy script
```

API:

- open: `GET /api/me` (who is logged in) and `GET /healthz`;
- with a login (401 without it): `GET /api/state` (JSON, gzip), `GET /api/stream` (server-sent
  events), `GET /api/settings`, `GET /api/vulns?host=&container=` (CVEs of a
  container from vulnwatch), `GET /api/trends` (last 24 h and disk forecasts),
  `GET /api/digest?since=<ms>` (what happened since then), `GET /api/account` (own devices and passkeys);
- from holonet's own page (`Origin` + `X-Holonet-Write: 1` + JSON):
  `POST /api/login`, `/api/logout`, `/api/passkey/login/options` and
  `/api/passkey/login`; with a login `POST`/`DELETE /api/vex` (mark / undo "not
  applicable"), `POST /api/passkey/add/options`, `/api/passkey/add`,
  `/api/passkey/confirm/options`, `/api/passkey/invite`, `/api/passkey/remove`
  and `/api/account/forget`; owners only, `PUT /api/settings`, `POST`/`DELETE /api/snooze` (put off / bring back), `GET`/`POST
  /api/jobs` and `POST /api/jobs/close` (tasks for Claude), `POST /api/merge`
  (merge a pull request) and `GET /api/merge?id=` (how one not known yet is going);
- `POST /api/hook` with the hooks' Bearer token.

The stream sends the whole state once, then a `patch` event with only what
changed (hosts whose containers did not change go without them; new log
events only) and a `tick` with the sources every 15 s. The client reopens the
stream when it has heard nothing for 40 s and dims the map meanwhile. Each time
it opens, the page looks for a newer version of itself and, if there is one,
says so in the header with a button to load it (`web/src/version.ts`). Requests
whose `Host` is not an accepted name get 421 (DNS rebinding).

## Text mode

The **Consola/Console** button in the header (remembered per browser) swaps the
map for a console with the same live state, made for the keyboard: a menu of
views, a list with a cursor, and next to it the very card the map opens, with
the same buttons. Nothing is on one side only: a test goes through every field
of the state and fails when something has no row. The map stops drawing
meanwhile. On phones there is no console: they have their own view.

| Key | |
| --- | --- |
| `j` `k`, arrows, `g` `G`, `Space`, `PgUp` `PgDn` | move the cursor |
| `1`…`0`, `h` `l` | overview, AI (quotas and sessions), containers, machines, alerts, CVEs, updates, sites, home network, log; then maintenance (backups, disks, expiries and reboots), pull requests, worktrees and sources |
| `Enter` | open the card (it follows the cursor); again, go into it |
| `Esc` | one step back: out of the card, close it, clear the filter, previous view |
| `/` | filter |
| `:` or `Ctrl+K` | go to anything by its name, or give an order |
| `o` `y` `e` | open its page, copy (resume command, image, IP…), edit |
| `z` `t` `x` | put off or bring back, hand to Claude, mark a CVE as not applicable |
| `M` | merge the pull request |
| `s` `S` | sort by the next column, the other way round |
| `m` `?` | the map, every key |

A filter is words that must all be there, and conditions on a column by its id
or the name it has on screen: `host:alpha`, `cpu>50`, `since<2h`, `size>1gb`,
`-state:idle`, `"two words"`. `Tab` completes columns and values.

Orders: a view with a filter behind (`:containers grafana`), `:sort cpu desc`,
`:theme holo|rebel|amber|sith`, `:crt` (the screen effect), `:digest`, `:jobs`,
`:settings`, `:lang`, `:map`. They work in Spanish too (`:contenedores`), and
the up arrow brings back the ones before.

## Phones

Small screens (up to 820 px wide, or a phone on its side) get their own view
instead of the map with a panel, in four tabs:

- **Home**: what needs you, as cards (a waiting session has its button to open
  it), then a row per machine with its portrait, its worst problem, how full
  it is and its CPU over the last 24 h, then what is spent of the plans, then
  containers, CVEs, sites, home network, log and where the data comes from.
- **Sessions**: title, state, last order, pull request and a button that opens
  the session on claude.ai, or copies the resume command without Remote
  Control.
- **Alerts**: outages, alerts, stopped containers, backups, expiries and reboots,
  critical CVEs (to deal with, and waiting for an image) and updates.
- **Map**: the galaxy, stacked in one column.

The lists of containers, CVEs, worktrees and sources are those of the console,
with a field to filter them the same way (`web/src/pocketlist.ts`).
`e2e/phone.test.ts` checks that a phone can reach every part of the state.

Whatever you tap opens full screen, and the phone's back button or gesture
closes it (`web/src/nav.ts`). Swipe a machine's page sideways for the next one.
Over HTTPS it can be added to the home screen, where it opens without the
browser's bars; there is no offline mode. The icons are drawn by
`node web/icons.mjs`.

## Development

```sh
npm install
npm run dev:server   # :8095 by default, reads the real sources
npm run dev:web      # Vite with /api proxied to the server
npm run typecheck
npm test             # node:test, server logic
npx playwright install chromium-headless-shell && npm run e2e   # the page in a browser
```

The environment only holds the deployment and the secrets (see
`server/config.ts`): `HOLONET_PORT`, `HOLONET_LISTEN_HOST`,
`HOLONET_GRAFANA_TOKEN_FILE`, `HOLONET_VULNWATCH_TOKEN_FILE`,
`HOLONET_VULNWATCH_VEX_TOKEN_FILE`, `HOLONET_GITHUB_TOKEN_FILE`, `HOLONET_HOOK_TOKEN`, `HOLONET_CLAUDE_DIRS`,
`HOLONET_PROC_DIR`, `HOLONET_DATA_DIR`, `HOLONET_WEB_DIR`. Everything else is
in the settings.

## Deployment

```sh
docker compose pull && docker compose up -d   # in ~/docker/docker-compose/holonet
```

Every change to `main` that passes the CI is published as
`ghcr.io/rafa17campos/holonet:main` and as `:sha-<commit>`, so updating is
pulling. If you use the launcher, update its checkout too and
`systemctl --user restart holonet-launcher`. `deploy/deploy.sh` builds and
starts the checkout you are in instead (it needs Node 26), to try a change
before it is merged.

The compose project lives in `~/docker/docker-compose/holonet`
(`docker-compose.yml` from `deploy/`, `.env` from `deploy/env.example`, chmod
600; the data folder is `~/docker/holonet/data`). Roll back with
`HOLONET_IMAGE=ghcr.io/rafa17campos/holonet:sha-<commit> docker compose up -d`
(the last five are kept).

State on disk (`HOLONET_DATA_DIR`) is append-only JSON lines: `events.jsonl`
(every log event, kept back to the last 10,000 when it passes 4 MB) and
`hook-sessions.jsonl` (each change of a remote session, last line per key
wins, tombstones for forgotten ones; compacted past 1 MB, once it has doubled) and `lan.jsonl`. The
settings are `settings.json`, rewritten only when you save. Accounts,
passkeys, open sessions, the audit log (every login, failure, save, mark,
task and merge), the tasks for Claude, the merges asked for, what was put off and the image each container last
ran (an update is a change of image id, so rebuilds of the same tag and updates
made while holonet was off are logged too) are in `holonet.db` (SQLite, mode 600);
`users.json`, `sessions.json` and `audit.jsonl` of older versions are taken in
once and renamed `*.migrated`. `holonet.backup.db` is a whole copy made at start
and every day: restore that one if the live file was copied mid-change. Back up the data folder: it is all there.

Secrets are files mounted read-only: the Grafana token
(`HOLONET_GRAFANA_TOKEN_HOST_FILE`) and, optionally, vulnwatch's read and VEX
tokens (`HOLONET_VULNWATCH_TOKEN_HOST_FILE`,
`HOLONET_VULNWATCH_VEX_TOKEN_HOST_FILE`; left unset they mount `/dev/null`,
which turns the CVE list off or read-only), and a GitHub token
(`HOLONET_GITHUB_TOKEN_HOST_FILE`), which only ever goes to api.github.com. holonet sends the others to the
Grafana and vulnwatch URLs in the settings, which is why settings
saves need an owner, and changing those URLs a passkey. Compaction goes
through a temporary file and a rename. The old `events.json` and
`hook-sessions.json` are imported once and renamed `*.migrated`.

The container mounts the host's `/proc` read-only to tell live sessions from
stale registry files. Its own filesystem is read-only except for the data
folder, and it has no capabilities. The mount also exposes the environment and command line of every
uid-1000 process to the container; the server only reads `/proc/<pid>/stat`.

Make it listen on a private address only (`HOLONET_LISTEN_HOST`, a Tailscale
address for instance) and put a reverse proxy in front for a name with TLS;
put that name in `HOLONET_ALLOWED_HOSTS` (more can be added later in the settings). A login in front of it
(Cloudflare Access, for instance) works too. Passkeys belong to one name: with
two names, add one for each (see [Accounts](#accounts)).

## Hooks on other machines

The machine must reach holonet. Put the hook token in
`~/.config/holonet/token` and holonet's URL in `~/.config/holonet/url`
(`%USERPROFILE%\.config\holonet\` on Windows), copy the script to
`~/.claude/hooks/` and add the hooks to `~/.claude/settings.json`.

Linux / macOS:

```json
{
  "hooks": {
    "PostToolUse":      [{ "hooks": [{ "type": "command", "command": "python3 ~/.claude/hooks/holonet-hook.py", "timeout": 5 }] }],
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "python3 ~/.claude/hooks/holonet-hook.py", "timeout": 5 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "python3 ~/.claude/hooks/holonet-hook.py", "timeout": 5 }] }],
    "Notification":     [{ "hooks": [{ "type": "command", "command": "python3 ~/.claude/hooks/holonet-hook.py", "timeout": 5 }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "python3 ~/.claude/hooks/holonet-hook.py", "timeout": 5 }] }],
    "SessionEnd":       [{ "hooks": [{ "type": "command", "command": "python3 ~/.claude/hooks/holonet-hook.py", "timeout": 5 }] }]
  }
}
```

To update the hook on a Windows machine where it is already installed, run
`hooks/update-windows-hook.ps1 -Url https://your-holonet` there (it embeds the
current hook, saves the URL file, keeps a `.bak` and times a test call).

`PostToolUse` is what tells that a session went back to work after you
answered it; without it, it shows as waiting until its turn ends. It runs after
every tool, which Python does not feel and PowerShell does: leave it out on
Windows if it slows the sessions down.

Windows: the same events, with this command:

```
powershell -NoProfile -ExecutionPolicy Bypass -File C:/Users/<you>/.claude/hooks/holonet-hook.ps1
```

Each hook sends the event name, session id, working directory, the prompt
(`UserPromptSubmit`, cut to 1000 characters) or notification text and type,
and the session's registry entry (which tells whether Remote Control is on). At most 200 sessions are kept per machine.
The POST runs in a detached process, so the hook returns at once even when
holonet cannot be reached. A `sentAt` stamp lets the server drop a report that
arrives after a newer one. Notifications of type `idle_prompt` ("waiting for
your input") count as idle, not as a question. The server shows a session as
"no signal" after 6 hours without events and forgets it after 24.

All pixel art is drawn in code for this project; there are no external assets.
This is a fan project: Star Wars and its names belong to Lucasfilm and Disney,
who have nothing to do with it.

## License

Copyright (C) 2026 Rafa Campos

holonet is free software: you can redistribute it and/or modify it under the
terms of the [GNU Affero General Public License](LICENSE) as published by the
Free Software Foundation, version 3. It is distributed in the hope that it
will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the license for
details.
