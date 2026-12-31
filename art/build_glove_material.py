"""Repaint the glove tiles of the viewmodel atlas as non-repeating tactical-glove materials.

The scanned knit/grip patches tile into visible moire at viewmodel distance, so tiles 0-2
(back, palm, fingertips) are replaced by multi-octave synthetic leather/suede. Tile 3 (sleeve)
is left untouched.
"""

from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

SIZE = 1024
TILE = SIZE // 2
MATERIALS = Path(__file__).resolve().parent.parent / "public" / "assets" / "materials"
rng = np.random.default_rng(7)


def noise(scale):
    field = Image.fromarray((rng.random((TILE, TILE)) * 255).astype(np.uint8))
    blurred = np.asarray(field.filter(ImageFilter.GaussianBlur(scale)), dtype=np.float32)
    blurred -= blurred.mean()
    return blurred / (np.abs(blurred).max() + 1e-6)


def fbm(scales, weights):
    return sum(w * noise(s) for s, w in zip(scales, weights))


def leather(tint, grain, mottling, rough, bump):
    pores = fbm((0.6, 1.2, 2.5), (0.5, 0.35, 0.15))
    cells = np.abs(fbm((3.5, 6), (0.7, 0.3)))
    height = pores * 0.6 - cells * 0.5
    broad = fbm((40, 90), (0.6, 0.4))
    albedo = np.array(tint, np.float32) * (1 + mottling * broad[:, :, None]) + grain * height[:, :, None]
    dy, dx = np.gradient(height)
    normal = np.stack((-dx * bump, dy * bump, np.ones_like(dx)), axis=2)
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)
    roughness = np.clip(rough + 18 * broad - 10 * height, 0, 255)
    return albedo, normal, np.repeat(roughness[:, :, None], 3, axis=2)


TILES = (
    leather((48, 51, 50), 9, 0.10, 175, 5.5),   # back: dark charcoal synthetic leather
    leather((60, 58, 54), 7, 0.10, 214, 3.5),   # palm: slightly warmer suede grip
    leather((64, 60, 55), 7, 0.14, 205, 3.5),   # fingertips: worn suede
)

atlases = {key: Image.open(MATERIALS / f"viewmodel-{key}.jpg").convert("RGB") for key in ("color", "normal", "roughness")}
for tile, (albedo, normal, roughness) in enumerate(TILES):
    origin = (tile % 2 * TILE, tile // 2 * TILE)
    for key, pixels in (("color", albedo), ("normal", (normal * 0.5 + 0.5) * 255), ("roughness", roughness)):
        atlases[key].paste(Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8)), origin)
for key, image in atlases.items():
    image.save(MATERIALS / f"viewmodel-{key}.jpg", quality=92, subsampling=0, optimize=True)
print("glove tiles written")
