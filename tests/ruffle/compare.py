"""Compare static reference renders with the frames reached through the UI."""
import json
from pathlib import Path

import numpy as np
from PIL import Image

folder = Path(".build/images")
cases = json.loads((Path(__file__).resolve().parents[1] / "fixtures/cases.json").read_text(encoding="utf8"))
assert len({(case["id"], n) for case in cases for n in case["shots"]}) == 16
for case in cases:
    for frame in case["shots"]:
        ref = folder / f'{case["id"]}-ref-{frame}.png'
        captured = folder / f'{case["id"]}-html-{frame}.png'
        assert ref.is_file(), "Run tests/ruffle/capture.cjs first"
        assert captured.is_file(), "Run tests/browser/playback.cjs first"
        with Image.open(ref) as source, Image.open(captured) as actual:
            assert source.size == actual.size
            delta = np.abs(
                np.asarray(source.convert("RGB"), dtype=np.int16)
                - np.asarray(actual.convert("RGB"), dtype=np.int16)
            )
        changed = (delta.max(axis=2) > 40).mean()
        print(f"{ref.stem:<16} mean absolute error {delta.mean():.4f}    pixels over 40: {changed:.4%}")
        assert delta.mean() < 1 and changed < 0.005, f"Inspect {captured}"
