"""Bake the character materials: decayed skin, torn and blood-soaked clothes, hair/shoes/teeth atlas and survivor gear.

Everything is evaluated in object space through the UV layout, so patterns cross UV seams without breaks.
"""

import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
from texbake import *  # noqa: E402,F403

ROOT = Path(__file__).resolve().parent.parent
FABRIC = ROOT / "art" / "sources" / "polyhaven"
GAMMA = 2.2
SKIN_SIZE, OUTFIT_SIZE, DETAIL_SIZE = 2048, 2048, 2048

FLESH = np.array([0.150, 0.014, 0.010])
CLOT = np.array([0.028, 0.006, 0.005])
BLOOD = np.array([0.085, 0.006, 0.005])


def linear(x):
    return np.power(np.clip(x, 0, 1), GAMMA)


def grain(name, size=None):
    path = next(p for p in (FABRIC / name).glob("*_1k.jpg") if "diff" in p.name or "albedo" in p.name)
    g = load(path, size).mean(-1)
    g = g - blur(g, 24)
    return g / max(g.std(), 1e-4)


def bake(part, size, extra=None):
    """Position, normal (and extra per-vertex channels) for every texel of a part."""
    normals = np.zeros_like(part.points)
    corners, uv = [], []
    for face, face_uv in zip(part.faces, part.face_uv):
        p = part.points[face]
        n = np.cross(p[1] - p[0], p[-1] - p[0])
        for v in face:
            normals[v] += n
        for k in range(1, len(face) - 1):
            corners.append([face[0], face[k], face[k + 1]])
            uv.append([face_uv[0], face_uv[k], face_uv[k + 1]])
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-9)
    corners = np.array(corners)
    coords = part.uv[np.array(uv)].copy()
    coords[..., 1] = 1 - coords[..., 1]
    channels = [part.points, normals] + ([extra] if extra is not None else [])
    image, mask = rasterize(size, coords, corners, np.concatenate(channels, 1)[corners].astype(np.float32))
    n = image[..., 3:6]
    n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)
    return image[..., :3], n, image[..., 6:], mask


def save(context, key, color, normal, orm_map, mask, alpha=None):
    folder = context["folder"]
    color = np.power(np.clip(dilate(color, mask), 0, 1), 1 / GAMMA)
    if alpha is not None:
        color = np.concatenate([color, np.where(mask, alpha, 1)[..., None]], -1)
    maps = {"color": folder / f"{key}-color.png", "normal": folder / f"{key}-normal.png", "orm": folder / f"{key}-orm.png", "alpha": alpha is not None}
    to_image(color).save(maps["color"])
    normal = normal / np.maximum(np.linalg.norm(normal, axis=-1, keepdims=True), 1e-6)
    to_image(dilate(encode_normal(normal), mask)).save(maps["normal"])
    to_image(dilate(orm_map, mask)).save(maps["orm"])
    return maps


def drips(P, seed, scale=1.0):
    """Vertical runs of liquid."""
    return smooth(0.55, 0.80, noise(np.stack([P[..., 0] * 95 / scale + seed, P[..., 1] * 7 + seed * 3, P[..., 2] * 95 / scale], -1)))


