#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
version=$(git show HEAD:VERSION)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
mkdir -p dist
archive="herdr-kit-$version.tar.gz"
extra=()
if [[ -n "${PUBLIC_KEY:-}" ]]; then
  printf '%s\n' "$PUBLIC_KEY" > dist/release.pub
  printf 'https://github.com/%s.git\n' "${GITHUB_REPOSITORY:?}" > dist/release.origin
  extra=(--add-file=dist/release.pub --add-file=dist/release.origin)
fi
git archive --prefix="herdr-kit-$version/" ${extra[@]+"${extra[@]}"} --format=tar.gz -o "dist/$archive" HEAD -- \
  VERSION LICENSE LICENSE.icons NOTICE README.md CONTRIBUTING.md docs defaults.json preferences.json layout.json \
  bin bridge mods skills templates herdr-kit install.command
cd dist
if [[ -f release.pub ]]; then unlink release.pub; unlink release.origin; fi
shasum -a 256 "$archive" > "$archive.sha256"
