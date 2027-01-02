#!/usr/bin/env bash
# Keep the owner's GitHub Project in step with the issues (SKILL.md, section I).
#
#   board.sh show <issue>...              print each issue's status on the board
#   board.sh set <status> <issue>...      add each issue if missing, set its status
#
# <status> is Todo, "In Progress", Archived or Done. Done is refused for an open
# issue: the project closes the issue of a card moved there.
set -euo pipefail

owner=epittman23
project=2
repo=epittman23/local-llm

usage() {
  sed -n '4,8s/^# \{0,1\}//p' "$0" >&2
  exit 2
}

show() {
  local items issue status
  items=$(gh project item-list "$project" --owner "$owner" -L 2000 --format json \
    --jq '.items[] | select(.content.type == "Issue" and .content.repository == "'"$repo"'") | "\(.content.number)\t\(.status // "no status")"')
  for issue in "$@"; do
    status=$(awk -F'\t' -v n="$issue" '$1 == n { print $2 }' <<<"$items")
    echo "#$issue ${status:-not on the board}"
  done
}

# Refuse the whole list before changing anything.
check_issues() {
  local status=$1 issue state
  shift
  for issue in "$@"; do
    state=$(gh api "repos/$repo/issues/$issue" --jq 'if .pull_request then "pr" else .state end')
    if [[ $state == pr ]]; then
      echo "board.sh: #$issue is a pull request, not an issue" >&2
      exit 1
    fi
    if [[ $status == Done && $state != closed ]]; then
      echo "board.sh: #$issue is open; close it instead, and its card moves to Done" >&2
      exit 1
    fi
  done
}

set_status() {
  local status=$1 project_id ids field option issue item
  shift
  check_issues "$status" "$@"
  project_id=$(gh project view "$project" --owner "$owner" --format json --jq .id)
  ids=$(gh project field-list "$project" --owner "$owner" -L 100 --format json --jq \
    ".fields[] | select(.name == \"Status\") | .id + \" \" + (.options[] | select(.name == \"$status\") | .id)")
  read -r field option <<<"$ids"
  if [[ -z ${option:-} ]]; then
    echo "board.sh: the project has no status \"$status\"" >&2
    exit 1
  fi
  for issue in "$@"; do
    # Adding an issue that is already there returns its existing card.
    item=$(gh project item-add "$project" --owner "$owner" --url "https://github.com/$repo/issues/$issue" --format json --jq .id)
    gh project item-edit --id "$item" --project-id "$project_id" \
      --field-id "$field" --single-select-option-id "$option" >/dev/null
  done
}

[[ $# -ge 2 ]] || usage
command=$1
shift
case $command in
  show) ;;
  set)
    [[ $# -ge 2 ]] || usage
    status=$1
    shift
    ;;
  *) usage ;;
esac
for issue in "$@"; do
  [[ $issue =~ ^[0-9]+$ ]] || usage
done
[[ $command == show ]] || set_status "$status" "$@"
show "$@"
