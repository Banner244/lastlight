"""Paint the textures of the shared first-person arms (gloves + jacket sleeves).

Reads the arm meshes of the CC BY 9 mm pack and bakes new, seam-free materials in their UV layout:
panels, knuckle guards and stitching are placed from the hand skeleton, the weave and grain come from
CC0 Poly Haven scans. build_fps_rig.mjs picks up the result.

Usage: python art/paint_viewmodel_arms.py   (needs bpy 4.5, NumPy, Pillow and art/fetch_character_sources.py)
"""

import sys
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from texbake import *  # noqa: E402,F403

ROOT = Path(__file__).resolve().parent.parent
FABRIC = ROOT / "art" / "sources" / "polyhaven"
OUT = ROOT / "art" / "viewmodel-textures"
SIZE = 2048
OUT.mkdir(exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(ROOT / "downloads" / "9mm_pistol__first_person_animations.glb"))
armature = next(o for o in bpy.data.objects if o.type == "ARMATURE")
bones = {b.name.rsplit("_", 1)[0]: (np.array(b.head_local), np.array(b.tail_local)) for b in armature.data.bones if b.name.startswith("DEF-")}


def layout(material):
    obj = next(o for o in bpy.data.objects if o.type == "MESH" and o.data.materials and o.data.materials[0].name == material)
    mesh = obj.data
    mesh.calc_loop_triangles()
    points = np.array([v.co[:] for v in mesh.vertices])
    normals = np.array([v.normal[:] for v in mesh.vertices])
    triangles = np.array([t.vertices[:] for t in mesh.loop_triangles])
    loops = np.array([t.loops[:] for t in mesh.loop_triangles])
    uv = np.array([l.uv[:] for l in mesh.uv_layers[0].data])[loops]
    uv[..., 1] = 1 - uv[..., 1]
    side = points[triangles].mean(1)[:, 0] > 0
    return points, normals, triangles, uv, side


def fabric(name, kind):
    folder = FABRIC / name
    for suffix in (f"{name}_{kind}_1k.jpg", f"{name}_albedo_1k.jpg"):
        if (folder / suffix).exists():
            return load(folder / suffix)
    raise FileNotFoundError(folder / kind)


def grain(name):
    """Zero-mean luminance detail of a scanned material."""
    g = fabric(name, "diff").mean(-1)
    g = g - np.stack([np.roll(g, s, a) for s in (-40, -20, 20, 40) for a in (0, 1)]).mean(0)
    return g / max(g.std(), 1e-4)


def chain(p, points):
    """Distance to a polyline, metres travelled along it and total length."""
    best, along, start = np.full(p.shape[:-1], 9.0, np.float32), np.zeros(p.shape[:-1], np.float32), 0.0
    for a, b in zip(points[:-1], points[1:]):
        d = b - a
        length = np.linalg.norm(d)
        t = np.clip(((p - a) @ d) / length ** 2, 0, 1)
        distance = np.linalg.norm(p - a - t[..., None] * d, axis=-1)
        closer = distance < best
        best = np.where(closer, distance, best)
        along = np.where(closer, start + t * length, along)
        start += length
    return best, along, start


def finish(name, color, height, rough, metal, position, mask, cavity=2.6e-4):
    broad = blur(height, 7)
    ao = np.clip(1 - np.maximum(broad - height, 0) / cavity, 0.35, 1)
    normal = height_to_normal(height, position, mask)
    color = color * (0.55 + 0.45 * ao[..., None])
    to_image(dilate(color, mask)).save(OUT / f"{name}-color.png")
    to_image(dilate(encode_normal(normal), mask)).save(OUT / f"{name}-normal.png")
    to_image(dilate(orm(ao, np.clip(rough, 0.05, 1), metal), mask)).save(OUT / f"{name}-orm.png")
    print(name, "baked")


# ------------------------------------------------------------------ gloves (both hands share one layout)
points, normals, triangles, uv, side = layout("Gloves")
keep = triangles[side]
image, mask = rasterize(SIZE, uv[side], keep, np.concatenate([points, normals], -1)[keep])
P, N = image[..., :3], image[..., 3:]
N /= np.maximum(np.linalg.norm(N, axis=-1, keepdims=True), 1e-6)

