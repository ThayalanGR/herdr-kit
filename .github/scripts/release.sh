#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
fail() { echo "$*" >&2; exit 1; }
tag=$RELEASE_TAG
[[ "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ && "$tag" == "v$(cat VERSION)" ]] || fail "Unexpected release version"
[[ "$GITHUB_REF" == refs/heads/main && "$GITHUB_SHA" == "$(git rev-parse HEAD)" ]] || fail "Expected main"
[[ "$(git ls-remote --exit-code origin refs/heads/main | cut -f1)" == "$GITHUB_SHA" ]] || fail "Main moved"
[[ "$PUBLIC_KEY" =~ ^ssh-ed25519\ [a-zA-Z0-9+/=]+$ ]] || fail "Missing bridge public key"
printf 'kit %s\n' "$PUBLIC_KEY" > "$RUNNER_TEMP/signers"
bridge=refs/tags/v0.5.0
ref="refs/tags/$tag"
git -c gpg.program=/bin/false -c gpg.x509.program=/bin/false \
  -c gpg.ssh.allowedSignersFile="$RUNNER_TEMP/signers" verify-tag "$bridge"
[[ "$(git cat-file tag "$bridge" | sed -n '3p')" == 'tag v0.5.0' ]] || fail "Wrong bridge tag"
git merge-base --is-ancestor "$bridge" HEAD
if [[ "$ref" == "$bridge" ]]; then
  [[ "$(git rev-parse "$bridge^{commit}")" == "$GITHUB_SHA" ]] || fail "Wrong bridge revision"
  marker="refs/tags/published-$tag"
else
  [[ "$(printf '%s\n' v0.5.0 "$tag" | sort -V | head -1)" == v0.5.0 ]] || fail "Version predates migration"
  [[ "$(git rev-parse refs/tags/published-v0.5.0)" == "$(git rev-parse "$bridge")" ]] || fail "Publish the bridge first"
  marker="refs/tags/attested-$tag"
  if git show-ref --verify --quiet "$ref"; then
    [[ "$(git rev-parse "$ref")" == "$GITHUB_SHA" ]] || fail "Tag already points elsewhere"
  fi
fi
archive="herdr-kit-${tag#v}.tar.gz"
if [[ "$1" == prepare ]]; then
  bash package.sh
  printf '%s %s\n' "$tag" "$GITHUB_SHA" > dist/source.txt
  exit 0
fi
[[ "$1" == publish ]] || fail "Unknown release step"
verify() {
  local dir=$1
  for file in source.txt "$archive"; do
    gh attestation verify "$dir/$file" --bundle "$dir/provenance.json" --repo "$GITHUB_REPOSITORY" \
      --cert-identity "https://github.com/$GITHUB_REPOSITORY/.github/workflows/release.yml@refs/heads/main" \
      --cert-oidc-issuer https://token.actions.githubusercontent.com --source-ref refs/heads/main \
      --source-digest "$GITHUB_SHA" --deny-self-hosted-runners
  done
  (cd "$dir" && shasum -a 256 -c "$archive.sha256")
}
cp "$BUNDLE" dist/provenance.json
verify dist
if ! git show-ref --verify --quiet "$ref"; then
  git push origin "$GITHUB_SHA:$ref"
  git update-ref "$ref" "$GITHUB_SHA"
fi
if gh release view "$tag" >/dev/null 2>&1; then
  [[ "$(gh release view "$tag" --json isDraft,isPrerelease --jq '.isDraft or .isPrerelease')" == false ]]
else
  gh release create "$tag" "dist/$archive" "dist/$archive.sha256" dist/source.txt dist/provenance.json \
    --verify-tag --generate-notes --notes "Hybrid workers run with full access by default. See README before enabling Hybrid. Future automatic updates require GitHub CLI (gh)."
fi
assets="$RUNNER_TEMP/assets"
gh release download "$tag" --dir "$assets"
for file in source.txt "$archive" "$archive.sha256"; do cmp "dist/$file" "$assets/$file"; done
verify "$assets"
[[ "$(git ls-remote --refs origin "$ref" | cut -f1)" == "$(git rev-parse "$ref")" ]]
git push origin "$ref:$marker"
[[ "$(git rev-parse "$ref")" == "$(git ls-remote --refs origin "$marker" | cut -f1)" ]]