class Wounds:
    """Ragged bites and gashes placed on the body surface; shared by skin and clothing."""

    def __init__(self, context):
        rng = np.random.default_rng(context["spec"]["seed"] * 7 + 1)
        joint, body = context["joint"], context["body"]
        surface = body.points[np.unique(np.concatenate([np.array(f) for f in body.faces]))]
        side = lambda: rng.choice([-1, 1])
        s1, s2, s3 = side(), side(), side()
        head, neck, mouth = joint("joint-head"), joint("joint-neck"), joint("joint-mouth")
        spots = [
            (mouth + [s1 * 0.052, 0.012, 0.0], (0.026, 0.021), 0.0065),
            (neck + [-s1 * 0.055, 0.02, 0.03], (0.026, 0.036), 0.007),
            (joint("joint-l-shoulder") * [s2, 1, 1] + [0, -0.02, 0.06], (0.040, 0.055), 0.008),
            (joint("joint-l-elbow") * [s3, 1, 1] + [0.02 * s3, -0.09, 0.05], (0.022, 0.060), 0.006),
            (joint("joint-spine-2") + [s2 * 0.07, 0.0, 0.16], (0.055, 0.040), 0.009),
            (joint("joint-l-knee") * [s1, 1, 1] + [0.0, 0.05, 0.07], (0.035, 0.050), 0.006),
            (head + [-s1 * 0.05, 0.075, 0.06], (0.030, 0.022), 0.004),
        ]
        self.spots = [(surface[np.linalg.norm(surface - c, axis=1).argmin()], radius, depth) for c, radius, depth in spots]
        self.seed = context["spec"]["seed"]

    def fields(self, P):
        """core: open flesh; rim: torn edge; depth: carved height; soak: blood spreading around and below."""
        core, rim, depth, soak = (np.zeros(P.shape[:-1], np.float32) for _ in range(4))
        jag = (fbm(P * 70 + self.seed, 4) - 0.5) * 1.5 + (fbm(P * 220, 2) - 0.5) * 0.4
        for centre, (rx, ry), deep in self.spots:
            d = P - centre
            near = (np.abs(d) < 0.35).all(-1)
            if not near.any():
                continue
            q = d[near]
            r = np.sqrt((q[:, 0] / rx) ** 2 + (q[:, 1] / ry) ** 2 + (q[:, 2] / (rx + 0.012)) ** 2) + jag[near]
            c = smooth(1.02, 0.78, r)
            core[near] = np.maximum(core[near], c)
            rim[near] = np.maximum(rim[near], np.exp(-((r - 1.03) / 0.13) ** 2))
            depth[near] = np.maximum(depth[near], smooth(1.0, 0.45, r) * deep)
            below = np.where(q[:, 1] < 0, np.exp(q[:, 1] / 0.16), np.exp(-q[:, 1] / 0.03))
            spread = np.exp(-((np.hypot(q[:, 0], q[:, 2] * 0.8) / (rx * 1.5)) ** 2)) * below
            soak[near] = np.maximum(soak[near], spread)
        return core, rim, depth, soak