wrist = bones["DEF-hand.L"][0]
fingers = {}
for finger in ("thumb", "f_index", "f_middle", "f_ring", "f_pinky"):
    joints = [bones[f"DEF-{finger}.0{k}.L"][0] for k in (1, 2, 3)]
    joints.append(joints[2] + (bones[f"DEF-{finger}.03.L"][1] - joints[2]) * 0.95)
    fingers[finger] = np.array(joints)
knuckles = np.array([fingers[f][0] for f in ("f_index", "f_middle", "f_ring", "f_pinky")])
along = knuckles.mean(0) - wrist
along /= np.linalg.norm(along)
across = knuckles[3] - knuckles[0]
across -= along * (across @ along)
across /= np.linalg.norm(across)
up = np.cross(across, along)
up *= np.sign(up[0])  # the back of the relaxed left hand faces away from the body

q = P - wrist
a, c, h = q @ along, q @ across, q @ up
back = N @ up
hand_length = (knuckles.mean(0) - wrist) @ along

nearest, travel, fraction = np.full(mask.shape, 9.0), np.zeros(mask.shape), np.zeros(mask.shape)
segment = np.zeros(mask.shape)
for joints in fingers.values():
    distance, s, total = chain(P, joints)
    closer = distance < nearest
    lengths = np.linalg.norm(np.diff(joints, axis=0), axis=1)
    edges = np.concatenate([[0], np.cumsum(lengths)])
    k = np.clip(np.searchsorted(edges, s, side="right") - 1, 0, 2)
    nearest = np.where(closer, distance, nearest)
    travel = np.where(closer, s, travel)
    segment = np.where(closer, k + (s - edges[k]) / lengths[k], segment)
    fraction = np.where(closer, s / total, fraction)
is_finger = smooth(0.0, 0.004, travel) * (nearest < 0.03)

wobble = (fbm(P * 60, 3) - 0.5)
palm = smooth(0.12, -0.12, back + wobble * 0.12)           # synthetic suede
tip = smooth(2.02, 2.08, segment) * is_finger                # leather finger caps
cuff = smooth(0.012, 0.006, a)
weave, leather, suede = triplanar(grain("bi_stretch"), P, N, 0.045), triplanar(grain("brown_leather"), P, N, 0.07), triplanar(grain("scuba_suede"), P, N, 0.05)

height = weave * 5.5e-5
color = mix(np.array([0.060, 0.066, 0.072]), np.array([0.105, 0.112, 0.118]), np.clip(0.5 + weave * 0.22, 0, 1))
rough = 0.86 + weave * 0.02
metal = np.zeros_like(rough)


def layer(m, new_color, new_height, new_rough, new_metal=0.0):
    global color, height, rough, metal
    color = mix(color, new_color, m)
    height = mix(height, new_height, m)
    rough = mix(rough, new_rough, m)
    metal = mix(metal, np.zeros_like(rough) + new_metal, m)


def stitch(field, threshold, scale, where, tone=(0.20, 0.205, 0.20)):
    """Sewn seam where a panel field crosses its threshold; scale = metres per field unit."""
    global color, height, rough
    d = (field - threshold) * scale
    groove = np.exp(-(d / 0.0007) ** 2) * where
    height = height - groove * 3.2e-4
    color = color * (1 - 0.45 * groove[..., None])
    line = np.exp(-(((d - 0.0021) / 0.00042) ** 2)) * where
    dash = smooth(-0.25, 0.15, np.sin((P @ np.array([0.61, 0.52, 0.60])) * 2 * np.pi / 0.0034 + 1.5 * np.sin(P[..., 1] * 300)))
    m = line * dash
    color = mix(color, np.array(tone), m * 0.8)
    height = height + m * 1.8e-4
    rough = mix(rough, 0.7, m)


gradient = lambda f: np.maximum(np.hypot(*[np.roll(f, -1, x) - np.roll(f, 1, x) for x in (0, 1)]) /
                                np.maximum(np.linalg.norm(np.roll(P, -1, 1) - np.roll(P, 1, 1), axis=-1) + np.linalg.norm(np.roll(P, -1, 0) - np.roll(P, 1, 0), axis=-1), 1e-6) * 2, 1)

