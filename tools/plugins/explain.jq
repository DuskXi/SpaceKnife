# For explain.sh: whether a paper that is to be signed is what it should be, in every field, and its
# words as a person can read them without being misled. Nothing of the first job is believed here.

# ------------------------------------------------------------------ to be read

def hex: [recurse(if . >= 16 then . / 16 | floor else empty end) % 16] | reverse | map("0123456789abcdef"[.:. + 1]) | join("");

# What is seen as itself: plain signs, letters with accents, dashes and quotes, Japanese and Chinese.
# Everything else is spelled out: what breaks a line for some program, what can't be seen, what turns
# the direction of writing.
def plain: (. >= 32 and . < 127) or (. >= 161 and . <= 591 and . != 173) or (. >= 8208 and . <= 8231)
  or (. >= 12289 and . <= 12543) or (. >= 13312 and . <= 40959) or (. >= 65281 and . <= 65374);

# In lines that nobody has to scroll sideways for.
def wrapped: . as $s | [range(0; length; 100) as $i | $s[$i:$i + 100]] | join("\n        ");

# A value in one piece.
def shown:
  tojson | [explode[] | if plain then [.] | implode else "\\u{" + hex + "}" end] | join("")
  | wrapped;

# ------------------------------------------------------------------ as it should be

# (`^` and `$` would be the ends of any line)
def is($re): type == "string" and test("\\A(?:" + $re + ")\\z");
def whole($least; $most): type == "number" and . == floor and . >= $least and . <= $most;
def text($most): type == "string" and length <= $most;
def list($most): type == "array" and length <= $most and (unique | length) == length;
def fields($must; $may): type == "object" and ($must - keys) == [] and (keys - $must - $may) == [];
def there($name; f): (has($name) | not) or (.[$name] | f);
def lang: is("[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}");
def version: is("[0-9]{1,9}\\.[0-9]{1,9}\\.[0-9]{1,9}(-[0-9A-Za-z.-]{1,40})?(\\+[0-9A-Za-z.-]{1,40})?");
def id: is("[a-z0-9]+([.-][a-z0-9]+)+") and length <= 64;
# made just now
def recent($now): is("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z") and (fromdateiso8601 | . <= $now + 600 and . >= $now - 7200);

def release_ok($id):
  fields(["version", "api", "host", "platforms", "size", "sha256", "fingerprint", "permissions", "hosts", "commit", "file"]; [])
  and (.version | version)
  and (.api | whole(1; 1000))
  and (.host | is("[0-9A-Za-z.<>=~^*, +-]{0,100}"))
  and (.platforms | list(3) and all(.[]; IN("windows", "linux", "macos")))
  and (.size | whole(1; 52428800))
  and (.sha256 | is("[0-9a-f]{64}")) and (.fingerprint | is("[0-9a-f]{64}")) and (.commit | is("[0-9a-f]{40}"))
  and (.permissions | list(50) and all(.[]; is("[a-z]+(\\.[a-z]+){0,3}")))
  and (.hosts | list(50) and all(.[]; is("(\\[[0-9a-f:]{2,45}\\]|[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?)(:[0-9]{1,5})?")))
  and .file == "packages/\($id)/\(.version)-\(.sha256[0:16]).skplugin";

def listing_ok:
  fields(["id", "name", "description", "i18n", "repository", "versions"]; [])
  and (.id | id and startswith("spaceknife."))
  and (.name | text(60)) and (.description | text(300))
  and (.i18n | type == "object" and length <= 30 and all(to_entries[]; (.key | lang)
    and (.value | fields([]; ["name", "description"]) and all(.[]; text(300)))))
  and (.repository | text(200) and is("(https://[!-~]*)?"))
  and (.id as $id | .versions | type == "array" and length > 0 and length <= 1000
    and all(.[]; release_ok($id)) and (map(.version) | list(1000)));

def words: type == "object" and length > 0 and length <= 30 and all(to_entries[]; (.key | lang) and (.value | text(400)));
def advisory_ok:
  type == "object" and (.kind as $kind
    | ({"official": ["versions", "below"], "listed": ["versions", "below"], "repository": ["path", "commits"], "fingerprint": []}[$kind // ""]) as $may
    | ({"official": ["id"], "listed": ["id"], "repository": ["repository"], "fingerprint": ["fingerprint"]}[$kind // ""]) as $must
    | $may != null and fields(["entry", "kind"] + $must; ["why", "reason", "advice", "date", "withdrawn"] + $may))
  and (.entry | whole(1; 1000000000))
  and there("why"; is("[a-z-]{1,40}"))
  and there("reason"; words) and there("advice"; words)
  and there("date"; is("[0-9]{4}-[0-9]{2}-[0-9]{2}"))
  and there("withdrawn"; type == "boolean")
  and there("id"; id) and there("below"; version)
  and there("versions"; list(1000) and length > 0 and all(.[]; version))
  and there("repository"; text(300) and is("https://[!-~]+"))
  and there("path"; text(300))
  and there("commits"; list(1000) and length > 0 and all(.[]; is("[0-9a-f]{40}")))
  and there("fingerprint"; is("[0-9a-f]{64}"))
  and (.withdrawn == true or (has("reason") and has("why")));

# What is wrong with a paper: one line for each thing, nothing when it is right.
def official_wrong($now):
  if fields(["format", "serial", "generated", "plugins"]; []) | not then "it has other fields than a catalog has"
  else
    (if .format != 1 then "its format isn't 1" else empty end),
    (if .serial | whole(1; 1000000000) | not then "its number is none" else empty end),
    (if .generated | recent($now) | not then "it wasn't made just now" else empty end),
    (if .plugins | type != "array" or length > 1000 then "it has no list of plugins"
      else (.plugins[] | select(listing_ok | not) | "a plugin in it is not as it should be: \(shown)"),
        (.plugins | map(.id?) | if (unique | length) != length then "it has a plugin twice" else empty end) end)
  end;
def advisories_wrong($now):
  if fields(["serial", "generated", "advisories"]; []) | not then "it has other fields than advisories have"
  else
    (if .serial | whole(1; 1000000000) | not then "its number is none" else empty end),
    (if .generated | recent($now) | not then "it wasn't made just now" else empty end),
    (if .advisories | type != "array" or length > 100000 then "it has no list of advisories"
      else (.advisories[] | select(advisory_ok | not) | "an advisory in it is not as it should be: \(shown)"),
        (.advisories | map(.entry?) | if (unique | length) != length then "it has a number twice" else empty end) end)
  end;

# ------------------------------------------------------------------ what is new

# "id version" → the release
def releases: [.plugins[] | .id as $id | .versions[] | {key: "\($id) \(.version)", value: (. + {id: $id})}] | from_entries;
def entries: [.advisories[] | {key: (.entry | tostring), value: .}] | from_entries;
def without($other): with_entries(select(.key as $k | $other | has($k) | not));
def other_than($other): with_entries(select(.key as $k | .value as $v | $other | has($k) and .[$k] != $v));
