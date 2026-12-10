#!/usr/bin/env bash
set -euo pipefail
REPO="${MIYOUSHE_REPO:-IKUNHEIHIE/miyoushe-checkin}"
VERSION="${MIYOUSHE_VERSION:-}"
ASSET_DIR="${MIYOUSHE_ASSET_DIR:-}"
DEST="/opt/miyoushe-checkin"
[[ $EUID -eq 0 ]] || { echo "请使用 sudo 运行安装脚本" >&2; exit 1; }
for cmd in curl tar sha256sum systemctl ss; do command -v "$cmd" >/dev/null || { echo "缺少 $cmd" >&2; exit 1; }; done
case "$(uname -m)" in x86_64) arch=x64;; aarch64|arm64) arch=arm64;; *) echo "不支持此 CPU 架构" >&2; exit 1;; esac
[[ ! -e "$DEST" ]] || { echo "$DEST 已存在，为保护数据已停止；请先备份并手动处理。" >&2; exit 1; }
for unit in miyoushe-backend.service miyoushe-web.service; do
  [[ ! -e "/etc/systemd/system/$unit" ]] || { echo "$unit 已存在，安装已停止。" >&2; exit 1; }
done
for port in 3000 8080; do
  [[ -z "$(ss -H -ltn "sport = :$port")" ]] || { echo "端口 $port 已占用，安装已停止。" >&2; exit 1; }
done
if [[ -z "$VERSION" && -z "$ASSET_DIR" ]]; then
  release_url=$(curl -fsSL --retry 3 -o /dev/null -w '%{url_effective}' "https://github.com/${REPO}/releases/latest")
  VERSION=${release_url##*/}
fi
[[ "$VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][a-zA-Z0-9.-]+)?$ ]] || { echo "无法确定发布版本，请设置 MIYOUSHE_VERSION。" >&2; exit 1; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
name="miyoushe-${VERSION}-linux-${arch}.tar.gz"
if [[ -n "$ASSET_DIR" ]]; then
  cp -- "$ASSET_DIR/$name" "$ASSET_DIR/$name.sha256" "$tmp/"
else
  base="https://github.com/${REPO}/releases/download/${VERSION}"
  curl -fL --retry 3 "$base/$name" -o "$tmp/$name"
  curl -fL --retry 3 "$base/$name.sha256" -o "$tmp/$name.sha256"
fi
(cd "$tmp" && sha256sum -c "$name.sha256")
mkdir "$tmp/app"
tar -xzf "$tmp/$name" --no-same-owner -C "$tmp/app"
test -f "$tmp/app/backend/dist/src/server.js"
test -f "$tmp/app/frontend/index.html"
"$tmp/app/node/bin/node" --version >/dev/null
mkdir "$DEST"
cp -a "$tmp/app/." "$DEST/"
if ! id miyoushe >/dev/null 2>&1; then useradd --system --home-dir "$DEST" --shell /usr/sbin/nologin miyoushe; fi
mkdir -p "$DEST/data"
key=$("$DEST/node/bin/node" -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))")
(umask 077; cat > "$DEST/.env" <<EOF
HOST=127.0.0.1
PORT=3000
NODE_ENV=development
DATABASE_PATH=$DEST/data/miyoushe.sqlite
DATA_ENCRYPTION_KEY=$key
ALLOWED_ORIGINS=http://127.0.0.1:8080,http://localhost:8080
COOKIE_SECURE=false
EOF
)
chown -R miyoushe:miyoushe "$DEST/data"
chown miyoushe:miyoushe "$DEST/.env"
cat > /etc/systemd/system/miyoushe-backend.service <<EOF
[Unit]
Description=Miyoushe backend
After=network.target
[Service]
User=miyoushe
WorkingDirectory=$DEST/backend
ExecStart=$DEST/node/bin/node --env-file=$DEST/.env $DEST/backend/dist/src/server.js
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/miyoushe-web.service <<EOF
[Unit]
Description=Miyoushe local web gateway
After=miyoushe-backend.service
[Service]
User=miyoushe
WorkingDirectory=$DEST
ExecStart=$DEST/node/bin/node $DEST/gateway.mjs
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now miyoushe-backend.service miyoushe-web.service
ready=false
for attempt in {1..30}; do
  if curl -fsS http://127.0.0.1:8080/api/v1/health >/dev/null; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != true ]]; then
  echo "服务未通过健康检查，请查看 journalctl -u miyoushe-backend -u miyoushe-web。" >&2
  exit 1
fi
echo "米游社签到面板 $VERSION 安装完成，监听 127.0.0.1:8080。"
echo "远程访问：ssh -L 8080:127.0.0.1:8080 用户名@服务器，然后在本机浏览器打开 http://127.0.0.1:8080"
echo "首次访问面板时，在网页中设置管理员账号和密码。请妥善备份 .env 和数据库。"