creases = ridge(P * np.array([240, 240, 240]) + wobble[..., None] * 2, 10) * 0.6 + ridge(P * 120, 14) * 0.6
layer(palm, mix(np.array([0.056, 0.051, 0.045]), np.array([0.092, 0.083, 0.072]), np.clip(0.5 + suede * 0.25, 0, 1)), 1.5e-4 + suede * 3.5e-5 - creases * 5e-5, 0.93)
layer(tip, mix(np.array([0.045, 0.046, 0.048]), np.array([0.085, 0.085, 0.086]), np.clip(0.5 + leather * 0.25, 0, 1)), 2.6e-4 + leather * 5e-5 - creases * 6e-5, 0.58 + leather * 0.03)
stitch(back, 0.0, 1 / 60, (1 - tip) * (1 - cuff) * smooth(9, 1, np.abs(gradient(back) - 60) / 60))
stitch(segment, 2.05, 0.028, is_finger)

# Moulded guard over the knuckles, separate pads on the finger backs and a ribbed panel on the hand.
guard = np.zeros(mask.shape)
for k, knuckle in enumerate(knuckles):
    d = q - (knuckle - wrist)
    da, dc = d @ along, d @ across
    guard = np.maximum(guard, smooth(1.12, 0.86, np.sqrt((da / 0.0125) ** 4 + (dc / 0.0088) ** 4) ** 0.5))
guard *= smooth(0.35, 0.6, back)
layer(guard, mix(np.array([0.030, 0.032, 0.035]), np.array([0.055, 0.057, 0.060]), fbm(P * 300, 2)), 1.7e-3 + (noise(P * 1500) - 0.5) * 6e-5, 0.42)

local = segment - np.floor(segment)
pads = smooth(0.2, 0.27, local) * smooth(0.82, 0.75, local) * smooth(0.45, 0.62, back) * is_finger * (1 - tip) * (segment < 2)
ribs = 0.5 + 0.5 * np.cos(local * 2 * np.pi * 5)
layer(pads, np.array([0.040, 0.042, 0.045]), 6e-4 + smooth(0.3, 0.7, ribs) * 5e-4, 0.55)

panel_a = (a / hand_length - 0.47) / 0.24
panel_c = (c - (knuckles[1] - wrist) @ across * 0.7 - (knuckles[2] - wrist) @ across * 0.3) / 0.021
panel = smooth(1.05, 0.93, (np.abs(panel_a) ** 4 + np.abs(panel_c) ** 4) ** 0.25) * smooth(0.3, 0.5, back) * (1 - guard)
chevron = 0.5 + 0.5 * np.cos((a + np.abs(c - np.median(c[mask])) * 0.45) * 2 * np.pi / 0.0062)
layer(panel, mix(np.array([0.050, 0.053, 0.056]), np.array([0.075, 0.078, 0.082]), smooth(0.35, 0.65, chevron)), 3e-4 + smooth(0.35, 0.65, chevron) * 4.5e-4, 0.68)
edge = smooth(0.80, 0.86, (np.abs(panel_a) ** 4 + np.abs(panel_c) ** 4) ** 0.25) * panel
layer(edge * 0.95, np.array([0.50, 0.17, 0.035]), 5e-4 + weave * 3e-5, 0.7)  # restrained squad-colour piping

# Hook-and-loop wrist strap on the knitted cuff.
strap = smooth(-0.022, -0.019, a) * smooth(0.004, 0.001, a)
rib = 0.5 + 0.5 * np.cos(np.arctan2(h, c - np.median(c[mask])) * 90)
layer(cuff * (1 - strap), mix(np.array([0.045, 0.048, 0.052]), np.array([0.085, 0.089, 0.094]), rib), rib * 3.5e-4, 0.9)
layer(strap, mix(np.array([0.050, 0.052, 0.055]), np.array([0.080, 0.082, 0.085]), np.clip(0.5 + weave * 0.3, 0, 1)), 8e-4 + weave * 9e-5, 0.8)

# Dust in the weave, polished high spots on fingertips and guards.
dust = smooth(0.48, 0.78, fbm(P * 55 + 3, 4)) * 0.35 + smooth(0.0, 1.0, blur(height, 9) - height > 1e-4) * 0.25
color = mix(color, np.array([0.30, 0.265, 0.21]), dust * 0.42)
rough = mix(rough, 0.95, dust * 0.5)
wear = smooth(0.55, 0.8, fbm(P * 130 + 9, 3)) * np.clip(tip + guard, 0, 1) * smooth(0.5, 1, fbm(P * 25, 2) + 0.35)
color = mix(color, np.array([0.21, 0.20, 0.19]), wear * 0.5)
finish("gloves", (color * 0.5) ** (1 / 2.2), height, rough, metal, P, mask, 4.5e-4)

