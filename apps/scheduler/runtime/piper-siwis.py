"""Offline process for the Scheduler's pinned Piper Siwis qualification."""

import hashlib
import importlib.metadata
import json
from pathlib import Path
import sys


def verify_file(path, expected):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == expected


def main():
    request_bytes = sys.stdin.buffer.read(512 * 1024 + 1)
    if len(request_bytes) > 512 * 1024:
        return 65
    request = json.loads(request_bytes)
    pin = request["pin"]
    directory = Path(sys.argv[1])
    model = directory / "fr_FR-siwis-medium.onnx"
    configuration = directory / "fr_FR-siwis-medium.onnx.json"
    model_card = directory / "siwis-MODEL_CARD.txt"

    try:
        if (
            importlib.metadata.version("piper-tts") != pin["engineVersion"]
            or not verify_file(model, pin["modelSha256"])
            or not verify_file(configuration, pin["configurationSha256"])
            or not verify_file(model_card, pin["modelCardSha256"])
        ):
            return 78
    except (OSError, importlib.metadata.PackageNotFoundError):
        return 78

    from piper import PiperVoice, SynthesisConfig

    voice = PiperVoice.load(model, config_path=configuration, use_cuda=False)
    rate = pin["nativeSampleRateHertz"]
    if voice.config.sample_rate != rate:
        return 78
    config = SynthesisConfig(length_scale=pin["lengthScale"])
    starts = []
    pcm = bytearray()
    limit = request["maximumPcmBytes"]
    for unit in request["units"]:
        start = len(pcm) // 2
        starts.append(start)
        for chunk in voice.synthesize(unit["text"], syn_config=config):
            if (chunk.sample_rate, chunk.sample_width, chunk.sample_channels) != (rate, 2, 1):
                return 65
            data = chunk.audio_int16_bytes
            if len(pcm) + len(data) > limit:
                return 65
            pcm.extend(data)
        if len(pcm) // 2 == start:
            return 65
        delay = round(unit["pauseAfterMs"] * rate / 1000)
        if len(pcm) + delay * 2 > limit:
            return 65
        pcm.extend(b"\x00\x00" * delay)

    sys.stderr.write("MEDIAPILOT_PIPER_V1 " + json.dumps(starts, separators=(",", ":")) + "\n")
    sys.stdout.buffer.write(pcm)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(70)
