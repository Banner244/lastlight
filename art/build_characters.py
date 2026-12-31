"""Build the infected and survivor characters: public/assets/models/<name>.glb

Anatomy, clothes, hair, teeth and skins: MakeHuman / MPFB (CC0). Fabric scans: Poly Haven (CC0).
Motion: 100STYLE (CC BY 4.0) and the CMU Graphics Lab Motion Capture Database (free for all uses).
Sources are fetched by art/fetch_character_sources.py; see public/assets/LICENSE.txt.

Usage: python art/build_characters.py [--keep-paint] [name ...]      needs bpy 4.5, NumPy and Pillow
"""

import gzip
import json
import math
import re
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix

sys.path.insert(0, str(Path(__file__).parent))
from character_paint import paint_character, reuse_paint  # noqa: E402
from mocap import bake_clips  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SOURCES = ROOT / "art" / "sources" / "x"
DATA = next((SOURCES / "mpfb").iterdir()) / "src" / "mpfb" / "data"
SYSTEM = SOURCES / "makehuman_system_assets"
OUT = ROOT / "public" / "assets" / "models"
TEXTURES = ROOT / "art" / "character-textures"
REUSE = "--keep-paint" in sys.argv  # skip the slow texture bake when only motion or meshes changed


def pack(name):
    hits = [p for p in SOURCES.glob(f"*/*/{name}") if p.is_dir()]
    if not hits:
        raise FileNotFoundError(name)
    return hits[0]


# ------------------------------------------------------------------ base human
def read_obj(path):
    points, uvs, faces, face_uvs, groups, group = [], [], [], [], [], ""
    for line in open(path, encoding="utf8", errors="ignore"):
        part = line.split()
        if not part:
            continue
        if part[0] == "v":
            points.append([float(x) for x in part[1:4]])
        elif part[0] == "vt":
            uvs.append([float(x) for x in part[1:3]])
        elif part[0] == "g":
            group = part[1] if len(part) > 1 else ""
        elif part[0] == "f":
            corner = [c.split("/") for c in part[1:]]
            faces.append([int(c[0]) - 1 for c in corner])
            face_uvs.append([int(c[1]) - 1 if len(c) > 1 and c[1] else 0 for c in corner])
            groups.append(group)
    return np.array(points), np.array(uvs or [[0, 0]]), faces, face_uvs, groups


BASE_POINTS, BASE_UV, BASE_FACES, BASE_FACE_UV, BASE_GROUPS = read_obj(DATA / "3dobjs" / "base.obj")
JOINTS = {}
for face, group in zip(BASE_FACES, BASE_GROUPS):
    if group.startswith("joint-"):
        JOINTS.setdefault(group, set()).update(face)


def target(name):
    path = DATA / "targets" / f"{name}.target.gz"
    delta = np.zeros_like(BASE_POINTS)
    for line in gzip.open(path, "rt"):
        part = line.split()
        if len(part) == 4 and part[0].isdigit():
            delta[int(part[0])] = [float(x) for x in part[1:]]
    return delta


def human(shape):
    """MakeHuman macro blend: gender, age (0 young .. 1 old), muscle and weight in -1 .. 1."""
    sex, age, muscle, weight = shape["sex"], shape["age"], shape["muscle"], shape["weight"]
    points = BASE_POINTS.copy()
    mus = {"averagemuscle": 1 - abs(muscle), "maxmuscle": max(muscle, 0), "minmuscle": max(-muscle, 0)}
    wei = {"averageweight": 1 - abs(weight), "maxweight": max(weight, 0), "minweight": max(-weight, 0)}
    for years, share in (("young", 1 - age), ("old", age)):
        if share <= 0:
            continue
        points += target(f"macrodetails/caucasian-{sex}-{years}") * share
        for m, mw in mus.items():
            for w, ww in wei.items():
                if mw * ww > 0:
                    points += target(f"macrodetails/universal-{sex}-{years}-{m}-{w}") * share * mw * ww
                    for extra, value in (("proportions", shape.get("proportions", 0.5)), ("height", shape.get("height", 0))):
                        kind = ("idealproportions" if value > 0 else "uncommonproportions") if extra == "proportions" else ("maxheight" if value > 0 else "minheight")
                        path = f"macrodetails/{extra}/{sex}-{years}-{m}-{w}-{kind}"
                        if value and (DATA / "targets" / f"{path}.target.gz").exists():
                            points += target(path) * share * mw * ww * abs(value)
    for name, value in shape.get("targets", {}).items():
        sides = [name] if "*" not in name else [name.replace("*", "l"), name.replace("*", "r")]
        if name.startswith("expression/") and "*" in name:
            sides = [name.replace("*", "left"), name.replace("*", "right")]
        for side in sides:
            points += target(side) * value
    return points