def paint_skin(context, wounds):
    spec, body, joint = context["spec"], context["body"], context["joint"]
    infected = spec["kind"] == "infected"
    names = context["bones"]
    group = lambda *keys: body.weights[:, [i for i, b in enumerate(names) if b.startswith(keys)]].sum(1)
    extra = np.stack([group("hand", "index", "middle", "ring", "pinky", "thumb"), group("head", "jaw"), group("foot", "ball")], 1)
    P, N, R, mask = bake(body, SKIN_SIZE, extra)
    hands, head, feet = R[..., 0], R[..., 1], R[..., 2]
    folder = context["pack"](spec["skin"])
    base = linear(load(max(folder.glob("*.png"), key=lambda p: p.stat().st_size), SKIN_SIZE))
    luma = base @ np.array([0.3, 0.59, 0.11])
    pores = load(context["pack"]("sohh_female_zombie_skin") / "sohh_Zombie_Female_bump.png", SKIN_SIZE, gray=True)
    pores = pores - blur(pores, 10)
    fine = np.power(np.maximum(luma, 1e-4), 1 / 2.2)
    fine = fine - blur(fine, 6)
    height = fine * 0.0022 + pores * 0.0011 + (noise(P * 900) - 0.5) * 5e-5
    seed = float(spec["seed"])
    rough = np.full(mask.shape, 0.56, np.float32) + (fbm(P * 40, 3) - 0.5) * 0.16
    metal = np.zeros_like(rough)

    if not infected:
        color = base * np.array([0.74, 0.69, 0.66])
        dirt = smooth(0.5, 0.82, fbm(P * 24 + seed, 4)) * 0.35
        color = mix(color, np.array([0.16, 0.115, 0.075]), dirt * 0.55)
        # Same gloves as in first person: charcoal knit back, tan palm, orange or teal piping at the wrist.
        wrist = [joint("joint-l-hand") * [s, 1, 1] for s in (1, -1)]
        elbow = [joint("joint-l-elbow") * [s, 1, 1] for s in (1, -1)]
        s = np.where(P[..., 0] > 0, 0, 1)
        along = np.zeros(mask.shape)
        for k in (0, 1):
            axis = (wrist[k] - elbow[k]) / np.linalg.norm(wrist[k] - elbow[k])
            along = np.where(s == k, (P - wrist[k]) @ axis, along)
        near = np.minimum(*[np.linalg.norm(P - w, axis=-1) for w in wrist]) < 0.3
        glove = smooth(-0.048, -0.045, along) * near
        weave = triplanar(grain("bi_stretch"), P, N, 0.05)
        palm = smooth(0.05, 0.35, -np.sign(P[..., 0]) * N[..., 0] - N[..., 1] * 0.35) * smooth(-0.005, 0.01, along)
        cloth = mix(np.array([0.020, 0.023, 0.026]), np.array([0.044, 0.048, 0.052]), np.clip(0.5 + weave * 0.25, 0, 1))
        cloth = mix(cloth, np.array([0.075, 0.058, 0.040]), palm)
        guard = smooth(0.062, 0.070, along) * smooth(0.100, 0.092, along) * (1 - palm) * smooth(0.2, 0.5, np.sign(P[..., 0]) * N[..., 0])
        cloth = mix(cloth, np.array([0.012, 0.013, 0.014]), guard)
        cloth = mix(cloth, np.array(spec["accent"]) * 0.8, smooth(-0.040, -0.038, along) * smooth(-0.030, -0.032, along))
        color = mix(color, cloth, glove)
        height = mix(height, 0.0016 + weave * 7e-5 + guard * 0.0022, glove)
        rough = mix(rough, 0.84 - guard * 0.4, glove)
        normal = height_to_normal(height, P, mask)
        ao = np.clip(1 - np.maximum(blur(height, 6) - height, 0) / 0.0011, 0.5, 1)
        return save(context, "skin", color * (0.6 + 0.4 * ao[..., None]), normal, orm(ao, np.clip(rough, 0.3, 1), metal), mask)

    # --- decay
    pale = luma[..., None] * np.array([0.90, 0.93, 0.80])
    color = mix(base, pale, np.full(mask.shape, 0.80)) * 0.60
    mottling = fbm(P * 17 + seed, 5)
    color = mix(color, luma[..., None] * np.array([0.60, 0.68, 0.46]), smooth(0.46, 0.68, mottling) * 0.65)
    livor = smooth(0.52, 0.74, fbm(P * 9 - seed, 4))
    color = mix(color, luma[..., None] * np.array([0.62, 0.36, 0.46]), livor * 0.62)
    veins = np.maximum(ridge(P * 30 + (fbm(P * 45, 2)[..., None] - 0.5) * 1.8 + seed, 16), ridge(P * 62 + seed * 2, 20) * 0.7)
    veins *= smooth(0.36, 0.62, fbm(P * 7 + seed * 1.7, 3)) * (0.45 + 0.55 * np.maximum(head, hands))
    color = mix(color, np.array([0.030, 0.034, 0.052]), veins * 0.62)
    height = height + veins * 2.6e-4
    # Sloughing skin: shallow plates with raw, wetter tissue below.
    peel_field = fbm(P * 38 + seed * 5, 5) + (head * 0.03)
    peel = smooth(0.635, 0.655, peel_field)
    peel_rim = np.exp(-((peel_field - 0.632) / 0.012) ** 2)
    color = mix(color, np.array([0.170, 0.062, 0.045]) * (0.6 + 0.8 * noise(P * 260))[..., None], peel * 0.85)
    color = mix(color, pale * 1.05, peel_rim * 0.5)
    height = height - peel * 7e-4 + peel_rim * 3.5e-4
    rough = mix(rough, 0.42, peel)

    # --- sunken, bruised eyes and a chewed mouth
    front = smooth(-0.15, 0.25, N[..., 2]) * smooth(0.3, 0.7, head)
    for s in (-1, 1):
        d = P - joint("joint-l-eye") * [s, 1, 1]
        r = np.sqrt((d[..., 0] / 0.027) ** 2 + ((d[..., 1] + 0.003) / 0.021) ** 2)
        socket = np.exp(-r ** 2.2 * 0.62) * front
        color = mix(color, np.array([0.050, 0.021, 0.024]), socket * 0.86)
        color = mix(color, np.array([0.140, 0.018, 0.014]), smooth(0.72, 0.42, r) * front * 0.6)
        tears = np.exp(-(d[..., 0] / 0.009) ** 2) * smooth(-0.010, -0.018, d[..., 1]) * smooth(-0.085, -0.02, d[..., 1]) * front * drips(P, seed, 0.6)
        color = mix(color, CLOT * 1.6, tears * 0.7)
    q = P - joint("joint-mouth")
    lips = np.exp(-((q[..., 0] / 0.030) ** 2 + (q[..., 1] / 0.016) ** 2)) * front
    ragged = fbm(P * 85 + seed, 4)
    smear = np.exp(-((q[..., 0] / 0.050) ** 2)) * smooth(0.030, 0.0, q[..., 1]) * smooth(-0.075, -0.005, q[..., 1]) * front
    smear = np.clip(smear * smooth(0.30, 0.62, ragged) + lips * 1.1, 0, 1)
    below = np.exp(-(q[..., 0] / 0.045) ** 2) * smooth(-0.01, -0.03, q[..., 1]) * smooth(-0.24, -0.04, q[..., 1]) * smooth(-0.3, 0.2, N[..., 2])
    runs = below * drips(P, seed + 3) * (np.linalg.norm(q, axis=-1) < 0.3)

    # --- wounds and gore
    core, rim, depth, soak = wounds.fields(P)
    fibres = ridge(np.stack([P[..., 0] * 330, P[..., 1] * 90, P[..., 2] * 330], -1) + (fbm(P * 60, 2)[..., None] - 0.5) * 3, 3)
    meat = mix(CLOT, FLESH, np.clip(fibres * 0.9 + (fbm(P * 160, 2) - 0.3), 0, 1))
    meat = mix(meat, np.array([0.34, 0.24, 0.13]), smooth(0.62, 0.72, fbm(P * 120 + 9, 3)) * 0.55)  # fat
    color = mix(color, np.array([0.150, 0.040, 0.035]), np.clip(rim * 0.8 + smooth(0.0, 0.4, soak) * 0.3, 0, 1) * 0.8)
    color = mix(color, meat, core)
    height = height - depth + rim * 0.0012 + core * fibres * 0.0013
    fingertips = smooth(0.35, 0.8, hands) * smooth(0.32, 0.62, fbm(P * 30 + seed * 2, 4) + 0.10)
    blood = np.clip(smear + runs + soak * smooth(0.25, 0.6, ragged + 0.12) + soak * drips(P, seed + 7) + fingertips * 0.9, 0, 1) * (1 - core * 0.7)
    wet = smooth(0.4, 0.7, fbm(P * 28 + 4, 3))
    color = mix(color, mix(CLOT, BLOOD, wet), blood * 0.92)
    height = height + blood * 1.6e-4 * (0.4 + noise(P * 420))
    rough = mix(rough, 0.24 + 0.36 * (1 - wet), np.clip(blood + core, 0, 1))
    dirt = smooth(0.50, 0.80, fbm(P * 21 - seed, 4)) * (1 - core)
    color = mix(color, np.array([0.050, 0.038, 0.026]), dirt * 0.42)
    nails = smooth(0.985, 1.0, hands) * 0
    color = mix(color, CLOT, nails)

    normal = height_to_normal(height, P, mask)
    ao = np.clip(1 - np.maximum(blur(height, 8) - height, 0) / 0.0030, 0.35, 1)
    return save(context, "skin", color * (0.5 + 0.5 * ao[..., None]), normal, orm(ao, np.clip(rough, 0.12, 1), metal), mask)


