#!/usr/bin/env bash
# Invoked through the trusted SSH session with the relay bundle on stdin.
set -euo pipefail
set +m
umask 022
endpoint=$1
kind=$2
bundle_size=$3
directory=/opt/magpie-mobile-selfhost
stack=magpie-mobile-selfhost
relay_image=oven/bun:1.3.14
proxy_image=caddy:2.11-alpine
active=
watcher=
staging=

step() { printf 'STEP %s\n' "$1"; }
failed() { printf 'FAIL %s\n' "$1"; exit 1; }

cleanup() {
  if [ -n "$watcher" ]; then kill "$watcher" 2>/dev/null || true; fi
  if [ -n "$staging" ]; then rm -rf -- "$staging"; fi
}
cancel() {
  if [ -n "$active" ]; then kill -TERM -- "-$active" 2>/dev/null || true; fi
  exit 130
}
run() {
  setsid -w -- "$@" </dev/null >/dev/null 2>&1 &
  active=$!
  local code=0
  wait "$active" || code=$?
  active=
  return "$code"
}

trap cleanup EXIT
trap cancel HUP INT TERM
step environment
[ "$(uname -s)" = Linux ] && [ -d /run/systemd/system ] && [ -r /etc/os-release ] || failed platform
# shellcheck disable=SC1091
. /etc/os-release
case "${ID:-}" in debian|ubuntu|centos) ;; *) failed platform ;; esac
for required in flock setsid ss; do command -v "$required" >/dev/null || failed platform; done

exec 9>/run/lock/magpie-mobile-selfhost.lock
flock -n 9 || failed conflict
staging=$(mktemp -d /opt/.magpie-mobile-selfhost.XXXXXX) || failed start
head -c "$bundle_size" >"$staging/relay.js"
[ "$(wc -c <"$staging/relay.js")" -eq "$bundle_size" ] || failed upload

# Closing the local SSH stdin interrupts even a quiet remote install.
parent=$$
exec 3<&0
( IFS= read -r _ <&3 || kill -TERM "$parent" ) </dev/null >/dev/null 2>&1 &
watcher=$!

check_ports() {
  local listeners
  listeners=$(ss -H -ltn '( sport = :80 or sport = :443 )') || failed platform
  [ -z "$listeners" ] || failed ports
}

install_centos_docker() {
  case "${NAME:-}:${VERSION_ID:-}" in
    'CentOS Stream:9'|'CentOS Stream:10') ;;
    *) failed centos_docker ;;
  esac
  run dnf -y install dnf-plugins-core gnupg2 || failed docker
  mkdir -m 0700 "$staging/gpg" || failed docker
  run curl -fsSL --proto '=https' --proto-redir '=https'     -o "$staging/docker.gpg" https://download.docker.com/linux/centos/gpg || failed docker
  local fingerprint
  fingerprint=$(gpg --batch --homedir "$staging/gpg" --with-colons --show-keys "$staging/docker.gpg" 2>/dev/null |
    awk -F: '$1 == "pub" { keys++ } $1 == "fpr" && !seen++ { fingerprint=$10 } END { if (keys == 1) print fingerprint }') || failed docker
  [ "$fingerprint" = 060A61C51B558A7F742B77AAC52FEB6B621E9F35 ] || failed docker_key
  run rpmkeys --import "$staging/docker.gpg" || failed docker
  if [ ! -e /etc/yum.repos.d/docker-ce.repo ]; then
    run dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo || failed docker
  fi
  run dnf -y --setopt=docker-ce-stable.gpgcheck=1 install docker-ce docker-ce-cli containerd.io || failed docker
}

if [ -e "$directory" ]; then
  [ ! -L "$directory" ] && [ -f "$directory/address" ] && [ "$(cat "$directory/address")" = "$endpoint" ] || failed conflict
else
  check_ports
fi

if ! command -v docker >/dev/null; then
  step docker
  if [ "$ID" = centos ]; then
    install_centos_docker
  else
    run apt-get -qq update || failed docker
    run env DEBIAN_FRONTEND=noninteractive apt-get -qq -y install docker.io || failed docker
  fi
fi
run docker info || run systemctl enable --now docker || failed docker

owned() {
  [ "$(docker inspect --format '{{index .Config.Labels "org.magpie-mobile.endpoint"}}' "$1" 2>/dev/null || true)" = "$endpoint" ]
}
exists() { docker container inspect "$1" >/dev/null 2>&1; }
for name in "$stack-relay" "$stack-tls"; do
  if exists "$name"; then owned "$name" || failed conflict; fi
done
if docker network inspect "$stack" >/dev/null 2>&1; then
  [ "$(docker network inspect --format '{{index .Labels "org.magpie-mobile.endpoint"}}' "$stack")" = "$endpoint" ] || failed conflict
fi

if exists "$stack-relay" && exists "$stack-tls"; then
  step existing
  run docker start "$stack-relay" "$stack-tls" || failed start
else
  if ! exists "$stack-tls"; then
    check_ports
  fi
  step images
  for image in "$relay_image" "$proxy_image"; do
    run docker image inspect "$image" || run docker pull "$image" || failed images
  done

  # The relay only exposes its HTTP/WebSocket interface on the project network.
  {
    printf '{\n  admin off\n'
    if [ "$kind" = ip ]; then
      name=${endpoint#\[}; name=${name%\]}
      printf '  default_sni %s\n' "$name"
    fi
    printf '}\n\n%s {\n' "$endpoint"
    if [ "$kind" = ip ]; then
      printf '  tls {\n    issuer acme {\n      dir https://acme-v02.api.letsencrypt.org/directory\n      profile shortlived\n    }\n  }\n'
    fi
    printf '  @relay path /health /pair/claim /ws/*\n  handle @relay {\n    reverse_proxy %s-relay:8787\n  }\n  handle {\n    respond 404\n  }\n}\n' "$stack"
  } >"$staging/Caddyfile"
  if [ ! -e "$directory" ]; then
    printf '%s\n' "$endpoint" >"$staging/address"
    if [ -d "$staging/gpg" ]; then
      rm -rf -- "$staging/gpg" "$staging/docker.gpg"
    fi
    chmod 0755 "$staging" || failed start
    mv -Tn -- "$staging" "$directory" || failed start
    [ ! -d "$staging" ] || failed conflict
    staging=
  fi

  step start
  docker network inspect "$stack" >/dev/null 2>&1 ||
    run docker network create --label "org.magpie-mobile.endpoint=$endpoint" "$stack" || failed start
  if exists "$stack-relay"; then
    run docker start "$stack-relay" || failed start
  else
    run docker run -d --name "$stack-relay" --network "$stack" --restart unless-stopped \
      --label "org.magpie-mobile.endpoint=$endpoint" --cap-drop ALL --security-opt no-new-privileges \
      --volume "$directory/relay.js:/app/relay.js:ro,Z" \
      -e RELAY_HOST=0.0.0.0 "$relay_image" bun /app/relay.js || failed start
  fi
  if exists "$stack-tls"; then
    run docker start "$stack-tls" || failed start
  else
    run docker run -d --name "$stack-tls" --network "$stack" --restart unless-stopped \
      --label "org.magpie-mobile.endpoint=$endpoint" \
      --publish 80:80 --publish 443:443 \
      --volume "$directory/Caddyfile:/etc/caddy/Caddyfile:ro,Z" \
      --mount "type=volume,src=$stack-tls-data,dst=/data" \
      "$proxy_image" || failed start
  fi
fi
step deployed
