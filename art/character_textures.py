"""Texture authoring for the character models (numpy + PIL, runs inside Blender's Python).

Every texture is painted in its final UV space: the triangles are rasterised with their rest
pose positions/normals as attributes, so wear, blood, dirt and hair can be placed in 3D model
space (Z up, front facing -Y, metres) while the result lands in the exported UV layout.
"""

import numpy as np
from PIL import Image

LUMA = np.array([.2126, .7152, .0722], np.float32)


def load(path, size=None, mode="RGB"):
    image = Image.open(path).convert(mode)
    if size and image.size != (size, size):
        image = image.resize((size, size), Image.LANCZOS)
    return np.asarray(image, np.float32) / 255


def save(array, path, quality=92):
    array = np.clip(array, 0, 1)
    if array.ndim == 2:
        array = np.repeat(array[..., None], 3, 2)
    Image.fromarray((array * 255 + .5).astype(np.uint8)).save(path, quality=quality, subsampling=0)


def rasterize(size, uv, attrs):
    """uv: (T, 3, 2) in 0..1, attrs: (T, 3, C). Returns (size, size, C) attributes and a coverage mask."""
    out = np.zeros((size, size, attrs.shape[2]), np.float32)
    mask = np.zeros((size, size), bool)
    px = uv[..., 0] * size - .5
    py = (1 - uv[..., 1]) * size - .5
    eps = 1e-3
    for t in range(len(uv)):
        (x0, x1, x2), (y0, y1, y2) = px[t], py[t]
        d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(d) < 1e-10:
            continue
        xa, xb = max(int(np.floor(min(x0, x1, x2))), 0), min(int(np.ceil(max(x0, x1, x2))), size - 1)
        ya, yb = max(int(np.floor(min(y0, y1, y2))), 0), min(int(np.ceil(max(y0, y1, y2))), size - 1)
        if xa > xb or ya > yb:
            continue
        xs, ys = np.meshgrid(np.arange(xa, xb + 1), np.arange(ya, yb + 1))
        l0 = ((y1 - y2) * (xs - x2) + (x2 - x1) * (ys - y2)) / d
        l1 = ((y2 - y0) * (xs - x2) + (x0 - x2) * (ys - y2)) / d
        l2 = 1 - l0 - l1
        inside = (l0 >= -eps) & (l1 >= -eps) & (l2 >= -eps)
        if not inside.any():
            continue
        values = l0[..., None] * attrs[t, 0] + l1[..., None] * attrs[t, 1] + l2[..., None] * attrs[t, 2]
        out[ys[inside], xs[inside]] = values[inside]
        mask[ys[inside], xs[inside]] = True
    return out, mask


def dilate(image, mask, steps=24):
    """Extrapolate attributes into the UV gutters so mip-mapping never bleeds background."""
    image, mask = image.copy(), mask.copy()
    for _ in range(steps):
        acc = np.zeros_like(image)
        count = np.zeros(mask.shape, np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)):
            m = np.roll(mask, (dy, dx), (0, 1))
            acc += np.roll(image, (dy, dx), (0, 1)) * m[..., None]
            count += m
        grow = (count > 0) & ~mask
        if not grow.any():
            break
        image[grow] = acc[grow] / count[grow][:, None]
        mask |= grow
    if (~mask).any():
        image[~mask] = image[mask].mean(0)
    return image


def _hash(ix, iy, iz, seed):
    h = (ix * 1619 + iy * 31337 + iz * 6971 + seed * 1013 + 7) & 0x7fffffff
    h = ((h ^ (h >> 13)) * 1274126177) & 0x7fffffff
    h = h ^ (h >> 16)
    return (h & 0xffff).astype(np.float32) / 32767.5 - 1


