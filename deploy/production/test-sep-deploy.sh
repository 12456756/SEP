#!/usr/bin/env bash
# Mock-only regression tests for sep-deploy.sh.
# No Docker daemon, compose project, network, or production path is touched.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

export SEP_DEPLOY_LIBRARY=true
export SEP_DEPLOY_STATE_DIR="$TMP_DIR/state"
export SEP_CADDYFILE="$TMP_DIR/sep.caddy"
export SEP_CADDY_BACKUP_DIR="$TMP_DIR/backups"
export SEP_CADDY_CONTAINER=mock-caddy
export MOCK_UPSTREAM_FILE="$TMP_DIR/upstreams"
export MOCK_DOCKER_CALLS="$TMP_DIR/docker-calls"

mkdir -p "$TMP_DIR/bin" "$SEP_DEPLOY_STATE_DIR"
printf '%s\n' \
  'your.example {' \
  '    @sep_ws path /ws/*' \
  '    reverse_proxy @sep_ws sep-backend:3001' \
  '    reverse_proxy sep-web:3000' \
  '}' > "$SEP_CADDYFILE"

cat > "$TMP_DIR/bin/docker" <<'MOCK_DOCKER'
#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" == exec ]]; then
  if [[ "${2:-}" == -i && "${3:-}" == mock-postgres && "${4:-}" == psql ]]; then
    [[ "$*" == *"-d sep_prod"* && "$*" == *"SET TRANSACTION READ ONLY"* ]]
    cat > "$MOCK_SCHEMA_INPUT"
    exit "${MOCK_SCHEMA_EXIT:-0}"
  fi
  shift
  shift
  case "${1:-}" in
    caddy)
      case "${2:-}" in
        validate) exit 0 ;;
        reload)
          if [[ "${MOCK_RELOAD_FAIL_ONCE:-0}" == 1 && ! -f "${MOCK_RELOAD_MARKER}" ]]; then
            : > "$MOCK_RELOAD_MARKER"
            exit 1
          fi
          exit 0
          ;;
      esac
      ;;
    wget)
      if [[ "$*" == *"health/ready"* || "$*" == *"http://127.0.0.1:3000/"* ]]; then
        printf '%s\n' '{"status":"ok"}'
      else
        cat "$MOCK_UPSTREAM_FILE"
      fi
      ;;
    node)
      if [[ "${MOCK_EXPECT_READINESS:-0}" == 1 && "$*" == *"127.0.0.1:3001"* ]]; then
        [[ "$*" == *"127.0.0.1:3001/api/health/ready"* ]]
        [[ "$*" == *"AbortSignal.timeout(${MOCK_EXPECT_READY_TIMEOUT_MS:-5000})"* ]] || exit 1
      fi
      if [[ "${MOCK_EXPECT_READINESS:-0}" == 1 && "$*" == *"127.0.0.1:3000"* ]]; then
        [[ "$*" == *"AbortSignal.timeout(5000)"* ]] || exit 1
      fi
      if [[ "${MOCK_EXPECT_UPLOAD_PROBE:-0}" == 1 && "$*" == *"UPLOAD_LOCAL_DIR"* ]]; then
        [[ "$*" == *"writeFileSync"* && "$*" == *"rmSync"* ]]
      fi
      exit 0
      ;;
  esac
  exit 0
fi

if [[ "${1:-}" == run ]]; then
  printf '%s\n' "$*" >> "$MOCK_DOCKER_CALLS"
  exit 0
fi

if [[ "${1:-}" == builder ]]; then
  printf '%s\n' "$*" >> "$MOCK_DOCKER_CALLS"
  exit 0
fi

if [[ "${1:-}" == inspect ]]; then
  printf '%s\n' healthy
  exit 0
fi

if [[ "${1:-}" == logs ]]; then
  exit 0
fi

exit 0
MOCK_DOCKER
chmod +x "$TMP_DIR/bin/docker"
export MOCK_RELOAD_MARKER="$TMP_DIR/reload-failed"
export PATH="$TMP_DIR/bin:$PATH"

