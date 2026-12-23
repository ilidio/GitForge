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

# The server is started several times and hit with concurrent first requests:
# a broken publish can crash only some of the time.
for attempt in $(seq 1 8); do
    # exec keeps $! pointing at the server itself.
    (cd "$WORK/publish" && exec env -u GITFORGE_TOKEN ASPNETCORE_ENVIRONMENT=Production ./GitForge.Server --urls "$URL") >"$WORK/server.log" 2>&1 &
    SERVER_PID=$!

    for _ in $(seq 1 60); do
        curl -s -o /dev/null "$URL" && break
        kill -0 "$SERVER_PID" 2>/dev/null || break
        sleep 0.5
    done

    PIDS=()
    for request in 1 2 3; do
        curl -s -o "$WORK/body$request" -w '%{http_code}' --get --data-urlencode "repoPath=$WORK/repo" \
            "$URL/api/repository/status" >"$WORK/status$request" &
        PIDS+=($!)
    done
    curl -s -o /dev/null "$URL/api/ssh/keys" &
    PIDS+=($!)
    wait "${PIDS[@]}" || true
    sleep 0.5

    for request in 1 2 3; do
        if [[ "$(cat "$WORK/status$request")" != 200 ]] || ! grep -q '"branchName"' "$WORK/body$request" \
            || ! kill -0 "$SERVER_PID" 2>/dev/null; then
            echo "Sidecar smoke test failed on start $attempt (HTTP $(cat "$WORK/status$request"))" >&2
            head -30 "$WORK/server.log" >&2
            exit 1
        fi
    done

    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
    SERVER_PID=""
done
echo "Sidecar smoke test passed ($RID)"
