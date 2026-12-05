#!/usr/bin/env sh
set -eu

usage() {
	printf "%s\n" "usage: $0 <tag-name>" >&2
}

if [ "$#" -ne 1 ]; then
	usage
	exit 2
fi

tag_name="$1"
notes_file="CHANGELOG.md"
whats_new_file="docs/user/whats-new.md"
whats_new_highlight_limit="10"
codex_bin="${CODEX:-codex}"
codex_model="${CODEX_MODEL:-}"

case "$tag_name" in
	v[0-9]*.[0-9]*.[0-9]*)
		;;
	*)
		printf "%s\n" "release notes require a semantic v* tag, got: ${tag_name}" >&2
		exit 2
		;;
esac

if git rev-parse -q --verify "refs/tags/${tag_name}" >/dev/null; then
	printf "%s\n" "tag already exists: ${tag_name}" >&2
	exit 1
fi

if ! command -v "$codex_bin" >/dev/null 2>&1; then
	printf "%s\n" "Codex CLI not found. Install it or set CODEX=/path/to/codex." >&2
	exit 1
fi

if ! git diff --quiet || ! git diff --cached --quiet; then
	printf "%s\n" "working tree must be clean before preparing release notes" >&2
	exit 1
fi

if [ -f "$notes_file" ] && grep -Fq "## ${tag_name} - " "$notes_file"; then
	printf "%s\n" "${notes_file} already contains release notes for ${tag_name}" >&2
	exit 0
fi

latest_tag="$(git tag --merged HEAD --sort=-version:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)"
if [ -z "$latest_tag" ]; then
	printf "%s\n" "no previous release tag found" >&2
	exit 1
fi

range="${latest_tag}..HEAD"
commit_count="$(git rev-list --count "$range")"
if [ "$commit_count" -eq 0 ]; then
	printf "%s\n" "no commits found in ${range}; nothing to release" >&2
	exit 1
fi

release_date="$(date +%F)"
repo_root="$(git rev-parse --show-toplevel)"
prompt_file="$(mktemp)"
log_file="$(mktemp)"
trap 'rm -f "$prompt_file" "$log_file"' EXIT INT TERM

git log --reverse --format='- %h %s' "$range" > "$log_file"

cat > "$prompt_file" <<EOF
You are preparing kview release notes.

Task:
- Update only ${notes_file} and ${whats_new_file}.
- Add a new release section for ${tag_name} dated ${release_date}.
- Insert it as the newest release section, preserving the existing changelog structure.
- Summarize changes from git range ${range}.
- Write concise user-facing notes grouped into bullets. Prefer meaningful product/workflow summaries over a raw commit list.
- Mention infrastructure, tests, docs, and fixes when they are relevant to the release.
- Keep ${whats_new_file} curated for in-app Help: update its recent highlights with the most relevant user-facing changes, and keep a pointer to ${notes_file} for the full history.
- Keep ${whats_new_file} to at most ${whats_new_highlight_limit} bullets under "## Recent Highlights"; choose the most important user-facing highlights and leave full detail to ${notes_file}.
- In ${whats_new_file}, the full-history pointer must be a markdown link to https://github.com/korex-labs/kview/blob/master/${notes_file}; do not render ${notes_file} as inline code there.
- Do not create commits, tags, or modify any file except ${notes_file} and ${whats_new_file}; the release script will commit the docs after you finish.

Commits in ${range}:
$(cat "$log_file")
EOF

# Honor Codex's configured/default model unless explicitly overridden. Model
# availability depends on the account/provider; do not pin a global fallback.
set -- exec -C "$repo_root" -s workspace-write
if [ -n "${CODEX_MODEL_CATALOG:-}" ]; then
	case "$CODEX_MODEL_CATALOG" in
		/*) ;;
		*) printf '%s\n' 'CODEX_MODEL_CATALOG must be an absolute path' >&2; exit 2 ;;
	esac
	if [ ! -f "$CODEX_MODEL_CATALOG" ] || [ ! -r "$CODEX_MODEL_CATALOG" ]; then
		printf '%s\n' 'CODEX_MODEL_CATALOG must name a readable file' >&2
		exit 2
	fi
	# Pass one TOML string, including any spaces, quotes or backslashes in the path.
	catalog_value=$(python3 -c 'import json, sys; print(json.dumps(sys.argv[1], ensure_ascii=False))' "$CODEX_MODEL_CATALOG")
	set -- "$@" -c "model_catalog_json=$catalog_value"
fi
if [ -n "$codex_model" ]; then
	set -- "$@" -m "$codex_model"
fi
"$codex_bin" "$@" - < "$prompt_file"

changed_files="$(git diff --name-only)"
for changed_file in $changed_files; do
	case "$changed_file" in
		"$notes_file"|"$whats_new_file")
			;;
		*)
			printf "%s\n" "Codex must modify only ${notes_file} and ${whats_new_file}; changed files were:" >&2
			printf "%s\n" "$changed_files" >&2
			exit 1
			;;
	esac
done

if ! printf "%s\n" "$changed_files" | grep -Fxq "$notes_file"; then
	printf "%s\n" "Codex did not modify ${notes_file}" >&2
	exit 1
fi

if ! grep -Fq "## ${tag_name} - " "$notes_file"; then
	printf "%s\n" "${notes_file} does not contain a release section for ${tag_name}" >&2
	exit 1
fi

if [ ! -f "$whats_new_file" ]; then
	printf "%s\n" "${whats_new_file} was not created" >&2
	exit 1
fi

if ! grep -Fq "https://github.com/korex-labs/kview/blob/master/${notes_file}" "$whats_new_file"; then
	printf "%s\n" "${whats_new_file} must link to the GitHub ${notes_file} file for full history" >&2
	exit 1
fi

whats_new_highlight_count="$(
	awk '
		/^## Recent Highlights$/ { in_highlights = 1; next }
		in_highlights && /^## / { in_highlights = 0 }
		in_highlights && /^- / { count++ }
		END { print count + 0 }
	' "$whats_new_file"
)"
if [ "$whats_new_highlight_count" -gt "$whats_new_highlight_limit" ]; then
	printf "%s\n" "${whats_new_file} must contain at most ${whats_new_highlight_limit} Recent Highlights bullets; found ${whats_new_highlight_count}" >&2
	exit 1
fi

git add "$notes_file" "$whats_new_file"
git commit \
	-m "docs(changelog): update release notes for ${tag_name}" \
	-m "Generated release notes and curated in-app highlights from ${range} before tagging ${tag_name}." \
	-m "Verification: scripts/prepare-release-notes.sh ${tag_name}"
