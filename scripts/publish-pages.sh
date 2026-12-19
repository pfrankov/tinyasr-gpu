#!/usr/bin/env bash
# Run from an Actions checkout of main. Build an independent publication
# history containing only the static artifact. Never reset or force-push main.
set -euo pipefail

site=$(cd "${1:?Expected an extracted site directory}" && pwd -P)
case "${2:?Missing repository visibility}" in
  public) option=--porcelain ;;
  private) option=--dry-run ;;
  *) echo "Unexpected repository visibility" >&2; exit 1 ;;
esac
for path in index.html app.js i18n.js examples.js quality.js personal.js dictionary.js suggestions.js timing.js \
  speakers.js diarization.js speaker-groups.js speaker-text.js voice-models.js soundtrack.js worker.js \
  search.js search-models.js search-worker.js tinyasr_bg.wasm example.opus example-en.opus \
  rank-models.js demo-score.js wer-worker.js example.wer.json example-en.wer.json LICENSE NOTICE.md fonts/OFL.txt; do
  test -s "$site/$path" || { echo "Missing $path" >&2; exit 1; }
done
if [[ -e "$site/.git" || -n "$(find "$site" \( -type l -o -name '*.tzf*' -o -name '*.onnx*' -o -name '*.safetensors*' -o -name '*.bin' -o -name '*.bin.*' -o -name 'tokenizer.json' -o -name '.*' \) -print -quit)" ]]; then
  echo "Expected only public web assets" >&2
  exit 1
fi

source_sha=$(git rev-parse HEAD)
test "$source_sha" = "${GITHUB_SHA:?Missing source revision}"
refs=$(git ls-remote --heads origin refs/heads/main refs/heads/gh-pages)
if [[ "$(awk '$2=="refs/heads/main"{print $1}' <<< "$refs")" != "$source_sha" ]]; then
  echo "Skipping a superseded build of $source_sha"
  exit 0
fi
parent=$(awk '$2=="refs/heads/gh-pages"{print $1}' <<< "$refs")
name=$(git log -1 --format=%an)
email=$(git log -1 --format=%ae)
message="Publish TinyASR from $source_sha"
printf '%s\n' "$source_sha" > "$site/revision.txt"
touch "$site/.nojekyll"

# Work only inside the disposable artifact directory. Link to the previous
# deployment when present so a parallel update will fail as a non-fast-forward.
git -C "$site" init --quiet --initial-branch=gh-pages
if [[ -n "$parent" ]]; then
  git fetch --quiet --no-tags --depth=1 origin refs/heads/gh-pages:refs/remotes/origin/gh-pages
  test "$(git rev-parse refs/remotes/origin/gh-pages)" = "$parent"
  git -C "$site" fetch --quiet --no-tags --depth=1 "$PWD" refs/remotes/origin/gh-pages
  git -C "$site" reset --quiet --soft FETCH_HEAD
fi
git -C "$site" add --all --force
if ! git -C "$site" diff --cached --quiet; then
  git -C "$site" -c user.name='github-actions[bot]' \
    -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit --quiet --author="$name <$email>" -m "$message"
  test "$(git -C "$site" log -1 --format=%an)" = "$name"
  test "$(git -C "$site" log -1 --format=%ae)" = "$email"
  test "$(git -C "$site" log -1 --format=%B)" = "$message"
  git fetch --quiet --no-tags "$site" refs/heads/gh-pages
  git push "$option" origin FETCH_HEAD:refs/heads/gh-pages
fi
if [[ "$2" == private ]]; then
  echo 'Private repository. The deployment was checked with git push --dry-run. No branch was published.'
else
  echo 'published=true' >> "${GITHUB_OUTPUT:?Missing Actions output file}"
fi
