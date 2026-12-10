#!/usr/bin/env bash
# Merge the latest upstream release into the fork's long-lived branch on a
# sync/upstream-<tag> branch and open a pull request for it. Run by
# .github/workflows/sync-upstream.yml; needs GH_TOKEN and GITHUB_REPOSITORY.
#
# Optional environment:
#   UPSTREAM_REPO  upstream owner/name (default small-dream/AIProxy)
#   TARGET_BRANCH  branch that receives upstream releases (default master-ext)
#   TAG            upstream tag to merge (default: latest upstream release)
#   DRY_RUN=1      report the merge result without pushing or opening a PR
set -euo pipefail

upstream_repo="${UPSTREAM_REPO:-small-dream/AIProxy}"
target="${TARGET_BRANCH:-master-ext}"
repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
dry_run="${DRY_RUN:-0}"

tag="${TAG:-}"
if [[ -z "$tag" ]]; then
  tag="$(gh release view --repo "$upstream_repo" --json tagName --jq .tagName)"
fi
branch="sync/upstream-${tag}"

git remote get-url upstream >/dev/null 2>&1 ||
  git remote add upstream "https://github.com/${upstream_repo}.git"
git fetch --quiet --no-tags origin "+refs/heads/${target}:refs/remotes/origin/${target}"
git fetch --quiet --no-tags upstream "+refs/tags/${tag}:refs/upstream-tags/${tag}"
commit="$(git rev-parse "refs/upstream-tags/${tag}^{commit}")"

if git merge-base --is-ancestor "$commit" "origin/${target}"; then
  echo "Upstream ${tag} is already merged into ${target}."
  exit 0
fi

# Any earlier PR for this release, including a closed one, means it has
# already been offered; don't reopen it every day.
existing="$(gh pr list --repo "$repo" --head "$branch" --state all --json url --jq '.[].url')"
if [[ -n "$existing" ]]; then
  echo "Upstream ${tag} already has a sync PR: ${existing}"
  exit 0
fi

git switch --quiet -C "$branch" "origin/${target}"
conflicts=""
if ! git merge --quiet --no-ff -m "Merge upstream ${tag} into ${target}" "$commit"; then
  conflicts="$(git diff --name-only --diff-filter=U)"
  if [[ -z "$conflicts" ]]; then
    echo "Merging upstream ${tag} failed without conflicts." >&2
    exit 1
  fi
  git merge --abort
  # Offer the release commit itself so the PR shows the conflicts against
  # ${target}; resolving them merges ${target} into this branch.
  git switch --quiet -C "$branch" "$commit"
fi

release_url="https://github.com/${upstream_repo}/releases/tag/${tag}"
if [[ -z "$conflicts" ]]; then
  title="Merge upstream ${tag} into ${target}"
  body="Merges upstream [${tag}](${release_url}) into \`${target}\`. It merges itself with a merge commit once CI passes (\`.github/workflows/merge-upstream-sync.yml\`).

To merge by hand, use **Create a merge commit** (not squash or rebase) so upstream history stays an ancestor of \`${target}\`."
else
  title="Merge upstream ${tag} into ${target} (conflicts)"
  body="Upstream [${tag}](${release_url}) does not merge cleanly into \`${target}\`. This branch points at the release commit. Resolve the conflicts and it merges itself with a merge commit once CI passes.

Conflicting files:
$(sed 's/.*/- `&`/' <<<"$conflicts")"
fi
body+="

Opened by \`.github/workflows/sync-upstream.yml\`."

if [[ "$dry_run" == "1" ]]; then
  printf 'Dry run: would push %s and open a PR into %s.\n\n# %s\n\n%s\n' \
    "$branch" "$target" "$title" "$body"
  exit 0
fi

git push --quiet --force origin "HEAD:refs/heads/${branch}"
gh pr create --repo "$repo" --base "$target" --head "$branch" --title "$title" --body "$body"