# Source function definitions only; the script's command dispatcher is disabled
# by SEP_DEPLOY_LIBRARY=true.
# shellcheck source=sep-deploy.sh
source "$ROOT_DIR/deploy/production/sep-deploy.sh"

[[ "$(color_target blue)" == sep-blue-web ]]
[[ "$(target_color sep-green-web)" == green ]]
[[ "$(target_backend sep-green-web)" == sep-green-backend ]]

# Exercise the real lifecycle helpers with the names used by repeated releases.
(
  docker() {
    printf '%s\n' "$*" >> "$MOCK_DOCKER_CALLS"
    if [[ "$1" == inspect ]]; then
      if [[ "$*" == *RestartPolicy* ]]; then echo unless-stopped; else cat "$TMP_DIR/lifecycle-state"; fi
    elif [[ "$1" == kill ]]; then
      echo exited > "$TMP_DIR/lifecycle-state"
    elif [[ "$1" == exec ]]; then
      if [[ "$*" == *'liveness failed'* ]]; then
        local draining state
        draining=$(cat "$TMP_DIR/lifecycle-draining")
        state=ready
        [[ "$draining" == 0 ]] || state=draining
        printf 'abcdef12-3456-7890-abcd-123456789012 %s %s 0 1000 1000 2000\n' "$state" "$draining"
      elif [[ "$*" == *writeFileSync* ]]; then
        echo 1 > "$TMP_DIR/lifecycle-draining"
      elif [[ "$*" == *unlinkSync* ]]; then
        echo 0 > "$TMP_DIR/lifecycle-draining"
      fi
    fi
  }
  for tag in abcdef123456 abcdef123456-123456abcdef; do
    backend="sep-app-$tag-backend"
    web="sep-app-$tag-web"
    printf '%s\n' running > "$TMP_DIR/lifecycle-state"
    printf '%s\n' 0 > "$TMP_DIR/lifecycle-draining"
    [[ "$(container_state "$backend")" == running ]]
    [[ "$(container_state "$web")" == running ]]
    drain_gateway "$backend"
    [[ "$(cat "$TMP_DIR/lifecycle-draining")" == 1 ]]
    resume_gateway "$backend"
    [[ "$(cat "$TMP_DIR/lifecycle-draining")" == 0 ]]
    for container in "$backend" "$web"; do
      printf '%s\n' running > "$TMP_DIR/lifecycle-state"
      signal_and_wait_stopped "$container"
      [[ "$(container_state "$container")" == exited ]]
      restore_restart_policy "$container"
      [[ ! -f "$STATE_DIR/$container.restart-policy" ]]
    done
  done
  for invalid in 'longdao-backend' 'sep-app-not-a-tag-backend' 'sep-app-abcdef123456-123456abcdef-backend-extra' 'sep-app-abcdef123456;id-backend'; do
    before=$(wc -l < "$MOCK_DOCKER_CALLS")
    if container_state "$invalid" || gateway_snapshot "$invalid"; then
      printf '%s\n' 'expected invalid lifecycle target to be rejected' >&2
      exit 1
    fi
    [[ "$(wc -l < "$MOCK_DOCKER_CALLS")" == "$before" ]]
  done
  if gateway_snapshot sep-app-abcdef123456-web; then
    printf '%s\n' 'expected web container to be rejected as a gateway' >&2
    exit 1
  fi
)

prune_build_cache
grep -Fxq 'builder prune --all --force --filter until=48h --keep-storage 20GB' "$MOCK_DOCKER_CALLS"
cache_calls_before=$(wc -l < "$MOCK_DOCKER_CALLS")
SEP_PRUNE_BUILDER_CACHE=false prune_build_cache
[[ "$(wc -l < "$MOCK_DOCKER_CALLS")" == "$cache_calls_before" ]]

ensure_upload_volume_permissions sep-green-backend:test
grep -Fq -- '--user 0:0' "$MOCK_DOCKER_CALLS"
grep -Fq -- '--user node:node' "$MOCK_DOCKER_CALLS"
grep -Fq -- '--volume sep_uploads:/app/uploads' "$MOCK_DOCKER_CALLS"
grep -Fq '/app/uploads/chat/enterprise-logos' "$MOCK_DOCKER_CALLS"
grep -Fq '/app/uploads/chat/user-avatars' "$MOCK_DOCKER_CALLS"

