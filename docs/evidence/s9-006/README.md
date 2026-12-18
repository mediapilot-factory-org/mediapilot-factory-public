# S9-006 real ffprobe quality-gate evidence

`media.mp4` is the deterministic S9-005 subtitle-burn output, copied with its authoritative `subtitle-burn.manifest.json`. The generator verifies the manifest identity, SHA-256, byte size, workspace and runtime proof, then runs `FfmpegQualityInspector` through the digest-pinned FFmpeg 8.1 Docker runtime. Its real normalized observations feed both reports. The nominal policy is derived from the rehydrated subtitle-burn manifest and passes. The FAIL case inspects the same real, silent media under an explicit policy that requires one audio stream; its `AUDIO_STREAM_COUNT` gate therefore fails without synthetic observations. `SHA256SUMS` covers every other corpus file.

Rebuild with Docker Desktop:

```powershell
$env:MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT='1'
.\packages\video-ffmpeg\node_modules\.bin\tsx.cmd scripts/generate-s9-006-evidence.mts
```