# ------------------------------------------------------------------ skeleton
RIG = json.load(open(DATA / "rigs" / "standard" / "rig.game_engine.json"))
RIG = RIG.get("bones", RIG)
DEFAULT_RIG = json.load(open(DATA / "rigs" / "standard" / "rig.default.json"))
DEFAULT_RIG = DEFAULT_RIG.get("bones", DEFAULT_RIG)


def load_weights(name):
    data = json.load(open(DATA / "rigs" / "standard" / f"weights.{name}.json"))["weights"]
    return {bone: np.array(pairs) for bone, pairs in data.items() if len(pairs)}


def order(rig):
    done, result = {""}, []
    while len(result) < len(rig):
        for name, bone in rig.items():
            if name not in done and (bone.get("parent") or "") in done:
                result.append(name)
                done.add(name)
    return result


BONES = [b for b in order(RIG) if b != "Root"]
BONES.insert(BONES.index("head") + 1, "jaw")


def base_weights():
    weights = np.zeros((len(BASE_POINTS), len(BONES)), np.float32)
    for bone, pairs in load_weights("game_engine").items():
        if bone in BONES:
            weights[pairs[:, 0].astype(int), BONES.index(bone)] = pairs[:, 1]
    # The game rig has no jaw; take that share of the head from the detailed default rig.
    below = {"jaw"}
    for bone in order(DEFAULT_RIG):
        if DEFAULT_RIG[bone].get("parent") in below:
            below.add(bone)
    jaw = np.zeros(len(BASE_POINTS), np.float32)
    for bone, pairs in load_weights("default").items():
        if bone in below:
            jaw[pairs[:, 0].astype(int)] += pairs[:, 1]
    head, chin = BONES.index("head"), BONES.index("jaw")
    share = np.clip(jaw, 0, 1)
    for group, value in (("helper-lower-teeth", 1), ("helper-upper-teeth", 0), ("helper-tongue", 1)):
        index = sorted({v for face, g in zip(BASE_FACES, BASE_GROUPS) if g == group for v in face})
        weights[index] = 0
        weights[index, head] = 1
        share[index] = value
    weights[:, chin] = weights[:, head] * share
    weights[:, head] *= 1 - share
    return weights / np.maximum(weights.sum(1, keepdims=True), 1e-6)


BASE_WEIGHTS = base_weights()


def cube(points, name):
    return points[sorted(JOINTS[name])].mean(0)


def skeleton(points):
    """Rest matrices (Y up, metres) with Blender's bone convention: Y along the bone."""
    rest, tails = {}, {}
    for bone in BONES:
        spec = DEFAULT_RIG["jaw"] if bone == "jaw" else RIG[bone]
        ends = []
        for end in ("head", "tail"):
            if spec[end].get("strategy") == "CUBE":
                ends.append(cube(points, spec[end]["cube_name"]))
            else:
                index = spec[end].get("vertex_indices") or [spec[end]["vertex_index"]]
                ends.append(points[index].mean(0))
        y = ends[1] - ends[0]
        length = np.linalg.norm(y)
        y /= length
        hint = np.array([0, 0, 1.0]) if abs(y[2]) < 0.9 else np.array([0, 1.0, 0])
        x = np.cross(y, hint)
        x /= np.linalg.norm(x)
        m = np.eye(4)
        m[:3, :3] = np.stack([x, y, np.cross(x, y)], 1)
        m[:3, 3] = ends[0]
        rest[bone], tails[bone] = m, ends[1]
    return rest, tails


PARENT = {b: ("head" if b == "jaw" else (RIG[b].get("parent") or None)) for b in BONES}
PARENT = {b: (None if p == "Root" else p) for b, p in PARENT.items()}
# Gun socket: +Z along the barrel, +Y up, origin at the pistol grip. Only survivors use it.
SOCKET = "weapon"


