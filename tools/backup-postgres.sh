#!/bin/zsh

set -euo pipefail

project_dir="/Users/leehoseop/dev/My-website"
backup_dir="/Users/leehoseop/dev/observatory-backup"
docker_bin="/usr/local/bin/docker"

if [[ ! -x "$docker_bin" ]]; then
  docker_bin="/opt/homebrew/bin/docker"
fi
if [[ ! -x "$docker_bin" ]]; then
  print -u2 "docker command not found"
  exit 1
fi

mkdir -p "$backup_dir"
stamp="$(date '+%Y%m%d-%H%M%S')"
partial_name=".observatory-mac-$stamp.dump.partial"
partial="$backup_dir/$partial_name"
backup="$backup_dir/observatory-mac-$stamp.dump"

cleanup_partial() {
  [[ ! -f "$partial" ]] || find "$partial" -delete
}
trap cleanup_partial EXIT

compose=(
  "$docker_bin"
  compose
  --project-directory "$project_dir"
  -f "$project_dir/compose.yaml"
)

if ! "${compose[@]}" ps --status running --services | grep -qx postgres; then
  print -u2 "postgres service is not running"
  exit 1
fi

"${compose[@]}" exec -T postgres \
  pg_dump -U observatory -d observatory --format=custom --compress=9 > "$partial"

if [[ "$(head -c 5 "$partial")" != "PGDMP" ]]; then
  print -u2 "backup verification failed: custom dump header missing"
  exit 1
fi

table_data_count="$(
  "$docker_bin" run --rm \
    --volume "$backup_dir:/backup:ro" \
    postgres:16-alpine \
    pg_restore --list "/backup/$partial_name" | grep -c 'TABLE DATA'
)"
if (( table_data_count < 19 )); then
  print -u2 "backup verification failed: TABLE DATA count=$table_data_count"
  exit 1
fi

mv "$partial" "$backup"
/usr/bin/shasum -a 256 "$backup" > "$backup.sha256"

# Four backups per day, retained for three days. The migration source dump is
# outside this directory and is never touched by this retention rule.
find "$backup_dir" -type f -name 'observatory-mac-*.dump' -mtime +3 -delete
find "$backup_dir" -type f -name 'observatory-mac-*.dump.sha256' -mtime +3 -delete

print "backup=$backup table_data=$table_data_count"
