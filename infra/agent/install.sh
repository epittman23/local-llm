#!/usr/bin/env bash
# Install the agent token service and the backend unit as systemd user
# units, for the checkout this script is in. Not root: user units only.
# Run it again after moving the checkout or changing PATH.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$units"

if [ ! -f "$repo/infra/.env" ]; then
	echo "install.sh: $repo/infra/.env not found; copy infra/.env.example and fill it in first" >&2
	exit 1
fi
if [ ! -x "$repo/apps/server/.venv/bin/python" ]; then
	echo "install.sh: $repo/apps/server/.venv is missing; run \`make backend\` once to build it" >&2
	exit 1
fi

for unit in lllm-agent-tokens.service lllm-backend.service; do
	sed -e "s|@REPO@|$repo|g" -e "s|@PATH@|$PATH|g" "$repo/infra/agent/$unit" > "$units/$unit.tmp"
	mv "$units/$unit.tmp" "$units/$unit"
	echo "installed $units/$unit"
done

systemctl --user daemon-reload
systemctl --user enable --now lllm-agent-tokens.service
systemctl --user restart lllm-agent-tokens.service
echo "lllm-agent-tokens: $(systemctl --user is-active lllm-agent-tokens.service)"
echo "lllm-backend is installed but not started; agents start it with \`agent-token backend up\`"