printf '%s\n' '[{"dial":"sep-green-backend:3001"},{"dial":"sep-green-web:3000"}]' > "$MOCK_UPSTREAM_FILE"
switch_caddy_upstream sep-green-web
grep -Fq 'reverse_proxy @sep_ws sep-green-backend:3001' "$SEP_CADDYFILE"
grep -Fq 'reverse_proxy sep-green-web:3000' "$SEP_CADDYFILE"

# A failed reload must restore both upstreams from the backup and report failure.
printf '%s\n' '[{"dial":"sep-blue-backend:3001"},{"dial":"sep-blue-web:3000"}]' > "$MOCK_UPSTREAM_FILE"
export MOCK_RELOAD_FAIL_ONCE=1
if switch_caddy_upstream sep-blue-web; then
  printf '%s\n' 'expected Caddy reload failure' >&2
  exit 1
fi
grep -Fq 'reverse_proxy @sep_ws sep-green-backend:3001' "$SEP_CADDYFILE"
grep -Fq 'reverse_proxy sep-green-web:3000' "$SEP_CADDYFILE"

export SEP_POST_DEPLOY_CHECKS=1
export SEP_POST_DEPLOY_INTERVAL_SECONDS=0
export MOCK_EXPECT_READINESS=1
export MOCK_EXPECT_UPLOAD_PROBE=1
check_service_readiness blue
export MOCK_EXPECT_READY_TIMEOUT_MS=130000
check_service_readiness blue 130000
unset MOCK_EXPECT_READY_TIMEOUT_MS
observe_candidate blue
for timeout in 0 -1 130001 5000x; do
  if check_service_readiness blue "$timeout"; then
    printf '%s\n' 'expected invalid readiness timeout to be rejected' >&2
    exit 1
  fi
done

# Production auth preflight must reject incomplete or unsafe credentials without
# printing their values, while accepting the minimum complete configuration.
AUTH_ENV_FILE="$TMP_DIR/auth.env"
cat > "$AUTH_ENV_FILE" <<'EOF'
NODE_ENV=production
JWT_SECRET=legacy-secret-for-other-modules
ACCESS_JWT_SECRET=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
REFRESH_TOKEN_PEPPER=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
CORS_ORIGIN=https://sep.example.com
MAIL_ENABLED=true
MAIL_HOST=smtp.example.com
MAIL_USER=sep@example.com
MAIL_PASSWORD=mail-password-is-not-printed
MAIL_FROM=sep@example.com
WECHAT_OAUTH_ENABLED=false
QQ_OAUTH_ENABLED=false
EOF
ENV_FILE="$AUTH_ENV_FILE"
check_env

export MOCK_SCHEMA_INPUT="$TMP_DIR/schema-input"
find_shared_container() { printf '%s\n' mock-postgres; }
check_knowledge_schema
grep -Fq 'vector(1024)' "$MOCK_SCHEMA_INPUT"
grep -Fq 'i.indisvalid AND i.indisready' "$MOCK_SCHEMA_INPUT"
export MOCK_SCHEMA_EXIT=1
if check_knowledge_schema; then
  printf '%s\n' 'expected missing native schema to block deployment' >&2
  exit 1
fi
unset MOCK_SCHEMA_EXIT
find_shared_container() { return 0; }
if check_knowledge_schema; then
  printf '%s\n' 'expected absent PostgreSQL to block schema checks' >&2
  exit 1
fi

sed 's/REFRESH_TOKEN_PEPPER=.*/REFRESH_TOKEN_PEPPER=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/' "$AUTH_ENV_FILE" > "$TMP_DIR/invalid-auth.env"
ENV_FILE="$TMP_DIR/invalid-auth.env"
if check_env; then
  printf '%s\n' 'expected auth preflight to reject reused secrets' >&2
  exit 1
fi

printf '%s\n' 'sep-deploy mock tests passed'