# ------------------------------------------------------------------ fitted meshes
class Part:
    def __init__(self, points, uv, faces, face_uv, weights, material):
        self.points, self.uv, self.faces, self.face_uv, self.weights, self.material = points, uv, faces, face_uv, weights, material

    def drop(self, hidden):
        keep = [i for i, face in enumerate(self.faces) if not all(hidden[v] for v in face)]
        self.faces, self.face_uv = [self.faces[i] for i in keep], [self.face_uv[i] for i in keep]


def fit(folder, body, material):
    """Fit an .mhclo asset to the morphed human; returns the part and the base vertices it hides."""
    mhclo = next(folder.glob("*.mhclo"))
    references, scales, hidden, mode, obj = [], np.ones(3), np.zeros(len(BASE_POINTS), bool), "", None
    for line in open(mhclo, encoding="utf8", errors="ignore"):
        part = line.split()
        if not part or part[0].startswith("#"):
            continue
        if part[0] == "obj_file":
            obj = part[1]
        elif part[0] in ("x_scale", "y_scale", "z_scale"):
            axis = "xyz".index(part[0][0])
            scales[axis] = abs(body[int(part[1]), axis] - body[int(part[2]), axis]) / float(part[3])
        elif part[0] == "verts":
            mode = "verts"
        elif part[0] == "delete_verts":
            mode = "delete"
            part = part[1:]
        if mode == "verts" and re.fullmatch(r"-?\d+", part[0]):
            v = [float(x) for x in part]
            references.append(v if len(v) >= 9 else [v[0]] * 3 + [1, 0, 0, 0, 0, 0])
        elif mode == "delete":
            numbers, i = part, 0
            while i < len(numbers):
                if i + 2 < len(numbers) and numbers[i + 1] == "-":
                    hidden[int(numbers[i]):int(numbers[i + 2]) + 1] = True
                    i += 3
                elif numbers[i].isdigit():
                    hidden[int(numbers[i])] = True
                    i += 1
                else:
                    i += 1
    references = np.array(references)
    index, share, offset = references[:, :3].astype(int), references[:, 3:6], references[:, 6:9]
    points = (body[index] * share[..., None]).sum(1) + offset * scales
    weights = (BASE_WEIGHTS[index] * np.clip(share, 0, 1)[..., None]).sum(1)
    weights /= np.maximum(weights.sum(1, keepdims=True), 1e-6)
    obj_path = folder / obj if obj and (folder / obj).exists() else next(folder.glob("*.obj"))
    _, uv, faces, face_uv, _ = read_obj(obj_path)
    return Part(points, uv, faces, face_uv, weights, material), hidden


def vertex_normals(points, faces):
    normals = np.zeros_like(points)
    for face in faces:
        n = np.cross(points[face[1]] - points[face[0]], points[face[-1]] - points[face[0]])
        for v in face:
            normals[v] += n
    return normals / np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-9)


def body_part(points):
    faces, uvs = zip(*[(f, u) for f, u, g in zip(BASE_FACES, BASE_FACE_UV, BASE_GROUPS) if g == "body"])
    return Part(points.copy(), BASE_UV, list(faces), list(uvs), BASE_WEIGHTS, "Skin")


def shell(source, keep, thickness, material, tile):
    """Padded shell over part of a garment (vest, webbing): offset faces plus a closed rim, box-mapped."""
    normals = vertex_normals(source.points, source.faces)
    # Smooth the offset surface so the plate carrier reads as stiff gear, not as a second shirt.
    smoothed = source.points.copy()
    neighbours = {}
    for face in source.faces:
        for a, b in zip(face, face[1:] + face[:1]):
            neighbours.setdefault(a, set()).add(b)
            neighbours.setdefault(b, set()).add(a)
    for _ in range(10):
        smoothed = np.array([smoothed[list(neighbours[i])].mean(0) * 0.5 + smoothed[i] * 0.5 if i in neighbours else smoothed[i] for i in range(len(smoothed))])
    outside = np.einsum("ij,ij->i", smoothed - source.points, normals)
    smoothed += normals * (np.maximum(0, -outside) + thickness)[:, None]
    faces = [f for f in source.faces if keep(source.points[f].mean(0), normals[f].mean(0))]
    used = sorted({v for f in faces for v in f})
    remap = {v: i for i, v in enumerate(used)}
    n = len(used)
    points = np.concatenate([smoothed[used], source.points[used] + normals[used] * 0.002])
    weights = np.concatenate([source.weights[used]] * 2)
    out, edges = [[remap[v] for v in f] for f in faces], {}
    for f in out:
        for a, b in zip(f, f[1:] + f[:1]):
            edges[(a, b)] = edges.get((a, b), 0) + 1
    for (a, b) in list(edges):
        if (b, a) not in edges:
            out.append([b, a, a + n, b + n])
    return box_mapped(points, out, weights, material, tile)


