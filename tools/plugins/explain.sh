#!/usr/bin/env bash
# What the owner reads before approving the signature (docs/plugins.md, section 8.6): says what is
# different in to-sign/ from what is out, after looking at every part of it itself. The job before this
# one built the whole program and could have been taken over by any of its hundreds of dependencies;
# here nothing is installed, and nothing of that job is believed.
#
#   explain.sh <the repository at the commit that is published>      in the folder with to-sign/
#
# PUBLIC_KEY, KEY_NAME, PLACES, FIRST: as in .github/workflows/plugins.yml. Writes the summary to
# GITHUB_STEP_SUMMARY and what is signed, to the byte, to GITHUB_OUTPUT (sums).
set -euo pipefail
export LC_ALL=C.UTF-8
repo=$1
: "${GITHUB_SHA:?}" "${PUBLIC_KEY:?}" "${KEY_NAME:?}" "${PLACES:?}"
now=$(date +%s)
with() { local f=$1; shift; jq -L "$repo/tools/plugins" "include \"explain\"; $f" "$@"; }
# (what comes from outside is printed through `shown` alone: a line that begins with `::` is a command)
no() { echo "::error::$1"; exit 1; }

# ------------------------------------------------------------------ the files themselves

[ -z "$(find to-sign ! -type f ! -type d)" ] || no "there is something else than files in to-sign"
papers=()
for f in to-sign/sign/*; do
  case "$f" in
    to-sign/sign/official.txt | to-sign/sign/advisories.txt) papers+=("$(basename "$f" .txt)") ;;
    *) no "to-sign/sign has a file that is no paper" ;;
  esac
done
for paper in "${papers[@]}"; do
  f=to-sign/sign/$paper.txt
  # as catalog.mjs writes it: no name twice in one object, no space, nothing that is read in two ways
  jq -cj . "$f" 2> /dev/null | cmp -s - "$f" || no "$paper is not written as it should be"
  wrong=$(with "${paper}_wrong(\$now)" -r --argjson now "$now" "$f") || no "$paper can't be looked at"
  [ -z "$wrong" ] || { printf '%s\n' "$wrong"; no "$paper is not as it should be"; }
done

# ------------------------------------------------------------------ what is out

rm -rf old work && mkdir old work
printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$PUBLIC_KEY" > work/key.pem
# the newest edition that is out, with a good signature; an empty one the first time
newest() {
  local paper=$1 path=$2 best=-1 n=0 code serial
  for place in $PLACES; do
    n=$((n + 1))
    code=$(curl -sS --max-time 60 --max-redirs 0 -o "work/got-$n" -w '%{http_code}' "$place/$path") || code=000
    if [ "$code" = 404 ]; then continue; fi
    if [ "$code" != 200 ]; then
      [ "${FIRST:-}" != true ] || no "$place/$path answered $code: it isn't sure that nothing is out"
      continue
    fi
    [ "${FIRST:-}" != true ] || no "$place/$path is there: this is not the first time"
    jq -je .signed "work/got-$n" > work/text
    { printf 'SpaceKnife plugins\n%s\n' "$paper"; cat work/text; } > work/message
    jq -re --arg k "$KEY_NAME" 'first(.signatures[] | select(.key == $k)) | .sig' "work/got-$n" | base64 -d > work/sig
    openssl pkeyutl -verify -pubin -inkey work/key.pem -rawin -in work/message -sigfile work/sig > /dev/null || no "$place/$path is not well signed"
    serial=$(jq -r .serial work/text)
    if [ "$serial" -gt "$best" ]; then best=$serial; cp work/text "old/$paper.json"; fi
  done
  if [ "$best" -lt 0 ]; then
    [ "${FIRST:-}" = true ] || no "$path is at none of the places"
    echo '{"serial":0,"plugins":[],"advisories":[]}' > "old/$paper.json"
  fi
}
newest official v1/official.json
newest advisories advisories.json
for paper in "${papers[@]}"; do
  [ "$(jq .serial "to-sign/sign/$paper.txt")" = "$(($(jq .serial "old/$paper.json") + 1))" ] || no "$paper has the wrong number"
  cp "to-sign/sign/$paper.txt" "work/$paper.json"
done
# what isn't signed anew stays as it is
for paper in official advisories; do [ -f "work/$paper.json" ] || cp "old/$paper.json" "work/$paper.json"; done

changes() { with "$1" "${@:2}" --slurpfile was "old/$paper.json" "work/$paper.json"; }
paper=official
changes 'releases | without($was[0] | releases)' > work/new.json
changes '. as $now | $was[0] | releases | without($now | releases) | keys' > work/unlisted.json
changes 'releases | other_than($was[0] | releases) | keys' > work/changed.json
[ "$(jq length work/changed.json)" = 0 ] || no "versions that are out were changed"
paper=advisories
changes 'entries | without($was[0] | entries)' > work/told.json
changes 'entries | other_than($was[0] | entries)' > work/retold.json
[ "$(changes '. as $now | $was[0] | entries | without($now | entries) | length')" = 0 ] || no "advisories are gone"

# ------------------------------------------------------------------ the packages

# Of a folder: the same as programs work out of a package, and hold against the catalog before they
# install it (crates/sk-core/src/plugins/package.rs). So whatever is done to a package, one that a
# program takes has these files.
fingerprint() {
  (cd "$1" && find . -type f -printf '%P\n' | LC_ALL=C sort | while IFS= read -r p; do
    printf '%s\0%s\0%s\n' "$p" "$(stat -c %s "$p")" "$(sha256sum < "$p" | cut -d ' ' -f 1)"
  done) | sha256sum | cut -d ' ' -f 1
}
: > work/names
mkdir work/repo work/packed
while IFS=$'\t' read -r id version commit file size sha print; do
  what="$id $version"
  [ "$commit" = "$GITHUB_SHA" ] || no "$what is from another commit"
  from=$repo/plugins/$id
  [ -d "$from" ] || no "$what: there is no plugins/$id"
  [ -z "$(find "$from" ! -type f ! -type d)" ] || no "$what: there are links in plugins/$id"
  mine=work/repo/$id
  cp -r "$from" "$mine"
  # what programs leave out of a package
  find "$mine" -mindepth 1 \( -iname '.git*' -o -iname .ds_store -o -iname thumbs.db -o -iname desktop.ini \) -prune -exec rm -rf {} +
  [ "$(fingerprint "$mine")" = "$print" ] || no "$what: the catalog says other files than plugins/$id has"
  package=to-sign/$file
  [ -f "$package" ] || no "$what: its package is not there"
  [ "$(stat -c %s "$package")" = "$size" ] && [ "$(sha256sum < "$package" | cut -d ' ' -f 1)" = "$sha" ] || no "$what: the package is not the one in the catalog"
  inside=$(unzip -Z1 "$package" 2> /dev/null) || no "$what: its package can't be read"
  # (programs take no package with a name in it twice: nobody could install that version)
  [ -z "$(sort -f <<< "$inside" | uniq -di)" ] || no "$what: its package has a name in it twice"
  if grep -qE '^/|(^|/)\.\.(/|$)|\\' <<< "$inside"; then no "$what: its package has names that lead elsewhere"; fi
  mkdir "work/packed/$id"
  unzip -qq -o -d "work/packed/$id" "$package" < /dev/null > /dev/null 2>&1 || no "$what: its package can't be unpacked"
  diff -r --no-dereference "$mine" "work/packed/$id" > work/differs 2>&1 || { with shown -Rr <<< "$(head -c 2000 work/differs)"; no "$what: its package has other files than plugins/$id"; }
  find "$mine" -type f | wc -l > "work/$id.files"
  echo "$file" >> work/names
done < <(jq -r 'to_entries[].value | [.id, .version, .commit, .file, .size, .sha256, .fingerprint] | @tsv' work/new.json)
if [ -d to-sign/packages ]; then
  [ -z "$(comm -13 <(sort work/names) <(cd to-sign && find packages -type f | sort))" ] || no "a package is not one in the catalog"
fi

# And every word of the papers is the repository's.
python3 -I "$repo/tools/plugins/same.py" "$repo" work || no "what is to be signed isn't what the repository says"

# ------------------------------------------------------------------ said

count() { jq length "work/$1.json"; }
say() { with "$1" -r "${@:2}"; }
{
  echo "## To be signed"
  echo
  echo "- **Advisories: $(count told) new, $(count retold) changed**, $(jq '.advisories | length' work/advisories.json) in all"
  echo "- **Versions of plugins: $(count new) new, $(count unlisted) offered no more**, $(jq '[.plugins[].versions[]] | length' work/official.json) in all, of $(jq '.plugins | length' work/official.json) plugins"
  echo
  echo "Read from the files that are signed. Each package was compared, file by file, with \`plugins/\` at \`$GITHUB_SHA\`, and so was every word below."
  echo
  echo "Approve it when all of this is meant to go out. Go by this part alone: the job before could write a summary of its own."
  for paper in "${papers[@]}"; do
    echo; echo "### $paper, number $(jq .serial "work/$paper.json") (out: $(jq .serial "old/$paper.json"))"
  done
  # as code, four spaces before every line; `shown` leaves nothing in it that ends a line
  if [ "$(count told)" != 0 ]; then
    echo; echo "New advisories:"; echo
    say 'to_entries | sort_by(.value.entry)[].value | "    \(.entry): \(shown)"' work/told.json
  fi
  if [ "$(count retold)" != 0 ]; then
    echo; echo "Changed advisories, as they are out and as they will be:"; echo
    say 'to_entries | sort_by(.value.entry)[] | .key as $k | "    \($k) is:  \($was[0] | entries[$k] | shown)\n    \($k) will: \(.value | shown)"' --slurpfile was old/advisories.json work/retold.json
  fi
  if [ "$(count new)" != 0 ]; then
    echo; echo "New versions:"; echo
    for id in $(jq -r '[.[].id] | unique[]' work/new.json); do
      say '.[] | select(.id == $id) | "    \(.id) \(.version)",
        "      may: \(if .permissions == [] then "nothing" else .permissions | join(", ") | wrapped end)",
        "      talks to: \(if .hosts == [] then "only what the user types" else .hosts | join(", ") | wrapped end)",
        "      runs in \(if .host == "" then "any SpaceKnife" else "SpaceKnife \(.host | shown)" end), on \(if .platforms == [] then "every system" else .platforms | join(", ") end)",
        "      \($files) files, as in plugins/\(.id); \(.size) bytes, sha256 \(.sha256)"' --arg id "$id" --arg files "$(cat "work/$id.files")" work/new.json
    done
  fi
  if [ "$(count unlisted)" != 0 ]; then
    echo; echo "Offered no more:"; echo
    say '.[] | "    \(.)"' work/unlisted.json
  fi
  paper=official
  words='[.plugins[] | {key: .id, value: del(.versions)}] | from_entries'
  changes "$words | . as \$now | (\$was[0] | $words) as \$old | with_entries(select(.value != \$old[.key]))" > work/words.json
  if [ "$(count words)" != 0 ]; then
    echo; echo "Names and descriptions that are new or change:"; echo
    say '.[] | "    \(.id): \(shown)"' work/words.json
  fi
  if [ -s to-sign/notes.txt ]; then
    echo; echo "Notes of the first job:"; echo
    say '"    \(shown)"' -R to-sign/notes.txt
  fi
} > summary.md
# (GitHub shows none that is larger, and then nobody would have read it)
[ "$(stat -c %s summary.md)" -lt 900000 ] || no "it is too much for one summary: publish it in parts"
if grep -qP '\r|.{300}' summary.md; then no "a line of the summary is not as it should be"; fi
cat summary.md >> "$GITHUB_STEP_SUMMARY"
{ echo "sums<<END_OF_SUMS"; (cd to-sign && find sign $([ ! -d packages ] || echo packages) -type f -exec sha256sum {} + | sort -k 2); echo "END_OF_SUMS"; } | tee -a "$GITHUB_OUTPUT"
