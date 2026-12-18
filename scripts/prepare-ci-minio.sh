#!/usr/bin/env bash
set -euo pipefail

[[ "$CI" == true && "$GITHUB_ACTIONS" == true && "$RUNNER_ENVIRONMENT" == github-hosted && "${GITHUB_REPOSITORY:-}" == mediapilot-factory-org/mediapilot-factory-public ]] || {
  echo "STOP: MinIO qualification requires a real GitHub-hosted job." >&2; exit 64;
}
[[ "$(go env GOVERSION)" == go1.24.9 ]] || { echo "STOP: unexpected Go toolchain." >&2; exit 64; }

readonly expected_commit=0d7408fc9969caf07de6a8c3a84f9fbb10a6739e
readonly expected_tag_object=f19c534b9f457773dcd043d977433e1a71525c3b
readonly release=RELEASE.2025-04-22T22-12-26Z
readonly publisher_image=ghcr.io/coollabsio/minio@sha256:d8cfccee3f7bf0182d89c223b2ff53b94c9a88237bc0dd5733dd49fa0f4dab4c
readonly publisher_index=ghcr.io/coollabsio/minio@sha256:a4938f37f1be1841b8e7b627ad0207b265345fd0d063e42d7410c78af0e63e68
readonly validator="$GITHUB_WORKSPACE/scripts/ci-minio-provenance.mjs"
work="$(mktemp -d "$RUNNER_TEMP/mpf-ci-minio.XXXXXX")"
probe=""
cleanup() {
  if [[ -n "$probe" ]]; then docker rm --volumes "$probe" >/dev/null; fi
  [[ "$work" == "$RUNNER_TEMP"/mpf-ci-minio.* && -d "$work" ]] && rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

docker pull --platform linux/amd64 "$publisher_image"
docker image inspect "$publisher_image" > "$work/oci.json"
node --input-type=module - "$work/oci.json" "$publisher_image" <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const [image] = JSON.parse(readFileSync(process.argv[2], "utf8"));
assert.equal(image.Os, "linux");
assert.equal(image.Architecture, "amd64");
assert.ok(image.RepoDigests.includes(process.argv[3]));
console.log(JSON.stringify({ id: image.Id, digests: image.RepoDigests, os: image.Os,
  architecture: image.Architecture, created: image.Created, labels: image.Config.Labels }));
NODE
# Attestation availability is recorded, never substituted for verified source identity.
if docker buildx imagetools inspect --format '{{json .Provenance}}' "$publisher_index" > "$work/oci-provenance.json"; then
  cat "$work/oci-provenance.json"
else
  echo "OCI build provenance unavailable; no attestation claim."
fi
# Extract the existing binary from a never-started container.
probe="$(docker create --platform linux/amd64 --network none --read-only --cap-drop ALL --security-opt no-new-privileges --entrypoint /usr/bin/minio "$publisher_image" --version)"
docker cp "$probe:/usr/bin/minio" "$work/publisher-minio"
docker rm --volumes "$probe" >/dev/null
probe=""
go version -m "$work/publisher-minio" | tee "$work/publisher-build-info.txt"
sha256sum "$work/publisher-minio"
chosen_image="$publisher_image"

if node "$validator" "$work/publisher-build-info.txt"; then
  echo "MINIO_SOURCE=reviewed-publisher-with-exact-vcs"
else
  echo "Publisher metadata does not bind the exact clean revision; build signed source."
  curl --fail --location --silent --show-error \
    "https://api.github.com/repos/minio/minio/git/tags/$expected_tag_object" > "$work/tag.json"
  node --input-type=module - "$work/tag.json" <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const tag = JSON.parse(readFileSync(process.argv[2], "utf8"));
assert.equal(tag.sha, "f19c534b9f457773dcd043d977433e1a71525c3b");
assert.equal(tag.tag, "RELEASE.2025-04-22T22-12-26Z");
assert.equal(tag.object.type, "commit");
assert.equal(tag.object.sha, "0d7408fc9969caf07de6a8c3a84f9fbb10a6739e");
assert.equal(tag.verification.verified, true);
assert.equal(tag.verification.reason, "valid");
console.log(JSON.stringify({ signedTag: tag.sha, commit: tag.object.sha, verified: true }));
NODE
  git init --quiet "$work/source"
  git -C "$work/source" remote add origin https://github.com/minio/minio.git
  git -C "$work/source" fetch --quiet --depth=1 origin "refs/tags/$release"
  [[ "$(git -C "$work/source" rev-parse 'FETCH_HEAD^{tag}')" == "$expected_tag_object" ]]
  git -C "$work/source" checkout --quiet --detach "$expected_commit"
  [[ "$(git -C "$work/source" rev-parse HEAD)" == "$expected_commit" ]]
  [[ -z "$(git -C "$work/source" status --porcelain)" ]]
  mkdir "$work/image"
  (
    cd "$work/source"
    export GOTOOLCHAIN=local GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org
    export GOWORK=off GOFLAGS=-mod=readonly CGO_ENABLED=0 GOOS=linux GOARCH=amd64
    go env GOVERSION GOTOOLCHAIN GOPROXY GOSUMDB GOFLAGS
    go mod download
    go mod verify
    git diff --exit-code -- go.mod go.sum
    # Standard Go VCS stamping, no injected Version/ReleaseTag/CommitID.
    go build -mod=readonly -buildvcs=true -trimpath -o "$work/image/minio" .
    [[ -z "$(git status --porcelain)" ]]
  )
  go version -m "$work/image/minio" | tee "$work/source-build-info.txt"
  node "$validator" "$work/source-build-info.txt"
  sha256sum "$work/image/minio"
  cp /etc/ssl/certs/ca-certificates.crt "$work/image/ca-certificates.crt"
  cat > "$work/image/Dockerfile" <<'DOCKERFILE'
FROM scratch
COPY minio /usr/bin/minio
COPY ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
ENV HOME=/tmp
WORKDIR /data
VOLUME ["/data"]
ENTRYPOINT ["/usr/bin/minio"]
DOCKERFILE
  # No network, RUN instruction, third-party archive or registry publication.
  docker build --network none --iidfile "$work/image-id" "$work/image"
  chosen_image="$(cat "$work/image-id")"
  [[ "$chosen_image" =~ ^sha256:[a-f0-9]{64}$ ]]
  echo "MINIO_SOURCE=verified-signed-source-build"
fi

docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$chosen_image"
docker run --rm --pull never --platform linux/amd64 --network none --read-only \
  --cap-drop ALL --security-opt no-new-privileges \
  --entrypoint /usr/bin/minio "$chosen_image" --version
# Admission uses exact source provenance above, never the human-facing version label.
printf 'image=%s\n' "$chosen_image" >> "$GITHUB_OUTPUT"