def box_mapped(points, faces, weights, material, tile):
    uv, face_uv = [], []
    for f in faces:
        p = points[f]
        normal = np.abs(np.cross(p[1] - p[0], p[-1] - p[0]))
        axes = [(2, 1), (0, 2), (0, 1)][int(normal.argmax())]
        face_uv.append(list(range(len(uv), len(uv) + len(f))))
        uv += [[q[axes[0]] / tile, q[axes[1]] / tile] for q in p]
    return Part(points, np.array(uv), faces, face_uv, weights, material)


def pouch(source, centre, size, material, tile, bevel=0.16):
    """Rounded box resting on the closest point of a garment and following its weights."""
    normals = vertex_normals(source.points, source.faces)
    used = np.array(sorted({v for f in source.faces for v in f}))
    near = used[np.argsort(np.linalg.norm(source.points[used] - centre, axis=1))[:6]]
    origin, z = source.points[near].mean(0), normals[near].mean(0)
    z[1] = 0
    z /= np.linalg.norm(z)
    x = np.cross([0, 1.0, 0], z)
    y = np.array([0, 1.0, 0])
    rings, points, faces = [], [], []
    for depth, inset in ((-0.3, 0), (0.72, 0), (0.93, 0.05), (1.0, bevel)):
        ring = []
        for cx, cy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            for k in range(2):
                sx, sy = (1 - bevel, 1) if (k == 0) != (cx * cy > 0) else (1, 1 - bevel)
                px, py = cx * sx * (1 - inset), cy * sy * (1 - inset)
                ring.append(len(points))
                points.append(origin + x * px * size[0] / 2 + y * (py * size[1] / 2) + z * depth * size[2])
        rings.append(ring)
    for a, b in zip(rings[:-1], rings[1:]):
        faces += [[a[i], a[(i + 1) % 8], b[(i + 1) % 8], b[i]] for i in range(8)]
    faces.append(rings[-1])
    weights = np.repeat(source.weights[near].mean(0)[None], len(points), 0)
    return box_mapped(np.array(points), faces, weights, material, tile)


