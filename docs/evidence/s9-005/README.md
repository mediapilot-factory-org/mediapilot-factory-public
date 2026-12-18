# S9-005 deterministic subtitle burn evidence

This corpus builds and rehydrates one authoritative graph: approved `ScriptVersion`, READY `NarrativeTiming`, published `TemplateVersion`, PASS RenderPlan freeze/report, real S9-001 segments, the S9-003 `VideoMasterManifestV1`, and the pinned runtime. It then burns the derived track through `BurnSubtitles -> FfmpegSubtitleBurner -> docker.io/jrottenberg/ffmpeg:8.1.2-ubuntu2404@sha256:57d8a4e1faad52686fb295d84c3e5f2e109404c5161bc26c1ff7557b49de0ee1`. Both the input Video Master and S9-005 output are video-only H.264 High, yuv420p, CFR 30/1, 1920x1080 with time base 1/90000. The fixture deliberately keeps the ScriptVersion estimate distinct from the real NarrativeTiming/audio duration, and the published TemplateVersion zone layout/typography references are checked against the explicit S9-005 policy bindings.

The policy pins DejaVu Sans Book to `/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf` and SHA-256 `ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280`. Fontconfig and libass observations are retained in `font-proof.json`; fallback is forbidden. `safe-zone-proof.json` binds nominal real frames to the fixed published geometry. `safe-zone-adversarial-proof.json` and its frames exercise two lines of 24/23 wide `W` glyphs in every zone at the accepted geometry limit; the static worst-case bounds and every real bbox are retained.

Reproduce on Windows with Docker Desktop:

```powershell
$env:MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT='1'
.\packages\video-ffmpeg\node_modules\.bin\tsx.cmd scripts/generate-s9-005-evidence.mts
```

Set `MEDIAPILOT_S9_005_EVIDENCE_DIRECTORY` only to a child of `.tmp-s9-005-evidence-runs` to generate a comparison corpus without replacing the official directory. `SHA256SUMS` hashes every other committed file and is verified by the package evidence test.
