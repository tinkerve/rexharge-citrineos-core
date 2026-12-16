#!/usr/bin/env bash
# Run from the Core checkout with Node 22 and local Docker images.
# Pass --postgres-only to omit the Hasura metadata and GraphQL check.
set -euo pipefail
case "${1:-}" in
  '') hasura=1 ;;
  --postgres-only) hasura=0 ;;
  *) echo "Usage: bash $0 [--postgres-only]" >&2; exit 2 ;;
esac
cd "$(dirname "$0")/../../.."
# Pin the local daemon regardless of the caller's current Docker context.
local_docker() { docker --host unix:///var/run/docker.sock "$@"; }
suffix=$(node -p "require('node:crypto').randomUUID()")
network="rex107-$suffix"
database="verification_${suffix//-/}"
password=$(node -p "require('node:crypto').randomBytes(24).toString('hex')")
pg=''
engine=''
cleanup() {
  if [[ -n "$engine" ]]; then local_docker rm -f -v "$engine" >/dev/null; fi
  if [[ -n "$pg" ]]; then local_docker rm -f -v "$pg" >/dev/null; fi
  local_docker network rm "$network" >/dev/null
}
local_docker network create "$network" >/dev/null
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
pg=$(local_docker run -d --pull=never --network "$network" --network-alias db \
  -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_DB="$database" -e POSTGRES_PASSWORD="$password" postgres:17-alpine)
ready=''
for ((i=0; i<60; i++)); do
  if local_docker exec "$pg" pg_isready -h 127.0.0.1 -d "$database" -U postgres >/dev/null; then ready=1; break; fi
  sleep 1
done
if [[ -z "$ready" ]]; then echo 'Disposable PostgreSQL did not start' >&2; exit 1; fi

port=$(local_docker port "$pg" 5432/tcp)
export REX107_TEST_PG_PORT="${port##*:}" REX107_TEST_DB="$database" REX107_TEST_PASSWORD="$password"
unset REX107_TEST_HASURA_PORT
if [[ "$hasura" == 1 ]]; then
  engine=$(local_docker run -d --pull=never --network "$network" -p 127.0.0.1::8080 \
    -e HASURA_GRAPHQL_DATABASE_URL="postgres://postgres:$password@db:5432/$database" \
    -e HASURA_GRAPHQL_ENABLE_TELEMETRY=false \
    --entrypoint graphql-engine hasura/graphql-engine:v2.40.3.cli-migrations-v3 serve)
  port=$(local_docker port "$engine" 8080/tcp)
  export REX107_TEST_HASURA_PORT="${port##*:}"
  curl --silent --show-error --fail --retry 60 --retry-delay 1 --retry-all-errors \
    --max-time 3 "http://127.0.0.1:$REX107_TEST_HASURA_PORT/healthz" >/dev/null
fi
node node_modules/jest/bin/jest.js --config 01_Data/jest.config.ts --runInBand --runTestsByPath \
  01_Data/test/migrations/TenantPartnerLocationVerifications{,.integration}.test.ts
# Exercise the REST routes against the migrated database before disposal.
node node_modules/jest/bin/jest.js --config 03_Modules/EVDriver/jest.config.ts --silent --runInBand --runTestsByPath \
  03_Modules/EVDriver/test/module/StationDispatch.integration.test.ts
