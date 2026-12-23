#!/bin/sh
# Installs the launcher as a systemd user service that starts with the machine.
#
#   launcher/install.sh <folder>    folder the sessions open in (Claude Code must trust it)
#   launcher/install.sh             again, after moving the repo: keeps the configuration
#   launcher/install.sh --remove    stops and removes the service (keeps the configuration)
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
conf="${XDG_CONFIG_HOME:-$HOME/.config}/holonet/launcher.env"
unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/holonet-launcher.service"
sock_dir="$HOME/.local/state/holonet-launcher"
fail() { echo "$*" >&2; exit 1; }

[ "$(id -u)" -ne 0 ] || fail "run it as the user who uses Claude Code, not as root"
command -v systemctl >/dev/null || fail "systemd is needed; elsewhere, keep launcher/run.sh running your own way"

if [ "${1:-}" = --remove ]; then
  systemctl --user disable --now holonet-launcher 2>/dev/null || true
  rm -f "$unit"
  systemctl --user daemon-reload
  echo "removed; the configuration stays in $conf"
  exit 0
fi

node="$("$here/run.sh" --which)"
if [ ! -f "$conf" ]; then
  [ -n "${1:-}" ] || fail "usage: launcher/install.sh <folder the sessions open in>"
  dir="$(cd "$1" 2>/dev/null && pwd)" || fail "$1 is not a folder"
  claude="$(command -v claude || echo "$HOME/.local/bin/claude")"
  [ -x "$claude" ] || fail "claude not found: install Claude Code first"
  mkdir -p "$(dirname "$conf")"
  (
    umask 077
    echo "# holonet launcher; every option is explained in deploy/launcher.env.example"
    echo "LAUNCHER_WORKDIR=\"$dir\""
    echo "LAUNCHER_CLAUDE=\"$claude\""
    [ -z "${CLAUDE_CONFIG_DIR:-}" ] || echo "CLAUDE_CONFIG_DIR=\"$CLAUDE_CONFIG_DIR\""
    [ -z "${SHELL:-}" ] || echo "SHELL=$SHELL"
    [ -z "${LANG:-}" ] || echo "LANG=$LANG"
  ) > "$conf"
  chmod 600 "$conf"
  echo "wrote $conf"
elif [ -n "${1:-}" ]; then
  echo "keeping $conf as it is: change LAUNCHER_WORKDIR there"
fi

mkdir -p "$(dirname "$unit")"
cat > "$unit" <<UNIT
[Unit]
Description=holonet launcher: opens Claude Code sessions asked for in holonet

[Service]
EnvironmentFile=$conf
ExecStart=/bin/sh "$here/run.sh"
Restart=on-failure
RestartSec=10
# the sessions outlive the launcher: stopping it must not take them along
KillMode=process

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable holonet-launcher 2>/dev/null
systemctl --user restart holonet-launcher
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -S "$sock_dir/launcher.sock" ] && break; sleep 1; done
systemctl --user is-active --quiet holonet-launcher || fail "it did not start: journalctl --user -u holonet-launcher"

echo "running with Node $("$node" --version), started with the machine"
[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" = yes ] || echo "to start it before you log in: sudo loginctl enable-linger $(id -un)"
echo "in holonet's .env: HOLONET_LAUNCHER_HOST_DIR=$sock_dir   (then: docker compose up -d)"