def outfit_maps(folder):
    files = {p.name.lower(): p for p in folder.glob("*.png")}
    pick = lambda *keys: next((p for n, p in files.items() if any(k in n for k in keys)), None)
    return pick("diffuse", "diff"), pick("normal", "norm"), pick("_ao")


def paint_outfit(context, wounds):
    spec, part, joint = context["spec"], context["outfit"], context["joint"]
    infected, seed = spec["kind"] == "infected", float(spec["seed"])
    P, N, _, mask = bake(part, OUTFIT_SIZE)
    diffuse, normal_file, ao_file = outfit_maps(context["pack"](spec["outfit"]))
    base = linear(load(diffuse, OUTFIT_SIZE))
    luma = base @ np.array([0.3, 0.59, 0.11])
    if normal_file:
        sculpt = load(normal_file, OUTFIT_SIZE) * 2 - 1
    else:
        folds = np.power(np.maximum(luma, 1e-4), 1 / 2.2)
        sculpt = height_to_normal((folds - blur(folds, 14)) * 0.004 + (fbm(P * [26, 11, 26], 3) - 0.5) * 0.006, P, mask)
    ao = load(ao_file, OUTFIT_SIZE, gray=True) if ao_file else np.ones(mask.shape, np.float32)
    waist, ankle, wrist = joint("joint-pelvis")[1] + 0.03, joint("joint-l-ankle")[1], joint("joint-l-hand")
    legs = smooth(waist + 0.015, waist - 0.015, P[..., 1]) * (np.abs(P[..., 0]) < 0.32)
    weave = mix(triplanar(grain("caban"), P, N, 0.10), triplanar(grain("denim_fabric_04"), P, N, 0.10), legs)
    fine = triplanar(grain("stretch_poplin"), P, N, 0.05)
    height = weave * 5e-5 + fine * 3e-5
    alpha = None
    rough = 0.86 + weave * 0.02
    metal = np.zeros_like(rough)

    if not infected:
        # Charcoal shell jacket matching the first-person sleeves, dust-coloured trousers.
        shade = np.clip(luma / max(np.median(luma[mask]), 1e-3), 0.35, 1.9)
        jacket = np.array([0.036, 0.042, 0.047]) * shade[..., None] * (1 + weave * 0.10 + fine * 0.05)[..., None]
        trousers = np.array(spec["tint"]) * np.array([0.105, 0.092, 0.070]) * shade[..., None] * (1 + weave * 0.12)[..., None]
        color = mix(jacket, trousers, legs)
        shoulder, elbow = joint("joint-l-shoulder"), joint("joint-l-elbow")
        axis = (elbow - shoulder) / np.linalg.norm(elbow - shoulder)
        q = np.abs(P) * [1, 0, 0] + P * [0, 1, 1]
        along = (q - shoulder) @ axis / np.linalg.norm(elbow - shoulder)
        band = smooth(0.40, 0.41, along) * smooth(0.50, 0.49, along) * smooth(0.12, 0.10, np.linalg.norm(q - shoulder - axis * ((q - shoulder) @ axis)[..., None], axis=-1)) * (1 - legs)
        color = mix(color, np.array(spec["accent"]) * (0.75 + 0.25 * shade)[..., None], band)
        height = height + band * 6e-4
        knee = joint("joint-l-knee")
        pad = np.sqrt(((np.abs(P[..., 0]) - knee[0]) / 0.062) ** 4 + ((P[..., 1] - knee[1]) / 0.095) ** 4) ** 0.5
        pad = smooth(1.05, 0.96, pad) * smooth(0.0, 0.3, N[..., 2])
        color = mix(color, np.array([0.024, 0.026, 0.028]) * (1 + fine * 0.2)[..., None], pad)
        height = height + pad * 0.0028
        rough = mix(rough, 0.62, pad)
        dust = smooth(0.45, 0.78, fbm(P * 13 + seed, 4)) * 0.4 + smooth(0.55, 0.05, P[..., 1]) * 0.45 * fbm(P * 30, 3)
        color = mix(color, np.array([0.225, 0.185, 0.135]), dust * 0.42)
    else:
        color = base * np.array(spec["tint"]) * (1 + weave * 0.10 + fine * 0.05)[..., None]
        color = mix(color, (color @ np.array([0.3, 0.59, 0.11]))[..., None] * np.array([1.0, 0.95, 0.84]), np.full(mask.shape, 0.50)) * 0.62
        # Sweat, soil and old blood have dulled anything that used to be white.
        bright = smooth(0.18, 0.5, luma)
        color = mix(color, color * np.array([0.58, 0.50, 0.38]), bright)
        fade = fbm(P * 8 + seed, 4)
        color = color * (0.72 + 0.5 * fade)[..., None]
        grime = smooth(0.42, 0.74, fbm(P * 11 - seed, 5)) * 0.62 + smooth(0.65, 0.05, P[..., 1]) * 0.6 * smooth(0.25, 0.6, fbm(P * 26, 4))
        color = mix(color, np.array([0.046, 0.036, 0.025]), np.clip(grime, 0, 0.88))

        core, rim, _, soak = wounds.fields(P)
        # Cloth rips along the weave: slashes, worn knees and elbows, ragged hems and cuffs.
        slash = fbm(np.stack([P[..., 0] * 9, P[..., 1] * 13, P[..., 2] * 9], -1) + seed * 3, 5)
        frayed = fbm(np.stack([P[..., 0] * 48, P[..., 1] * 20, P[..., 2] * 48], -1) + seed, 3)
        knee = joint("joint-l-knee")
        knees = np.exp(-(((np.abs(P[..., 0]) - knee[0]) / 0.05) ** 2 + ((P[..., 1] - knee[1]) / 0.05) ** 2)) * smooth(0, 0.4, N[..., 2])
        reach_along = np.linalg.norm(np.abs(P) * [1, 0, 0] + P * [0, 1, 1] - joint("joint-l-shoulder"), axis=-1) * (np.abs(P[..., 0]) > joint("joint-l-shoulder")[0] + 0.03)
        arm = np.linalg.norm(wrist - joint("joint-l-shoulder"))
        cuff = smooth(0.72, 1.0, reach_along / arm) * (1 - legs)
        hem = smooth(ankle + 0.20, ankle - 0.02, P[..., 1])
        belly = np.exp(-((P[..., 1] - waist - 0.02) / 0.045) ** 2) * (1 - legs) * 0.10
        field = slash + knees * 0.21 + cuff * 0.20 + hem * 0.22 + belly + core * 0.6 + (frayed - 0.5) * 0.20
        tear = smooth(0.735, 0.745, field)
        edge = smooth(0.690, 0.735, field) * (1 - tear)
        alpha = 1 - tear
        color = mix(color, np.array([0.22, 0.19, 0.15]) * (0.5 + noise(P * 700))[..., None], edge * 0.42)
        height = height + edge * 9e-4

        q = P - joint("joint-mouth")
        bib = np.exp(-(q[..., 0] / 0.095) ** 2) * smooth(-0.62, -0.12, q[..., 1]) * smooth(-0.2, 0.3, N[..., 2]) * smooth(-0.05, 0.02, q[..., 2] + 0.12)
        splash = fbm(P * 19 + seed * 4, 5)
        blood = bib * smooth(0.40, 0.60, splash + bib * 0.12) + bib * drips(P, seed + 1, 1.4) * 0.9
        blood = blood + np.clip(soak * 1.7, 0, 1) * smooth(0.22, 0.5, splash) + cuff * smooth(0.45, 0.66, splash) * 0.9
        spatter = smooth(0.80, 0.86, noise(P * 62 + seed)) * smooth(0.45, 0.7, fbm(P * 6 + seed, 2))
        blood = np.clip(blood + spatter * 0.85, 0, 1)
        fresh = smooth(0.42, 0.72, fbm(P * 24 + 5, 3))
        color = mix(color, mix(np.array([0.026, 0.010, 0.007]), np.array([0.078, 0.007, 0.005]), fresh), blood * 0.9)
        rough = mix(rough, 0.42 + 0.35 * (1 - fresh), blood)

    detail = height_to_normal(height, P, mask)
    strength = np.array([0.9, 0.9, 1.0])
    return save(context, "outfit", color * (0.45 + 0.55 * ao[..., None]), blend_normals(sculpt * strength, detail), orm(ao, np.clip(rough, 0.2, 1), metal), mask, alpha)