def vnoise(p, seed=0):
    f = np.floor(p)
    i = f.astype(np.int64)
    t = (p - f).astype(np.float32)
    t = t * t * (3 - 2 * t)
    x, y, z = i[..., 0], i[..., 1], i[..., 2]
    tx, ty, tz = t[..., 0], t[..., 1], t[..., 2]

    def lerp(a, b, s):
        return a + (b - a) * s
    c00 = lerp(_hash(x, y, z, seed), _hash(x + 1, y, z, seed), tx)
    c10 = lerp(_hash(x, y + 1, z, seed), _hash(x + 1, y + 1, z, seed), tx)
    c01 = lerp(_hash(x, y, z + 1, seed), _hash(x + 1, y, z + 1, seed), tx)
    c11 = lerp(_hash(x, y + 1, z + 1, seed), _hash(x + 1, y + 1, z + 1, seed), tx)
    return lerp(lerp(c00, c10, ty), lerp(c01, c11, ty), tz)


def fbm(p, freq, octaves=4, seed=0, stretch=(1, 1, 1)):
    p = p * np.asarray(stretch, np.float32) * freq
    total, amp, norm = 0, 1, 0
    for octave in range(octaves):
        total = total + amp * vnoise(p + octave * 17.31, seed + octave * 101)
        norm += amp
        amp *= .5
        p = p * 2.03
    return total / norm


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def gauss(pos, center, radius):
    d = (pos - np.asarray(center, np.float32)) / np.asarray(radius, np.float32)
    return np.exp(-(d * d).sum(-1))


def mix(a, b, t):
    t = np.asarray(t, np.float32)
    if t.ndim == 2:
        t = t[..., None]
    return a + (np.asarray(b, np.float32) - a) * t


def sample(image, u, v, wrap=False):
    h, w = image.shape[:2]
    x = u * w - .5
    y = (1 - v) * h - .5
    x0, y0 = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    fx, fy = (x - x0)[..., None], (y - y0)[..., None]

    def at(xx, yy):
        if wrap:
            return image[yy % h, xx % w]
        return image[np.clip(yy, 0, h - 1), np.clip(xx, 0, w - 1)]
    top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx
    bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx
    return top * (1 - fy) + bottom * fy


def blur(image, radius):
    """Separable gaussian blur (wrap-around edges; the inputs are dilated UV atlases)."""
    if radius <= 0:
        return image
    r = max(1, int(radius * 3))
    k = np.exp(-.5 * (np.arange(-r, r + 1) / radius) ** 2).astype(np.float32)
    k /= k.sum()
    result = image.astype(np.float32)
    for axis in (0, 1):
        result = sum(w * np.roll(result, o, axis) for o, w in zip(range(-r, r + 1), k))
    return result


