# S9-007 coherent Artifact Manifest evidence

This corpus replays one new, isolated `s9-007-*` authority graph. A deterministic test VoiceProvider supplies WAV input to the real `GenerateAudioMaster` use case; its READY generation, artifact, Audio Master manifest, quality assessment, quality manifest, and NarrativeTiming are retained without hand-authored hashes. The same Audio Master and NarrativeTiming bind one validated RenderPlan and PASS freeze.

The pinned S9 runtime then executes the published contracts in order: three Segment renders, Video Master concatenation, narration-only Audio Mix, Subtitle Burn, real ffprobe quality inspection, and Artifact Manifest creation. The manifest retains the exact final bundle: the silent Video Master, separately durable Audio Mix, burned-subtitle video, PASS QC report, policies, runtime, and upstream authorities. No mux or additional render is invented because the published S9 contracts deliberately keep the durable Audio Mix and video artifacts separate. Existing S9-001 through S9-006 corpora are not reused as graph authorities and are not modified; only the universal pinned runtime attestation outputs are copied.

Promotion evidence records CREATED followed by exact REUSED results, an uncertain write reconciled by exact HEAD/GET, and an uncertain absent write classified as reconciliation-required. Artifact Manifest promotion creates one new immutable JSON object, so a partial two-object Artifact Manifest state is not applicable. The real media stages retain their existing media-plus-manifest promotion proofs; S9-007 does not recopy already durable media to manufacture a pseudo-transaction. The security scanner is executed on the exact manifest. `SHA256SUMS` covers every other file exactly; the package evidence test rejects missing, extra, unledgered, or divergent files and reconstructs the Artifact Manifest independently.

Replay with Docker Desktop:

```powershell
$env:MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT='1'
.\packages\video-ffmpeg\node_modules\.bin\tsx.cmd scripts/generate-s9-007-evidence.mts
```

Set `MEDIAPILOT_S9_007_EVIDENCE_DIRECTORY` only to a child of `.tmp-s9-007-evidence-runs` to create a comparison corpus without replacing the official directory.