TILES = {"shoes": (0, 0, 0.5), "hair": (0.5, 0, 0.5), "teeth": (0, 0.5, 0.5), "eyes": (0.5, 0.5, 0.25), "tongue": (0.75, 0.5, 0.25)}


def place_in_atlas(name, part):
    u, v, scale = TILES[name]
    coords = np.clip(part.uv, 0.001, 0.999)
    part.uv = np.stack([u + coords[:, 0] * scale, 1 - (v + (1 - coords[:, 1]) * scale)], 1)


def paint_details(context, wounds):
    """Shoes, hair cards, teeth, tongue and eyes share one alpha-tested atlas, i.e. one draw call."""
    spec, details = context["spec"], context["details"]
    infected, seed = spec["kind"] == "infected", float(spec["seed"])
    size = DETAIL_SIZE
    color = np.zeros((size, size, 3), np.float32) + 0.03
    alpha = np.ones((size, size), np.float32)
    normal = np.zeros((size, size, 3), np.float32) + [0, 0, 1]
    finish = np.zeros((size, size, 3), np.float32) + [1, 0.7, 0]
    system = context["system"]
    for name, part in details.items():
        u, v, scale = TILES[name]
        side = int(size * scale)
        P, N, _, inside = bake(part, side)
        window = (slice(int(v * size), int(v * size) + side), slice(int(u * size), int(u * size) + side))
        if name == "eyes":
            source = system / "eyes" / "materials" / ("grey_eye.png" if infected else "brown_eye.png")
        elif name in ("shoes", "hair"):
            source = max((p for p in context["pack"](spec[name]).glob("*.png") if "norm" not in p.name.lower() and "_ao" not in p.name), key=lambda p: p.stat().st_size)
        else:
            source = next(context["pack"]("teeth_base" if name == "teeth" else "tongue01").glob("*.png"))
        texture = load_alpha(source, side)
        rgb, a = linear(texture[..., :3]), texture[..., 3]
        value = np.power(np.maximum(rgb.mean(-1), 1e-4), 1 / 2.2)
        height = (value - blur(value, 5)) * 0.0022
        rough, cover = np.full((side, side), 0.55, np.float32), np.ones((side, side), np.float32)
        if name == "shoes":
            mud = smooth(0.35, 0.65, fbm(P * 30 + seed, 4) + smooth(0.10, 0.0, P[..., 1]) * 0.35)
            rgb = rgb * (0.45 if infected else 0.8)
            if not infected:
                rgb = mix(rgb, np.array([0.050, 0.040, 0.031]), np.full(mud.shape, 0.45))
            rgb = mix(rgb, np.array([0.085, 0.064, 0.043]), mud * (0.75 if infected else 0.45))
            if infected:
                gore = smooth(0.60, 0.72, fbm(P * 26 + seed * 2, 4))
                rgb = mix(rgb, CLOT * 1.5, gore * 0.85)
            rough = 0.62 + mud * 0.3
        elif name == "hair":
            cover = a
            if infected:
                grey = rgb.mean(-1, keepdims=True)
                rgb = mix(rgb, grey * np.array([1.05, 0.95, 0.82]), np.full(cover.shape, 0.55)) * 0.42
                rgb = mix(rgb, CLOT * 1.3, smooth(0.58, 0.70, fbm(P * 24 + seed, 4)) * 0.8)
            rough = np.full(cover.shape, 0.62 if infected else 0.5, np.float32)
        elif name == "teeth":
            if infected:
                gums = smooth(1.25, 1.7, rgb[..., 0] / np.maximum(rgb[..., 1], 1e-3))
                rot = fbm(P * 260 + seed, 4)
                rgb = mix(rgb * np.array([0.62, 0.50, 0.28]), CLOT * 2.5, np.clip(gums * 0.75 + smooth(0.52, 0.7, rot) * 0.8, 0, 1))
            rough = np.full(cover.shape, 0.28, np.float32)
        elif name == "tongue":
            rgb = rgb * (np.array([0.30, 0.16, 0.18]) if infected else 1)
            rough = np.full(cover.shape, 0.35, np.float32)
        elif name == "eyes":
            if infected:
                grey = rgb.mean(-1, keepdims=True)
                rgb = mix(rgb, np.array([0.60, 0.56, 0.42]) * (0.35 + grey), np.full(cover.shape, 0.80))
                yy, xx = np.mgrid[0:side, 0:side] / side
                shot = ridge(np.stack([xx * 26, yy * 26, xx * 0 + seed], -1), 7)
                rgb = mix(rgb, np.array([0.22, 0.012, 0.010]), shot * 0.55)
            rough = np.full(cover.shape, 0.12 if not infected else 0.2, np.float32)
        bump = height_to_normal(height, P, inside) if name == "shoes" else np.zeros((side, side, 3)) + [0, 0, 1]
        color[window], alpha[window], normal[window] = dilate(rgb, inside if name != "hair" else inside & (a > 0.3), 16), np.where(inside, cover, 0), dilate(bump, inside)
        finish[window] = dilate(orm(np.ones_like(rough), rough, 0.0), inside)
        # Move the part's UVs (V up) into its tile, half a texel inside the border.
        place_in_atlas(name, part)
    full = np.ones((size, size), bool)
    return save(context, "details", color, normal, finish, full, alpha)