def height_normals(height, strength, base=None, base_strength=1.0):
    """Tangent-space (OpenGL, +Y up) normal map from a UV-space height field, optionally detailing a base normal map."""
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * .5 * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * .5 * strength
    n = np.stack([-dx, dy, np.ones_like(height)], -1)
    if base is not None:
        b = base * 2 - 1
        b[..., 2] = np.maximum(b[..., 2], .05)
        n = np.stack([n[..., 0] + b[..., 0] / b[..., 2] * base_strength, n[..., 1] + b[..., 1] / b[..., 2] * base_strength, n[..., 2]], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * .5 + .5


def orm(roughness, metallic=0):
    rough = np.clip(roughness, 0, 1)
    return np.stack([np.ones_like(rough), rough, np.full_like(rough, metallic)], -1)


def hair_mask(pos, s, survivor):
    """Soft scalp-hair coverage for rest pose positions (also used for the geometric hair cap)."""
    x, y, z = pos[..., 0] / s, pos[..., 1] / s, pos[..., 2] / s
    front = np.maximum(0, -y - .03) / .12
    hairline = (.012 if survivor else 0) + 1.655 + .11 * front + .006 * fbm(pos, 70, 2, 11)
    sides = 1 - smooth(.095, .118, np.abs(x) + .02 * np.maximum(0, -y))
    ears = 1 - gauss(np.stack([np.abs(x), y, z], -1), (.083, .0, 1.615), (.03, .035, .045))
    return smooth(0, .012, z - hairline) * sides * ears


# --------------------------------------------------------------------------------------------- skin

def skin_textures(attrs, mh_diffuse, landmarks, survivor):
    pos, nrm, old = attrs["pos"], attrs["nrm"], attrs["olduv"]
    s = landmarks["scale"]
    size = pos.shape[0]
    base = sample(mh_diffuse, old[..., 0], old[..., 1])
    # Flatten the source's baked lighting and the tone jumps between its head and body islands.
    low_lum = blur(base @ LUMA, 14)
    base = np.clip(base * (.56 / np.maximum(low_lum, .05))[..., None], 0, 1)
    lum = base @ LUMA
    x, y, z = pos[..., 0], pos[..., 1], pos[..., 2]
    eyes = landmarks["eyes"]
    mouth = landmarks["mouth"]
    face = gauss(pos, (0, -.11 * s, 1.60 * s), (.08 * s, .07 * s, .09 * s))
    low_noise = fbm(pos, 7, 4, 1)
    mid_noise = fbm(pos, 26, 4, 2)
    fine = fbm(pos, 160, 3, 3)
    pore = (np.random.default_rng(4).random((size, size), np.float32) - .5)
    pore = blur(pore, .6)
    hands = np.maximum(*(gauss(pos, h, (.11, .11, .11)) for h in landmarks["hands"]))
    sockets = sum(gauss(pos, e + np.array((0, -.004, -.004)) * s, (.024 * s, .03 * s, .016 * s)) for e in eyes)
    brows = sum(gauss(pos, e + np.array((0, -.012, .021)) * s, (.024 * s, .02 * s, .0055 * s)) for e in eyes)
    brows *= smooth(-.2, .3, fbm(pos, 300, 2, 9, (1, 1, .4)))
    lips = gauss(pos, mouth, (.024 * s, .04 * s, .0075 * s))
    stubble_zone = smooth(1.555 * s, 1.535 * s, z) * (y < -.0 * s) * gauss(pos, (0, -.07 * s, 1.55 * s), (.075 * s, .09 * s, .06 * s))
    stubble_zone = np.maximum(stubble_zone, gauss(pos, mouth + np.array((0, 0, .013)) * s, (.02 * s, .04 * s, .006 * s)) * .8)
    stubble = stubble_zone * (.55 + .45 * smooth(-.3, .5, fine))
    rough = (.56 if survivor else .68) + .06 * mid_noise - .08 * face * smooth(0, .4, gauss(pos, (0, -.13 * s, 1.61 * s), (.03 * s, .04 * s, .05 * s)))
    height = pore * .22 + fine * .2

    if survivor:
        tan = base * np.array((.93, .78, .64), np.float32)
        albedo = mix(tan, tan * np.array((.92, .82, .74), np.float32), smooth(1.6 * s, 1.72 * s, z) * .4)
        albedo = albedo * (1 + .07 * low_noise + .03 * mid_noise)[..., None]
        sun = gauss(pos, (0, -.15 * s, 1.61 * s), (.03 * s, .04 * s, .05 * s)) + .6 * sum(gauss(pos, e + np.array((.02 * np.sign(e[0]), -.01, -.03)) * s, (.025 * s, .03 * s, .02 * s)) for e in eyes)
        albedo = mix(albedo, albedo * np.array((1.04, .84, .78), np.float32), np.clip(sun, 0, 1) * .45)
        albedo = mix(albedo, albedo * .62, np.clip(sockets, 0, 1) * .35)
        albedo = mix(albedo, np.array((.12, .09, .075), np.float32), np.clip(stubble, 0, 1) * .38)
        albedo = mix(albedo, np.array((.09, .07, .055), np.float32), np.clip(brows, 0, 1) * .82)
        albedo = mix(albedo, albedo * np.array((.86, .66, .62), np.float32), lips * .5)
        dirt = smooth(.05, .55, fbm(pos, 9, 4, 21)) * (.25 + .6 * hands) + .25 * smooth(.2, .7, fbm(pos, 30, 3, 22)) * face
        albedo = mix(albedo, np.array((.33, .27, .2), np.float32), np.clip(dirt, 0, 1) * .32)
        rough = rough + .12 * dirt
        height += stubble * .4 * fine
    else:
        pale = lum[..., None] * np.array((.92, 1.0, .86), np.float32) * 1.0
        albedo = mix(base, pale, .82) * np.array((.9, .92, .86), np.float32)
        albedo *= (1 + .16 * low_noise + .07 * mid_noise)[..., None]
        livor = smooth(.12, .55, fbm(pos, 5, 4, 31))
        albedo = mix(albedo, albedo * np.array((.86, .66, .74), np.float32), livor * .55)
        bruise = smooth(.3, .62, fbm(pos, 11, 4, 32)) * (.4 + .6 * smooth(-.2, .3, low_noise))
        albedo = mix(albedo, np.array((.3, .22, .27), np.float32), bruise * .42)
        vein_line = np.clip(1 - np.abs(fbm(pos, 20, 3, 33)) / .05, 0, 1) ** 2
        vein_line = np.maximum(vein_line, np.clip(1 - np.abs(fbm(pos, 43, 2, 34)) / .045, 0, 1) ** 2 * .7)
        vein_zone = smooth(-.15, .35, fbm(pos, 4, 3, 35)) * (1 - .9 * np.clip(face * 1.5, 0, 1)) + .5 * hands
        veins = np.clip(vein_line * vein_zone, 0, 1)
        albedo = mix(albedo, np.array((.21, .25, .28), np.float32), veins * .5)
        albedo = mix(albedo, np.array((.2, .1, .12), np.float32), np.clip(sockets, 0, 1) * .62)
        albedo = mix(albedo, np.array((.13, .1, .09), np.float32), np.clip(stubble, 0, 1) * .33)
        albedo = mix(albedo, np.array((.11, .1, .09), np.float32), np.clip(brows, 0, 1) * .6)
        albedo = mix(albedo, np.array((.2, .14, .14), np.float32), lips * .5)
        dirt = smooth(-.05, .5, fbm(pos, 8, 4, 36)) * (.35 + .5 * hands) + .3 * smooth(.1, .6, fbm(pos, 40, 3, 37))
        albedo = mix(albedo, np.array((.21, .18, .13), np.float32), np.clip(dirt, 0, 1) * .5)

        # Dried blood: mouth, chin drips, hands and two wounds.
        drip_noise = fbm(pos, 30, 3, 38, (1.0, 1.0, .07))
        drips = smooth(.12, .3, drip_noise) * (z < mouth[2]) * np.exp(-np.maximum(0, mouth[2] - z) / (.13 * s)) * gauss(pos, (mouth[0], mouth[1], mouth[2]), (.055 * s, .2 * s, 9))
        around_mouth = gauss(pos, mouth + np.array((.006, 0, -.01)) * s, (.03 * s, .06 * s, .022 * s)) * smooth(-.25, .25, fbm(pos, 45, 3, 39))
        hand_blood = hands * smooth(.0, .35, fbm(pos, 22, 4, 40) + .35 * hands)
        bite_center = landmarks["neck_wound"]
        bite = gauss(pos, bite_center, (.026 * s, .03 * s, .02 * s))
        gash_a, gash_b = landmarks["forearm_wound"]
        t = np.clip(((pos - gash_a) @ (gash_b - gash_a)) / np.dot(gash_b - gash_a, gash_b - gash_a), 0, 1)
        gash_d = np.linalg.norm(pos - (gash_a + t[..., None] * (gash_b - gash_a)), axis=-1)
        gash_core = np.exp(-(gash_d / (.0045 * s)) ** 2) * smooth(-.4, .2, fbm(pos, 50, 2, 41))
        gash = np.exp(-(gash_d / (.016 * s)) ** 2)
        wound_ring = np.clip(bite * 1.4, 0, 1) + gash
        albedo = mix(albedo, np.array((.33, .19, .22), np.float32), np.clip(wound_ring * 1.2, 0, 1) * .55)
        old_blood = np.clip(around_mouth * 1.3 + drips * .9 + hand_blood * .8 + wound_ring * .7, 0, 1)
        speckle = smooth(.15, .4, fbm(pos, 90, 2, 42))
        albedo = mix(albedo, np.array((.15, .055, .035), np.float32), old_blood * (.6 + .3 * speckle))
        core = np.clip(smooth(.5, .9, bite * (1.1 + .5 * fbm(pos, 70, 2, 43))) + gash_core, 0, 1)
        albedo = mix(albedo, np.array((.1, .015, .015), np.float32), core)
        rough = rough + .1 * dirt - .18 * core - .05 * old_blood + .08 * veins
        height += veins * .5 - core * 2.0 + old_blood * .25 * speckle - bruise * .15

    # Scalp hair with strand direction from a head-centred spherical frame.
    hair = hair_mask(pos, s, survivor)
    rel = pos - landmarks["head_center"]
    theta = np.arctan2(rel[..., 0], -rel[..., 1])
    phi = np.arctan2(rel[..., 2], np.hypot(rel[..., 0], rel[..., 1]))
    strand_coord = np.stack([theta * 160, phi * 9, np.zeros_like(theta)], -1)
    strands = .55 * vnoise(strand_coord, 51) + .3 * vnoise(strand_coord * np.array((2.3, 2.1, 1)), 52) + .15 * vnoise(strand_coord * 4.1, 53)
    clumps = fbm(pos, 25, 3, 54)
    if survivor:
        hair_rgb = np.array((.075, .057, .045), np.float32)
    else:
        hair_rgb = np.array((.09, .082, .07), np.float32)
        thinning = smooth(.15, .45, fbm(pos, 9, 3, 55))
        hair = hair * (1 - .75 * thinning)
    hair_col = hair_rgb * (1 + .45 * strands + .35 * clumps)[..., None]
    albedo = mix(albedo, hair_col, np.clip(hair, 0, 1))
    rough = mix(rough[..., None], (.48 + .12 * strands)[..., None], hair)[..., 0]
    height = height * (1 - hair) + hair * (strands * .7 + clumps * .6)

    normal = height_normals(blur(height, .5), 1.6)
    return np.clip(albedo, 0, 1), normal, orm(rough)


# ------------------------------------------------------------------------------------------ cloth

def cloth_textures(attrs, fabric, spec, landmarks, survivor):
    """fabric: dict with diff/nor/arm arrays; spec: per garment settings."""
    pos, nrm, tile, edge = attrs["pos"], attrs["nrm"], attrs["tile"], attrs["edge"][..., 0]
    s = landmarks["scale"]
    x, y, z = pos[..., 0], pos[..., 1], pos[..., 2]
    diff = sample(fabric["diff"], tile[..., 0], tile[..., 1], wrap=True)
    nor = sample(fabric["nor"], tile[..., 0], tile[..., 1], wrap=True)
    arm = sample(fabric["arm"], tile[..., 0], tile[..., 1], wrap=True)
    kind = spec["kind"]
    if spec.get("recolor") is not None:
        lum = diff @ LUMA
        detail = (lum / max(lum.mean(), 1e-3)) ** spec.get("contrast", 1.0)
        albedo = np.asarray(spec["recolor"], np.float32) * detail[..., None]
    else:
        albedo = diff * spec.get("gain", 1.0)
    if spec.get("desaturate"):
        albedo = mix(albedo, np.repeat((albedo @ LUMA)[..., None], 3, 2), spec["desaturate"])
    rough = arm[..., 1] * spec.get("rough_scale", 1.0) + spec.get("rough_bias", 0)
    low = fbm(pos, 6, 4, 61)
    mid = fbm(pos, 22, 4, 62)
    albedo = albedo * (1 + .1 * low + .05 * mid)[..., None]
    height = np.zeros_like(z)
    front = smooth(.02, -.06, y)

    # Folds where the fabric bunches: elbows, back of knees, waist, ankles.
    folds = np.sin(z / s * 95 + fbm(pos, 9, 3, 63) * 5) * .5 + np.sin(np.abs(x) / s * 70 + fbm(pos, 7, 3, 64) * 4) * .3
    joints = sum(gauss(pos, j, (.07 * s, .09 * s, .09 * s)) for j in landmarks["fold_points"])
    height += folds * (.25 + 1.2 * np.clip(joints, 0, 1)) * spec.get("folds", 1.0)
    hem = np.exp(-np.maximum(edge, 0) / .03)

    # Grime: worn hems, knees, cuffs; low frequency staining.
    dirt_col = np.array((.25, .21, .16), np.float32) if not survivor else np.array((.42, .36, .27), np.float32)
    grime = smooth(.05, .6, low) * .35 + hem * .45 * (.6 + .4 * smooth(-.2, .3, mid))
    if kind == "trousers":
        grime += smooth(.48 * s, .08 * s, z) * .8
        grime += sum(gauss(pos, k + np.array((0, -.05, 0)) * s, (.07 * s, .06 * s, .07 * s)) for k in landmarks["knees"]) * .7
    if kind == "jacket":
        grime += sum(gauss(pos, h, (.1, .1, .1)) for h in landmarks["hands"]) * .7
    if kind == "boot":
        grime += smooth(.09 * s, .0, z) * .9
    grime = np.clip(grime * spec.get("dirt", 1.0), 0, 1)
    albedo = mix(albedo, dirt_col, grime * (.55 if not survivor else .35))
    albedo *= (1 - .18 * hem * smooth(-.3, .3, mid))[..., None]
    rough = rough + .1 * grime

    if kind == "boot":
        sole = smooth(.034 * s, .028 * s, z)
        welt = np.exp(-((z - .036 * s) / (.003 * s)) ** 2)
        albedo = mix(albedo, np.array((.055, .052, .048), np.float32), sole)
        albedo = mix(albedo, albedo * 1.4, welt * .5)
        rough = mix(rough[..., None], .88, sole)[..., 0]
        scuff = smooth(.35, .55, fbm(pos, 60, 3, 65, (1, 1, 3))) * (1 - sole)
        albedo = mix(albedo, albedo * 1.6 + .03, scuff * .5)
        rough = rough + .15 * scuff
        height += sole * .8 - welt * .6 + scuff * .3
        creases = np.clip(1 - np.abs(fbm(pos, 35, 2, 66, (1, 1, .3))) / .07, 0, 1) * gauss(pos, (0, -.08 * s, .09 * s), (9, .06 * s, .04 * s))
        height -= creases * 1.2

    if not survivor:
        mouth = landmarks["mouth"]
        sweat = sum(gauss(pos, a, (.07 * s, .08 * s, .08 * s)) for a in landmarks["armpits"])
        sweat += gauss(pos, (0, .06 * s, 1.47 * s), (.08 * s, .05 * s, .1 * s))
        if kind == "jacket":
            albedo *= (1 - .3 * np.clip(sweat, 0, 1) * smooth(-.4, .3, mid))[..., None]
        # Blood soaked into the fabric: chest run-off from the mouth plus splatter.
        chest = gauss(pos, (mouth[0] + .03 * s, -.12 * s, 1.4 * s), (.06 * s, .14 * s, .09 * s)) * front
        runs = smooth(.15, .35, fbm(pos, 26, 3, 67, (1, 1, .12))) * gauss(pos, (mouth[0] + .03 * s, -.12 * s, 1.25 * s), (.07 * s, .14 * s, .3 * s)) * front
        splatter = smooth(.42, .58, fbm(pos, 38, 3, 68)) * (.3 + .7 * smooth(-.1, .4, low))
        sleeve_blood = sum(gauss(pos, h, (.16, .16, .16)) for h in landmarks["hands"]) * smooth(.0, .4, mid + .2)
        if kind == "jacket":
            blood = smooth(.4, .75, chest * .9 + .9 * fbm(pos, 16, 5, 69)) * .85 + runs * .9 + splatter * .3 + sleeve_blood * .8
        elif kind == "trousers":
            blood = splatter * .45 * smooth(.4 * s, .85 * s, z) + smooth(.3, .6, fbm(pos, 10, 4, 70)) * gauss(pos, (.1 * s, -.1 * s, .7 * s), (.12 * s, .1 * s, .2 * s)) * .8
        else:
            blood = splatter * .5
        blood = np.clip(blood, 0, 1)
        stain = albedo * np.array((.3, .12, .08), np.float32) + np.array((.025, .006, .004), np.float32)
        tide = np.clip(smooth(.05, .25, blood) - smooth(.35, .7, blood), 0, 1)
        albedo = mix(albedo, stain, blood * .95)
        albedo = mix(albedo, albedo * .7, tide * .4)
        rough = rough - .12 * blood
        height += blood * .3 * mid

        # Tears: a few ragged holes showing dark lining, with lighter frayed threads around them.
        tears = sum(gauss(pos, c, (r * s, r * s, r * 1.5 * s)) for c, r in spec.get("tears", ()))
        tear_noise = fbm(pos, 55, 3, 71, (1, 1, 1.8))
        hole = smooth(.55, .75, tears + .45 * tear_noise)
        fray = smooth(.3, .55, tears + .45 * tear_noise) - hole
        thread = smooth(.0, .5, fbm(pos, 400, 2, 72, (1, 1, .2)))
        hem_tear = hem * smooth(.35, .6, fbm(pos, 30, 3, 73)) * spec.get("hem_fray", 0)
        fray = np.clip(fray + hem_tear * .8, 0, 1)
        albedo = mix(albedo, albedo * 1.35 + .02, fray * thread * .7)
        albedo = mix(albedo, np.array((.045, .035, .03), np.float32), hole)
        rough = rough + .1 * fray
        height += fray * thread * .6 - hole * 2.2
    else:
        sweat = sum(gauss(pos, a, (.06 * s, .07 * s, .07 * s)) for a in landmarks["armpits"])
        if kind == "jacket":
            albedo *= (1 - .12 * np.clip(sweat, 0, 1))[..., None]

    for band in spec.get("bands", ()):
        mask = band(pos)
        stripes = .85 + .15 * smooth(-.2, .2, fbm(pos, 200, 2, 74))
        albedo = mix(albedo, np.array((.7, .7, .64), np.float32) * stripes[..., None], mask * .9)
        rough = mix(rough[..., None], .42, mask)[..., 0]
        height += mask * .5

    normal = height_normals(blur(height, .7), spec.get("height_strength", 2.0), nor, spec.get("normal_strength", 1.0))
    return np.clip(albedo, 0, 1), normal, orm(np.clip(rough, .2, 1))


def tiled_fabric(fabric, rgb, contrast=1.0):
    lum = fabric["diff"] @ LUMA
    detail = (lum / max(lum.mean(), 1e-3)) ** contrast
    return np.clip(np.asarray(rgb, np.float32) * detail[..., None], 0, 1)


def eye_texture(path, size, milky):
    rgba = load(path, size, "RGBA")
    rgb = rgba[..., :3] * rgba[..., 3:] + np.array((.85, .84, .82), np.float32) * (1 - rgba[..., 3:])
    if milky:
        lum = rgb @ LUMA
        cloud = blur(lum, size / 120)
        rgb = mix(rgb, (np.array((.74, .76, .7), np.float32) * (.75 + .3 * cloud[..., None])), .78)
        rgb = rgb * np.array((.9, .88, .78), np.float32)
    else:
        rgb = rgb * .82
    return np.clip(rgb, 0, 1)
