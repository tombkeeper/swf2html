"""Compare stationary scenes, excluding device text and the moving light."""
from pathlib import Path
from PIL import Image
import numpy as np

def image(name):
    with Image.open(Path(".build/images") / (name + ".png")) as im:
        assert im.size == (880, 540)
        return np.asarray(im.convert("RGB"), dtype=np.int16)

for mode in ("off", "dawn"):
    a = image("source-" + mode)
    b = image("lighthouse-" + mode)
    mask = np.ones((540, 880), dtype=bool)
    # Ruffle's test font does not include the Chinese device glyphs.
    for x,y,w,h in [(40,25,220,96),(758,30,85,42),(82,470,130,42),
                    (245,471,135,41),(407,470,250,42),(720,470,115,42)]:
        mask[y:y+h,x:x+w] = False
    diff = np.abs(a-b)[mask]
    rate = (diff.max(axis=1)>40).mean()
    print(mode, int(mask.sum()), "pixels, mean channel error", round(diff.mean(),4), "over 40", round(float(rate),6))
    assert diff.mean() < 1 and rate < 0.005
assert image("source-on")[164,293,2] > 185
assert image("source-off")[164,293,2] < 150
assert image("source-space")[164,293,2] > 185
assert image("source-dawn")[200,400,0] > image("source-off")[200,400,0] + 50
