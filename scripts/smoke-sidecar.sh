#!/usr/bin/env bash
# Publishes the sidecar the way the release build does and checks that the
# published binary actually serves a request. Usage: smoke-sidecar.sh [rid]
set -euo pipefail

cd "$(dirname "$0")/.."

RID="${1:-$(dotnet --info | awk '$1 == "RID:" { print $2 }')}"
URL="http://127.0.0.1:${PORT:-5099}"
WORK="$(mktemp -d)"
SERVER_PID=""

cleanup() {
    if [[ -n "$SERVER_PID" ]]; then
        kill "$SERVER_PID" 2>/dev/null || true
        wait "$SERVER_PID" 2>/dev/null || true
    fi
    rm -rf "$WORK"
}
trap cleanup EXIT

if curl -s -o /dev/null "$URL"; then
    echo "Something is already listening on $URL" >&2
    exit 1
fi

dotnet publish gitforge-server/GitForge.Server.csproj \
    -c Release -r "$RID" --self-contained true \
    -p:PublishSingleFile=true -p:DebugType=embedded \
    -o "$WORK/publish"

git init -q "$WORK/repo"
git -C "$WORK/repo" -c user.name=smoke -c user.email=smoke@localhost commit -q --allow-empty -m init

# exec keeps $! pointing at the server itself.
(cd "$WORK/publish" && exec env -u GITFORGE_TOKEN ASPNETCORE_ENVIRONMENT=Production ./GitForge.Server --urls "$URL") >"$WORK/server.log" 2>&1 &
SERVER_PID=$!

STATUS=000
for _ in $(seq 1 60); do
    STATUS=$(curl -s -o "$WORK/body" -w '%{http_code}' --get --data-urlencode "repoPath=$WORK/repo" "$URL/api/repository/status" || true)
    [[ "$STATUS" != 000 ]] && break
    kill -0 "$SERVER_PID" 2>/dev/null || break
    sleep 0.5
done

if [[ "$STATUS" != 200 ]] || ! grep -q '"branchName"' "$WORK/body"; then
    echo "Sidecar smoke test failed (HTTP $STATUS)" >&2
    head -30 "$WORK/server.log" >&2
    exit 1
fi
echo "Sidecar smoke test passed ($RID)"
