#!/usr/bin/env bash
set -euo pipefail

readonly IMAGE="docker.io/jrottenberg/ffmpeg:8.1.2-ubuntu2404@sha256:57d8a4e1faad52686fb295d84c3e5f2e109404c5161bc26c1ff7557b49de0ee1"
readonly ENTRYPOINT="${1:-}"
if [[ "$ENTRYPOINT" != "ffmpeg" && "$ENTRYPOINT" != "ffprobe" && "$ENTRYPOINT" != "sha256sum" && "$ENTRYPOINT" != "fc-match" ]]; then
  echo "Pinned video runtime entrypoint must be ffmpeg, ffprobe, sha256sum, or fc-match." >&2
  exit 64
fi
shift

readonly CONTAINER_NAME="mpf-video-${ENTRYPOINT}-${BASHPID}"
host_pwd="$PWD"
if [[ "$(uname -s)" == MINGW* ]]; then
  host_pwd="$(pwd -W)"
  export MSYS_NO_PATHCONV=1
fi
readonly HOST_INPUT="$host_pwd/input"
readonly HOST_OUTPUT="$host_pwd/output"
readonly FILTER_QUOTE_ESCAPE="'\\''"
filter_input="${HOST_INPUT//\'/$FILTER_QUOTE_ESCAPE}"
filter_input="${filter_input//:/\\:}"
filter_output="${HOST_OUTPUT//\'/$FILTER_QUOTE_ESCAPE}"
filter_output="${filter_output//:/\\:}"
readonly FILTER_INPUT="$filter_input"
readonly FILTER_OUTPUT="$filter_output"
if [[ ! -d "$HOST_INPUT" || ! -d "$HOST_OUTPUT" ]]; then
  echo "Pinned video runtime requires separate input/ and output/ directories." >&2
  exit 64
fi

cleanup() {
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT TERM INT HUP

mapped_args=()
for argument in "$@"; do
  if [[ "$argument" == "$PWD/input" ]]; then
    mapped_args+=("/input")
  elif [[ "$argument" == "$PWD/input/"* ]]; then
    mapped_args+=("/input/${argument#"$PWD/input/"}")
  elif [[ "$argument" == "$PWD/output" ]]; then
    mapped_args+=("/output")
  elif [[ "$argument" == "$PWD/output/"* ]]; then
    mapped_args+=("/output/${argument#"$PWD/output/"}")
  elif [[ "$argument" == ass=filename=*"/input/subtitles.ass:fontsdir=/usr/share/fonts/truetype/dejavu" ]]; then
    mapped_args+=("ass=filename=/input/subtitles.ass:fontsdir=/usr/share/fonts/truetype/dejavu")
  else
    # Controlled input paths may occur inside the drawtext filter graph.
    mapped_argument="${argument//"$FILTER_INPUT"/"/input"}"
    mapped_argument="${mapped_argument//"$FILTER_OUTPUT"/"/output"}"
    mapped_argument="${mapped_argument//"$HOST_INPUT"/"/input"}"
    mapped_argument="${mapped_argument//"$HOST_OUTPUT"/"/output"}"
    mapped_args+=("$mapped_argument")
  fi
done

# Match the worker ownership contract of PinnedVideoFfmpegDockerRunner.
# Rootless container zero maps to the daemon owner; rootful Docker needs the
# actual worker uid/gid so the caller can chmod the generated bind-mounted files.
security_options="$(docker info --format '{{range .SecurityOptions}}{{println .}}{{end}}')"
if [[ -z "$security_options" ]]; then
  echo "Pinned video runtime requires observable Docker ownership." >&2
  exit 64
fi
if grep -Fxq 'name=rootless' <<< "$security_options"; then
  worker_user="0:0"
elif grep -Fxq 'name=userns' <<< "$security_options"; then
  echo "Pinned video runtime does not support remapped rootful ownership." >&2
  exit 64
else
  worker_user="$(id -u):$(id -g)"
fi

docker run --rm --name "$CONTAINER_NAME" --platform linux/amd64 --cpus 1 --memory 1g \
  --user "$worker_user" \
  --network none --read-only --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  --mount "type=bind,source=$HOST_INPUT,target=/input,readonly" \
  --mount "type=bind,source=$HOST_OUTPUT,target=/output" \
  --workdir /output --entrypoint "$ENTRYPOINT" \
  "$IMAGE" "${mapped_args[@]}"