# ------------------------------------------------------------------ cast
GAUNT = {
    "cheek/*-cheek-volume-decr": 0.9, "cheek/*-cheek-inner-decr": 0.7, "cheek/*-cheek-bones-incr": 0.7,
    "head/head-fat-decr": 0.8, "eyes/*-eye-push1-in": 0.35, "eyes/*-eye-bag-incr": 0.6, "eyes/*-eye-bag-in": 0.4,
    "neck/neck-scale-horiz-decr": 0.35, "torso/torso-muscle-pectoral-decr": 0.3,
    "expression/units/caucasian/eyebrows-*-down": 0.7, "expression/units/caucasian/nose-*-elevation": 0.5,
    "expression/units/caucasian/mouth-retraction": 0.35, "expression/units/caucasian/mouth-parling": 0.35,
    "expression/units/caucasian/mouth-open": 0.12,
}
HEROIC = {"torso/torso-vshape-incr": 0.35, "chin/chin-jaw-drop-decr": 0.1, "head/head-age-decr": 0.05}
CAST = {
    "infected-worker": dict(
        kind="infected", seed=3, height=1.83, outfit="male_worksuit01", shoes="shoes02", hair="short02", skin="old_caucasian_male", tint=(0.62, 0.68, 0.74),
        shape=dict(sex="male", age=0.45, muscle=0.35, weight=-0.35, targets={**GAUNT, "nose/nose-hump-incr": 0.5, "chin/chin-width-incr": 0.5})),
    "infected-clerk": dict(
        kind="infected", seed=11, height=1.79, outfit="male_elegantsuit01", shoes="shoes03", hair="short04", skin="middleage_caucasian_male", tint=(1.25, 1.18, 1.08),
        shape=dict(sex="male", age=0.6, muscle=-0.3, weight=-0.6, targets={**GAUNT, "head/head-rectangular": 0.6, "nose/nose-scale-vert-incr": 0.4})),
    "infected-local": dict(
        kind="infected", seed=23, height=1.77, outfit="male_casualsuit05", shoes="shoes01", hair=None, skin="middleage_caucasian_male", tint=(0.80, 0.74, 0.66),
        shape=dict(sex="male", age=0.7, muscle=0.0, weight=0.15, targets={**GAUNT, "head/head-round": 0.4, "nose/nose-flaring-incr": 0.6})),
    "infected-tourist": dict(
        kind="infected", seed=31, height=1.69, outfit="female_casualsuit01", shoes="shoes05", hair="bob01", skin="middleage_caucasian_female", tint=(0.78, 0.70, 0.66),
        shape=dict(sex="female", age=0.3, muscle=-0.2, weight=-0.45, targets={**GAUNT, "head/head-oval": 0.4})),
    "survivor-echo": dict(
        kind="survivor", seed=5, height=1.82, outfit="male_casualsuit05", shoes="toigo_ankle_boots_male", hair="short02", skin="middleage_caucasian_male", tint=(0.60, 0.68, 0.74), accent=(0.60, 0.21, 0.05),
        shape=dict(sex="male", age=0.12, muscle=0.55, weight=-0.1, targets={**HEROIC, "chin/chin-width-incr": 0.4, "cheek/*-cheek-bones-incr": 0.4})),
    "survivor-ember": dict(
        kind="survivor", seed=9, height=1.76, outfit="male_casualsuit05", shoes="toigo_ankle_boots_male", hair="ponytail01", skin="young_caucasian_female", tint=(0.92, 0.80, 0.62), accent=(0.10, 0.34, 0.36),
        shape=dict(sex="female", age=0.08, muscle=0.4, weight=-0.2, targets={"cheek/*-cheek-bones-incr": 0.4})),
}


def build(name):
    spec = {**CAST[name], "name": name}
    infected = spec["kind"] == "infected"
    points = human(spec["shape"])
    # Scale to metres at the requested height and stand the soles on the ground.
    used = sorted({v for f, g in zip(BASE_FACES, BASE_GROUPS) if g == "body" for v in f})
    low, high = points[used, 1].min(), points[used, 1].max()
    scale = spec["height"] / (high - low)
    points = (points - [0, low, 0]) * scale

    body = body_part(points)
    outfit, covered = fit(pack(spec["outfit"]), points, "Outfit")
    shoes, shod = fit(pack(spec["shoes"]), points, "Details")
    details = {"shoes": shoes}
    if spec["hair"]:
        details["hair"] = fit(pack(spec["hair"]), points, "Details")[0]
    details["teeth"] = fit(pack("teeth_base"), points, "Details")[0]
    details["tongue"] = fit(pack("tongue01"), points, "Details")[0]
    details["eyes"] = fit(SYSTEM / "eyes" / "low-poly", points, "Details")[0]

    if infected:
        # Keep the skin under the clothes, slightly sunk, so rips show flesh instead of holes.
        normals = vertex_normals(points, body.faces)
        body.points -= normals * np.where(covered & ~shod, 0.006, 0)[:, None]
        body.drop(shod)
    else:
        body.drop(covered | shod)

    gear = []
    if not infected:
        neck, waist = cube(points, "joint-neck")[1], cube(points, "joint-spine-3")[1]
        shoulder = abs(cube(points, "joint-l-shoulder")[0])
        top, bottom = neck - 0.055, waist - 0.02
        def carrier(c, n):
            if c[1] > top + 0.05 or c[1] < bottom:
                return False
            strap = c[1] > top - 0.075
            return abs(c[0]) < (shoulder * 0.66 if strap else shoulder * 1.02) and (abs(c[0]) > shoulder * 0.26 or not strap)
        vest = shell(outfit, carrier, 0.017, "Gear", 0.5)
        gear.append(vest)
        mid = waist + 0.035
        front = outfit.points[:, 2].max()
        for x in (-0.105, -0.035, 0.035, 0.105):
            gear.append(pouch(vest, np.array([x, mid + 0.02, front + 0.03]), (0.062, 0.125, 0.032), "Gear", 0.5))
        gear.append(pouch(vest, np.array([-0.075, mid + 0.19, front + 0.03]), (0.095, 0.075, 0.022), "Gear", 0.5))
        back = outfit.points[:, 2].min()
        gear.append(pouch(vest, np.array([0, mid + 0.17, back - 0.05]), (0.29, 0.34, 0.12), "Gear", 0.5, 0.2))
        gear.append(pouch(vest, np.array([0, mid - 0.0, back - 0.05]), (0.25, 0.10, 0.15), "Gear", 0.5, 0.25))
        for side in (-1, 1):
            thigh = cube(points, "joint-l-upper-leg") * [side, 1, 1]
            gear.append(pouch(outfit, thigh + [side * 0.2, -0.17, 0.0], (0.10, 0.15, 0.045), "Gear", 0.5))

    rest, tails = skeleton(points)
    folder = TEXTURES / name
    folder.mkdir(parents=True, exist_ok=True)
    context = dict(bones=BONES, name=name, spec=spec, points=points, rest=rest, body=body, outfit=outfit, details=details, gear=gear, folder=folder,
                   pack=pack, system=SYSTEM, covered=covered, joint=lambda j: cube(points, j))
    materials = reuse_paint(context) if REUSE else paint_character(context)
    export(name, spec, [body, outfit, *details.values(), *gear], rest, tails, materials)


