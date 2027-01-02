#!/usr/bin/env bash
# Lints PR_TITLE with commitlint. Dependabot capitalises "Bump" or not by guessing from recent commits
# (dependabot-core pr_name_prefixer.rb) and has no setting for it (RC-554), so for its own PRs that one
# word is lowercased first. PR_AUTHOR is the PR opener as GitHub reports it, never a commit author.
set -euo pipefail
title=$PR_TITLE
if [ "${PR_AUTHOR:-}" = 'dependabot[bot]' ]; then
  title=${title/'): Bump '/'): bump '}
fi
printf '%s\n' "$title" | bunx --bun commitlint
