# S9-003 video concatenation evidence

This corpus is generated end to end from one validated three-scene RenderPlan freeze and its exact PASS report. The pinned S9-001 runtime renders the three exact SegmentRenderRequests, then `ConcatenateVideoMaster -> FfmpegVideoConcatenator -> test Object Storage -> verified reread` processes a mixed input order.

The master is silent H.264 High/4.0, 1920x1080 CFR 30/1 with time base 1/90000. Packet DTS monotonicity and decoded best-effort presentation timestamps are measured separately. The calculated boundary report records both cumulative boundaries at frames 30 and 60, with observed frames/timestamps and zero deviation. A second call is a verified Object Storage hit and performs no new concatenation.

The `contentHash` fields inside contracts hash their canonical contract payloads. `SHA256SUMS` independently hashes the retained evidence files themselves.
