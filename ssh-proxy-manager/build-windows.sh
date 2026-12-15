#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

VERSION="$(sed -n 's/^const version = "\(.*\)"/\1/p' cmd/spm/main.go)"
OUT="$ROOT/dist/ssh-proxy-manager-windows-amd64"
ZIP="$ROOT/dist/SSH-Proxy-Manager-Windows.zip"

export CGO_ENABLED=0
export GOOS=windows
export GOARCH=amd64
export GOCACHE="${GOCACHE:-$ROOT/.gocache}"

rm -rf "$OUT"
mkdir -p "$OUT"

# 就一个文件：双击直接进界面；无控制台，不弹黑窗。
go build -trimpath -tags gui -ldflags "-s -w -H windowsgui" -o "$OUT/SSH Proxy Manager.exe" ./cmd/spm

# 记事本对无 BOM 的 UTF-8 和 LF 都不太友好：统一转成 CRLF + BOM。
crlf() {
    awk '{ sub(/\r$/, ""); printf "%s\r\n", $0 }' "$1" > "$2"
}
crlf_bom() {
    {
        printf '\xEF\xBB\xBF'
        awk '{ sub(/\r$/, ""); printf "%s\r\n", $0 }' "$1"
    } > "$2"
}

crlf_bom packaging/windows/README-Windows.txt "$OUT/README.txt"

rm -f "$ZIP"
(
    cd "$ROOT/dist"
    rm -f "$(basename "$ZIP")"
    zip -q -r "$(basename "$ZIP")" "$(basename "$OUT")"
)

echo "built: $OUT"
echo "zip:   $ZIP"
ls -lh "$OUT" "$ZIP"