# ------------------------------------------------------------------ Blender export
def to_blender(p):
    return np.stack([p[..., 0], -p[..., 2], p[..., 1]], -1)


SWAP = np.array([[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1.0]])


def make_material(name, maps, alpha=False):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = nodes["Principled BSDF"]
    def image(path, data):
        node = nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(str(path))
        if data:
            node.image.colorspace_settings.name = "Non-Color"
        return node
    color = image(maps["color"], False)
    links.new(color.outputs["Color"], shader.inputs["Base Color"])
    if alpha:
        cut = nodes.new("ShaderNodeMath")
        cut.operation = "GREATER_THAN"
        cut.inputs[1].default_value = 0.5
        links.new(color.outputs["Alpha"], cut.inputs[0])
        links.new(cut.outputs[0], shader.inputs["Alpha"])
    material.use_backface_culling = not alpha
    normal = image(maps["normal"], True)
    bump = nodes.new("ShaderNodeNormalMap")
    links.new(normal.outputs["Color"], bump.inputs["Color"])
    links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    split = nodes.new("ShaderNodeSeparateColor")
    links.new(image(maps["orm"], True).outputs["Color"], split.inputs["Color"])
    links.new(split.outputs["Green"], shader.inputs["Roughness"])
    links.new(split.outputs["Blue"], shader.inputs["Metallic"])
    return material