# ------------------------------------------------------------------ jacket sleeves
points, normals, triangles, uv, side = layout("Uniform")
image, mask = rasterize(SIZE, uv, triangles, np.concatenate([points, normals], -1)[triangles])
P, N = image[..., :3].copy(), image[..., 3:].copy()
flip = np.where(P[..., :1] < 0, -1.0, 1.0)
P[..., :1] *= flip
N[..., :1] *= flip
N /= np.maximum(np.linalg.norm(N, axis=-1, keepdims=True), 1e-6)
shoulder, elbow, wrist = bones["DEF-upper_arm.L"][0], bones["DEF-forearm.L"][0], bones["DEF-hand.L"][0]
_, s, total = chain(P, np.array([shoulder, elbow, wrist]))
s_elbow = np.linalg.norm(elbow - shoulder)
to_wrist = total - s
fore = (wrist - elbow) / np.linalg.norm(wrist - elbow)
hinge = np.cross(shoulder - elbow, wrist - elbow)
hinge /= np.linalg.norm(hinge)
outer = np.cross(hinge, fore)
outer *= -np.sign(outer @ (shoulder - elbow))  # points away from the bend
# Angle around the limb, measured from the bone so seams run straight regardless of folds in the mesh.
t = np.clip(s - s_elbow, 0, None)[..., None]
upper = (elbow - shoulder) / s_elbow
axis = np.where(s[..., None] < s_elbow, shoulder + upper * s[..., None], elbow + fore * t)
angle = np.arctan2((P - axis) @ hinge, (P - axis) @ outer)

weave = triplanar(grain("caban"), P, N, 0.11)
fine = triplanar(grain("stretch_poplin"), P, N, 0.05)
warp = fbm(P * 14, 3) - 0.5
# Compression folds run around the arm: tight at the elbow and above the cuff, loose in between.
folds = ridge(np.stack([s * 62 + warp * 5, np.cos(angle) * 1.3, np.sin(angle) * 1.3], -1), 3)
gathers = np.exp(-((s - s_elbow) / 0.05) ** 2) + smooth(0.075, 0.02, to_wrist) * 0.9 + 0.22
height = weave * 5e-5 + fine * 2.5e-5 + folds * gathers * 1.5e-3 + warp * 1.2e-3
tone = np.clip(0.5 + weave * 0.16 + fine * 0.10 + (fbm(P * 9, 3) - 0.5) * 0.9, 0, 1)
color = mix(np.array([0.052, 0.060, 0.066]), np.array([0.108, 0.120, 0.128]), tone)
rough = 0.84 + weave * 0.02
metal = np.zeros_like(rough)

patch = smooth(1.05, 0.96, (np.abs((s - s_elbow) / 0.062) ** 3 + np.abs(angle / 1.05) ** 3) ** (1 / 3))
layer(patch, mix(np.array([0.040, 0.044, 0.047]), np.array([0.075, 0.080, 0.083]), np.clip(0.5 + fine * 0.3, 0, 1)), height + 7e-4, 0.72)
patch_field = (np.abs((s - s_elbow) / 0.062) ** 3 + np.abs(angle / 1.05) ** 3) ** (1 / 3)
stitch(1 - patch_field, 0.03, 0.05, np.ones_like(s))
seam = np.abs(np.abs(angle) - 2.35) * 0.045
height = height - np.exp(-(seam / 0.0009) ** 2) * 5e-4
stitch(np.abs(angle), 2.35, 0.045, np.ones_like(s))
hem = smooth(0.030, 0.027, to_wrist)
layer(hem * 0.9, mix(np.array([0.045, 0.050, 0.054]), np.array([0.085, 0.092, 0.097]), np.clip(0.5 + fine * 0.3, 0, 1)), 6e-4 + fine * 5e-5 + folds * 3e-4, 0.8)
stitch(-to_wrist, -0.028, 1.0, np.ones_like(s))
band = smooth(0.0555, 0.0545, np.abs(s - s_elbow * 0.42) * 6)
layer(band, np.array([0.50, 0.17, 0.035]) * (0.8 + 0.2 * tone[..., None]), 4e-4 + weave * 6e-5, 0.75)
dust = smooth(0.5, 0.8, fbm(P * 26 + 5, 4)) * 0.5 + folds * gathers * 0.12
color = mix(color, np.array([0.33, 0.29, 0.23]), dust * 0.35)
finish("sleeves", (color * 0.48) ** (1 / 2.2), height, rough, metal, P, mask, 1.3e-3)
