# S9-001 official segment evidence

Generated only with `docker.io/jrottenberg/ffmpeg:8.1.2-ubuntu2404@sha256:57d8a4e1faad52686fb295d84c3e5f2e109404c5161bc26c1ff7557b49de0ee1` on `linux/amd64`. The three MP4 files are silent 1920x1080 CFR 30 H.264 High/4.0 segments. Their normalized ffprobe reports and canonical manifests are retained beside the exact S8 PASS freezes/reports used by Application.

The six `runtime-proof-*.txt` files are the normalized complete version/build and capability outputs attested before rendering; their exact byte lengths and SHA-256 fingerprints are published in `runtime-policy.json`. Runtime input and output are separate mounts: `/input` is read-only and `/output` is the only bind mount writable by FFmpeg. Concurrent Node renderer processes sharing the host lock path are serialized to one active render.

Every Docker launch has a controlled unique name. Docker-direct evidence containers use the explicit `mpf-s9-001-evidence-*` prefix; the shared pinned runner retains `--rm`, force-removes the exact name in a bounded `finally`, and verifies its absence after success, failure, timeout, or cancellation. Smoke execution uses the same runner, while the official FFmpeg and ffprobe wrappers delegate to one shared shell runtime with the same naming, isolation, and cleanup invariants.

Reproduce on Linux CI:

```bash
MEDIAPILOT_VIDEO_FFMPEG_PATH="$PWD/scripts/video-ffmpeg-runtime.sh" \
MEDIAPILOT_VIDEO_FFPROBE_PATH="$PWD/scripts/video-ffprobe-runtime.sh" \
pnpm --filter @mediapilot/video-ffmpeg exec tsx ../../scripts/generate-s9-001-evidence.mts
```

On Windows with Docker Desktop, set `MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT=1`. No network is available inside the rendering container; CPU, memory and host-wide concurrency remain bounded by the published policy.