def export(name, spec, parts, rest, tails, material_maps):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = 30
    data = bpy.data.armatures.new("Rig")
    rig = bpy.data.objects.new("Rig", data)
    scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bones, parents = list(BONES), dict(PARENT)
    if spec["kind"] == "survivor":
        bones.append(SOCKET)
        parents[SOCKET] = "hand_r"
        rest = {**rest, SOCKET: np.eye(4)}
        rest[SOCKET][:3, 3] = rest["hand_r"][:3, 3]
        tails = {**tails, SOCKET: rest[SOCKET][:3, 3] + [0, 0.1, 0]}
    bpy.ops.object.mode_set(mode="EDIT")
    for bone in bones:
        edit = data.edit_bones.new(bone)
        m = SWAP @ rest[bone]
        edit.head = m[:3, 3]
        edit.tail = m[:3, 3] + m[:3, 1] * max(np.linalg.norm(tails[bone] - rest[bone][:3, 3]), 0.01)
        edit.align_roll(m[:3, 2])
        if parents[bone]:
            edit.parent = data.edit_bones[parents[bone]]
    bpy.ops.object.mode_set(mode="OBJECT")
    # Blender may round rolls; animate against the rest pose it actually stores.
    stored = {b.name: np.linalg.inv(SWAP) @ np.array(b.matrix_local) for b in data.bones}

    materials = {key: make_material(key, maps, maps.get("alpha", False)) for key, maps in material_maps.items()}
    budget = {0: spec.get("triangles", 26000), 1: 6500}
    groups = {}
    for part in parts:
        groups.setdefault(part.material, []).append(part)
    meshes = []
    for key, members in groups.items():
        points, uvs, faces, face_uvs, weights, base, uv_base = [], [], [], [], [], 0, 0
        for part in members:
            points.append(part.points); uvs.append(part.uv); weights.append(part.weights)
            faces += [[v + base for v in f] for f in part.faces]
            face_uvs += [[v + uv_base for v in f] for f in part.face_uv]
            base += len(part.points); uv_base += len(part.uv)
        points, uvs, weights = np.concatenate(points), np.concatenate(uvs), np.concatenate(weights)
        used = np.zeros(len(points), bool)
        used[[v for f in faces for v in f]] = True
        remap = np.cumsum(used) - 1
        mesh = bpy.data.meshes.new(key)
        mesh.from_pydata(to_blender(points[used]).tolist(), [], [[int(remap[v]) for v in f] for f in faces])
        layer = mesh.uv_layers.new(name="UVMap")
        layer.data.foreach_set("uv", uvs[[v for f in face_uvs for v in f]].astype(np.float32).ravel())
        mesh.shade_smooth()
        mesh.materials.append(materials[key])
        obj = bpy.data.objects.new(key, mesh)
        scene.collection.objects.link(obj)
        kept = weights[used]
        # Four influences per vertex keep skinning cheap.
        cut = np.sort(kept, axis=1)[:, -4][:, None]
        kept = np.where(kept >= np.maximum(cut, 0.004), kept, 0)
        kept /= np.maximum(kept.sum(1, keepdims=True), 1e-6)
        for b, bone in enumerate(BONES):
            index = np.nonzero(kept[:, b])[0]
            if len(index):
                group = obj.vertex_groups.new(name=bone)
                for i in index:
                    group.add([int(i)], float(kept[i, b]), "REPLACE")
        obj.parent = rig
        obj.modifiers.new("Rig", "ARMATURE").object = rig
        meshes.append(obj)

    def triangles(obj):
        obj.data.calc_loop_triangles()
        return len(obj.data.loop_triangles)
    total = sum(map(triangles, meshes))
    originals = list(meshes)
    for level, limit in budget.items():
        for obj in originals:
            if level == 0:
                lod, ratio = obj, min(1, limit / total)
            else:
                lod = obj.copy()
                lod.data = obj.data.copy()
                scene.collection.objects.link(lod)
                ratio = min(1, limit / sum(map(triangles, originals)))
            if ratio < 0.98:
                modifier = lod.modifiers.new("Decimate", "DECIMATE")
                modifier.ratio = ratio
                modifier.use_collapse_triangulate = True
                bpy.context.view_layer.objects.active = lod
                bpy.ops.object.modifier_move_to_index(modifier="Decimate", index=0)
                bpy.ops.object.modifier_apply(modifier="Decimate")
            lod.name = lod.data.name = f"{obj.name.split('_')[0]}_LOD{level}"
    counts = [sum(triangles(o) for o in scene.objects if o.type == "MESH" and o.name.endswith(f"LOD{k}")) for k in budget]

    info = bake_clips(rig, bones, parents, stored, spec)
    rig["clips"] = json.dumps(info)
    path = OUT / f"{name}.glb"
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", export_animations=True, export_animation_mode="NLA_TRACKS",
                              export_image_format="WEBP", export_image_quality=86, export_extras=True, export_yup=True, export_skins=True,
                              export_optimize_animation_size=True, export_force_sampling=False, export_def_bones=False)
    print(f"{name}: {counts} triangles, {path.stat().st_size / 1e6:.1f} MB, clips {', '.join(info)}")


if __name__ == "__main__":
    for name in [a for a in sys.argv[1:] if not a.endswith(".py") and not a.startswith("--")] or CAST:
        build(name)