def paint_gear(context):
    """Tileable laser-cut nylon with webbing rows; box-mapped onto vest, pouches and pack (0.5 m per tile)."""
    spec, size = context["spec"], 1024
    v, u = np.mgrid[0:size, 0:size] / size
    weave = grain("fabric_leather_02", size) * 0.4 + grain("bi_stretch", size) * 0.6
    row = (v * 10) % 1
    strap = smooth(0.22, 0.25, row) * smooth(0.78, 0.75, row)
    rib = 0.5 + 0.5 * np.cos(v * 2 * np.pi * 120)
    column = np.abs(((u * 13) % 1) - 0.5) * 2
    tack = smooth(0.90, 0.94, column) * strap
    cloud = fbm(np.stack([u * 8, v * 8, u * 0], -1), 4)
    color = mix(np.array([0.040, 0.041, 0.034]), np.array([0.075, 0.074, 0.060]), np.clip(0.5 + weave * 0.2 + (cloud - 0.5), 0, 1))
    color = mix(color, np.array([0.058, 0.058, 0.048]) * (0.75 + 0.4 * rib)[..., None], strap)
    color = mix(color, np.array([0.024, 0.024, 0.020]), tack * 0.8)
    color = mix(color, np.array([0.20, 0.165, 0.12]), smooth(0.5, 0.75, fbm(np.stack([u * 16, v * 16, u * 0 + 3], -1), 4)) * 0.28)
    height = weave * 7e-5 + strap * 0.0014 + strap * rib * 1.5e-4 - tack * 7e-4
    P = np.stack([u * 0.5, -v * 0.5, u * 0], -1)
    mask = np.ones((size, size), bool)
    normal = height_to_normal(height, P, mask)
    ao = np.clip(1 - np.maximum(blur(height, 6) - height, 0) / 0.0012, 0.45, 1)
    return save(context, "gear", color * (0.5 + 0.5 * ao[..., None]), normal, orm(ao, 0.82 + weave * 0.02, 0.0), mask)


def reuse_paint(context):
    """Maps of an earlier build, for quick rebuilds after changing only the animation."""
    folder, infected = context["folder"], context["spec"]["kind"] == "infected"
    for name, part in context["details"].items():
        place_in_atlas(name, part)
    keys = {"Skin": False, "Outfit": infected, "Details": True, **({"Gear": False} if context["gear"] else {})}
    return {key: {**{kind: folder / f"{key.lower()}-{kind}.png" for kind in ("color", "normal", "orm")}, "alpha": alpha} for key, alpha in keys.items()}


def paint_character(context):
    wounds = Wounds(context) if context["spec"]["kind"] == "infected" else None
    maps = {"Skin": paint_skin(context, wounds), "Outfit": paint_outfit(context, wounds), "Details": paint_details(context, wounds)}
    if context["gear"]:
        maps["Gear"] = paint_gear(context)
    return maps
