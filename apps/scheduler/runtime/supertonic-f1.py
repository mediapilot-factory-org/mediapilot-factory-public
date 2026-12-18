"""CPU-only Sherpa-ONNX process for the pinned Supertonic 3 F1 voice."""

from array import array
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
import sys


def files_match(directory, expected):
    try:
        for filename, sha256 in expected.items():
            with (directory / filename).open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != sha256:
                    return False
        return True
    except OSError:
        return False


def render(directory, pin, request):
    try:
        if any(importlib.metadata.version(package) != pin["engineVersion"]
               for package in ("sherpa-onnx", "sherpa-onnx-core")):
            return 78
    except importlib.metadata.PackageNotFoundError:
        return 78

    from sherpa_onnx import (
        GenerationConfig, OfflineTts, OfflineTtsConfig, OfflineTtsModelConfig,
        OfflineTtsSupertonicModelConfig,
    )

    tts = OfflineTts(OfflineTtsConfig(model=OfflineTtsModelConfig(
        supertonic=OfflineTtsSupertonicModelConfig(
            duration_predictor=str(directory / "duration_predictor.int8.onnx"),
            text_encoder=str(directory / "text_encoder.int8.onnx"),
            vector_estimator=str(directory / "vector_estimator.int8.onnx"),
            vocoder=str(directory / "vocoder.int8.onnx"),
            tts_json=str(directory / "tts.json"),
            unicode_indexer=str(directory / "unicode_indexer.bin"),
            voice_style=str(directory / "voice.bin"),
        ),
        num_threads=pin["threads"],
        provider="cpu",
    )))
    generation = GenerationConfig()
    generation.sid = pin["speakerId"]
    generation.speed = pin["speed"]
    generation.num_steps = pin["steps"]
    generation.extra = {"lang": pin["language"]}

    rate = pin["nativeSampleRateHertz"]
    limit = request["maximumPcmBytes"]
    frames = 0
    starts = []
    for unit in request["units"]:
        starts.append(frames)
        audio = tts.generate(unit["text"], generation)
        samples = audio.samples
        if audio.sample_rate != rate or not samples or not all(math.isfinite(sample) for sample in samples):
            return 65
        pause = round(unit["pauseAfterMs"] * rate / 1000)
        frames += len(samples) + pause
        if frames * 2 > limit:
            return 75
        pcm = array("h", (round(max(-1.0, min(1.0, sample)) * 32767) for sample in samples))
        if sys.byteorder != "little":
            pcm.byteswap()
        sys.stdout.buffer.write(pcm.tobytes())
        sys.stdout.buffer.write(b"\x00\x00" * pause)

    sys.stderr.write("MEDIAPILOT_SUPERTONIC_F1_V1 " + json.dumps(starts, separators=(",", ":")) + "\n")
    return 0


def main():
    pin = json.loads(Path(__file__).with_name("supertonic-f1-model.json").read_text(encoding="utf-8"))
    files = pin.pop("files")
    directory = Path(sys.argv[1])
    if not files_match(directory, files):
        return 78
    if sys.argv[2:] == ["--verify-model"]:
        return 0

    maximum_request_bytes = 512 * 1024
    request_bytes = sys.stdin.buffer.read(maximum_request_bytes + 1)
    if len(request_bytes) > maximum_request_bytes:
        return 65
    request = json.loads(request_bytes)
    if not all(request["pin"].get(key) == value for key, value in pin.items()):
        return 78
    units = request["units"]
    limit = request["maximumPcmBytes"]
    if (type(limit) is not int or not 2 <= limit <= 64 * 1024 * 1024 or not 1 <= len(units) <= 200
            or any(not isinstance(unit["text"], str) or not unit["text"].strip()
                   or type(unit["pauseAfterMs"]) is not int or not 0 <= unit["pauseAfterMs"] <= 1000
                   for unit in units)):
        return 65
    return render(directory, pin, request)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(70)
