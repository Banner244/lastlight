"""Builds the first-person weapon viewmodels (AR-4 rifle and P12 pistol) with gloved arms.

Run with Blender as a Python module:  py -3.11 art\\build_viewmodels.py [--only rifle|pistol] [--fast] [--no-bake]

Outputs public/assets/models/ar4-viewmodel.glb and public/assets/models/p12-viewmodel.glb.
CC0 inputs are downloaded from Poly Haven on demand and cached under art/sources/polyhaven/:
  * service_pistol (2k glTF scan)            https://polyhaven.com/a/service_pistol
  * metal_plate_02, brown_leather, scuba_suede, denim_fabric_04 (1k texture sets)
The rifle, gloves and sleeves are modelled procedurally here; their PBR maps are baked with Cycles.
"""

import json
import math
import random
import sys
import urllib.request
from pathlib import Path

import bpy  # noqa: I001  (bpy must be imported before bmesh)
import bmesh
import numpy as np
from mathutils import Matrix, Vector, noise
from mathutils.bvhtree import BVHTree

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "assets" / "models"
CACHE = ROOT / "art" / "sources" / "polyhaven"
WORK = ROOT / "art" / "_build"
ARGS = sys.argv[1:]
FAST = "--fast" in ARGS
NO_BAKE = "--no-bake" in ARGS
ONLY = ARGS[ARGS.index("--only") + 1] if "--only" in ARGS else None
PREVIEW_DIR = Path(ARGS[ARGS.index("--previews") + 1]) if "--previews" in ARGS else WORK

B = -0.019   # rifle bore axis height (Blender Z)
RT = 0.008   # top of the picatinny rail
SIGHT_Z = 0.058


# ----------------------------------------------------------------------------------------------
# Poly Haven downloads
# ----------------------------------------------------------------------------------------------

def _get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "project-shoot-viewmodel-build"})
    with urllib.request.urlopen(request, timeout=120) as response:
        return response.read()


def _files(asset):
    manifest = CACHE / asset / "files.json"
    if not manifest.exists():
        manifest.parent.mkdir(parents=True, exist_ok=True)
        manifest.write_bytes(_get(f"https://api.polyhaven.com/files/{asset}"))
    return json.loads(manifest.read_text())


def _download(url, dest):
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        print("download", url)
        dest.write_bytes(_get(url))
    return dest


def ph_texture(asset, res="1k"):
    files = _files(asset)
    maps = {}
    for key, name in (("Diffuse", "diff"), ("nor_gl", "nor"), ("Rough", "rough")):
        url = files[key][res]["jpg"]["url"]
        maps[name] = _download(url, CACHE / asset / Path(url).name)
    return maps


def ph_model(asset, res="2k"):
    entry = _files(asset)["gltf"][res]["gltf"]
    path = _download(entry["url"], CACHE / asset / Path(entry["url"]).name)
    for rel, item in entry["include"].items():
        _download(item["url"], CACHE / asset / rel)
    return path


# ----------------------------------------------------------------------------------------------
# Scene / mesh helpers
# ----------------------------------------------------------------------------------------------

def reset():
    if bpy.context.object and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    for collection in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.images,
                       bpy.data.metaballs, bpy.data.curves, bpy.data.cameras, bpy.data.lights,
                       bpy.data.node_groups, bpy.data.worlds, bpy.data.textures):
        for block in list(collection):
            collection.remove(block)


def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def mesh_object(name, verts, faces, mat=None, smooth=True, recalc=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    me.validate()
    if recalc:
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
    ob = link(bpy.data.objects.new(name, me))
    if mat:
        ob.data.materials.append(mat)
    for poly in me.polygons:
        poly.use_smooth = smooth
    return ob


def fillet(points, radius, seg=4):
    """Round the corners of a closed 2D polygon. radius may be a scalar or per-corner list."""
    out = []
    n = len(points)
    for i in range(n):
        r = radius[i] if isinstance(radius, (list, tuple)) else radius
        p1 = Vector(points[i])
        if r <= 0:
            out.append(tuple(p1))
            continue
        p0, p2 = Vector(points[i - 1]), Vector(points[(i + 1) % n])
        a, b = p0 - p1, p2 - p1
        la, lb = a.length, b.length
        a.normalize()
        b.normalize()
        ang = math.acos(max(-1.0, min(1.0, a.dot(b))))
        if ang < 1e-3 or abs(ang - math.pi) < 1e-3:
            out.append(tuple(p1))
            continue
        t = min(r / math.tan(ang / 2), la * 0.48, lb * 0.48)
        s, e = p1 + a * t, p1 + b * t
        for k in range(seg + 1):
            u = k / seg
            q = (1 - u) ** 2 * s + 2 * (1 - u) * u * p1 + u * u * e
            out.append((q.x, q.y))
    return out


def rrect(cx, cy, w, h, r, seg=4):
    return fillet([(cx + w / 2, cy - h / 2), (cx + w / 2, cy + h / 2), (cx - w / 2, cy + h / 2),
                   (cx - w / 2, cy - h / 2)], r, seg)


def stadium(cx, cy, length, width, seg=6):
    return rrect(cx, cy, length, width, width / 2 - 1e-5, seg)


def circle(cx, cy, r, seg=24, start=0.0):
    return [(cx + r * math.cos(start + 2 * math.pi * i / seg), cy + r * math.sin(start + 2 * math.pi * i / seg))
            for i in range(seg)]


def mirror_half(right):
    """right half (x>=0) listed bottom->top, returns full closed polygon."""
    left = [(-x, z) for x, z in reversed(right) if x > 1e-9]
    return [p for p in right] + left


def _prism(name, pts, a0, a1, mapper, mat):
    n = len(pts)
    verts = [mapper(p, a0) for p in pts] + [mapper(p, a1) for p in pts]
    faces = [list(range(n))[::-1], list(range(n, 2 * n))]
    faces += [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    return mesh_object(name, verts, faces, mat)


def prism_x(name, pts_yz, x0, x1, mat=None):
    return _prism(name, pts_yz, x0, x1, lambda p, a: (a, p[0], p[1]), mat)


def prism_y(name, pts_xz, y0, y1, mat=None):
    return _prism(name, pts_xz, y0, y1, lambda p, a: (p[0], a, p[1]), mat)


def prism_z(name, pts_xy, z0, z1, mat=None):
    return _prism(name, pts_xy, z0, z1, lambda p, a: (p[0], p[1], a), mat)


def revolve(name, profile, seg=32, axis="Y", center=(0, 0), mat=None, closed=True):
    """Revolve a (along, radius) profile. closed=True treats the profile as a closed loop."""
    verts, faces = [], []
    n = len(profile)
    for s in range(seg):
        ang = 2 * math.pi * s / seg
        c, si = math.cos(ang), math.sin(ang)
        for along, r in profile:
            if axis == "Y":
                verts.append((center[0] + r * si, along, center[1] + r * c))
            elif axis == "X":
                verts.append((along, center[0] + r * si, center[1] + r * c))
            else:
                verts.append((center[0] + r * si, center[1] + r * c, along))
    count = n if closed else n - 1
    for s in range(seg):
        a, b = s * n, ((s + 1) % seg) * n
        for i in range(count):
            j = (i + 1) % n
            faces.append((a + i, a + j, b + j, b + i))
    ob = mesh_object(name, verts, faces, mat)
    return ob


def loft(name, rings, mat=None, cap=True, smooth=True):
    n = len(rings[0])
    verts = [v for ring in rings for v in ring]
    faces = []
    for r in range(len(rings) - 1):
        for i in range(n):
            j = (i + 1) % n
            faces.append((r * n + i, r * n + j, (r + 1) * n + j, (r + 1) * n + i))
    if cap:
        faces.append(list(range(n))[::-1])
        last = (len(rings) - 1) * n
        faces.append(list(range(last, last + n)))
    return mesh_object(name, verts, faces, mat, smooth)


def box(name, center, size, mat=None):
    cx, cy, cz = center
    sx, sy, sz = (s / 2 for s in size)
    return prism_z(name, [(cx - sx, cy - sy), (cx + sx, cy - sy), (cx + sx, cy + sy), (cx - sx, cy + sy)],
                   cz - sz, cz + sz, mat)


def torus(name, center, major, minor, normal=(1, 0, 0), seg=32, sides=12, mat=None, arc=2 * math.pi):
    n = Vector(normal).normalized()
    u = n.orthogonal().normalized()
    v = n.cross(u)
    rings = []
    count = seg if arc >= 2 * math.pi - 1e-6 else seg + 1
    for s in range(count):
        a = arc * s / seg
        radial = u * math.cos(a) + v * math.sin(a)
        c = Vector(center) + radial * major
        rings.append([c + (radial * math.cos(2 * math.pi * k / sides) + n * math.sin(2 * math.pi * k / sides)) * minor
                      for k in range(sides)])
    if count == seg:
        rings.append(rings[0])
        ob = loft(name, rings, mat, cap=False)
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
        bm.to_mesh(ob.data)
        bm.free()
        return ob
    return loft(name, rings, mat, cap=True)


def transform(ob, matrix):
    ob.data.transform(matrix)
    ob.data.update()
    return ob


def evaluated_copy(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    return me


def apply_modifiers(ob):
    if not ob.modifiers:
        return ob
    me = evaluated_copy(ob)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    bpy.data.meshes.remove(old)
    return ob


def join_into(target, others):
    others = [o for o in others if o is not target]
    if not others:
        return target
    for o in others:
        apply_modifiers(o)
    apply_modifiers(target)
    with bpy.context.temp_override(active_object=target, object=target,
                                   selected_objects=[target] + others,
                                   selected_editable_objects=[target] + others):
        bpy.ops.object.join()
    return target


def boolean(ob, cutters, op="DIFFERENCE"):
    if not cutters:
        return ob
    coll = bpy.data.collections.new("cutters")
    bpy.context.scene.collection.children.link(coll)
    for c in cutters:
        for users in list(c.users_collection):
            users.objects.unlink(c)
        coll.objects.link(c)
    mod = ob.modifiers.new("bool", "BOOLEAN")
    mod.operation = op
    mod.solver = "EXACT"
    mod.operand_type = "COLLECTION"
    mod.collection = coll
    apply_modifiers(ob)
    for c in cutters:
        bpy.data.objects.remove(c)
    bpy.data.collections.remove(coll)
    return ob


def bevel(ob, width, segments=2, angle=40, profile=0.5, clamp=False):
    mod = ob.modifiers.new("bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(angle)
    mod.profile = profile
    mod.use_clamp_overlap = clamp
    mod.miter_outer = "MITER_ARC"
    apply_modifiers(ob)
    return ob


def rounded_prism_x(name, pts, x0, x1, r, seg=4, mat=None):
    """Prism along X whose side caps have a rounded (radius r) edge all around the profile."""
    n = len(pts)
    P = [Vector(p) for p in pts]
    area = sum(P[i].x * P[(i + 1) % n].y - P[(i + 1) % n].x * P[i].y for i in range(n))
    sign = 1 if area > 0 else -1
    normals = []
    for i in range(n):
        e0 = (P[i] - P[i - 1]).normalized()
        e1 = (P[(i + 1) % n] - P[i]).normalized()
        n0 = Vector((e0.y, -e0.x)) * sign
        n1 = Vector((e1.y, -e1.x)) * sign
        m = (n0 + n1)
        if m.length < 1e-6:
            m = n0
        m.normalize()
        scale = 1.0 / max(0.35, m.dot(n0))
        normals.append(m * scale)
    rings = []
    for side, xc in ((-1, x0 + r), (1, x1 - r)):
        angles = [math.pi / 2 * k / seg for k in range(seg + 1)]
        if side < 0:
            angles = angles[::-1]
        for a in angles:
            inset = r * (1 - math.cos(a))
            x = xc + side * r * math.sin(a)
            rings.append([Vector((x, p.x - nn.x * inset, p.y - nn.y * inset)) for p, nn in zip(P, normals)])
    return loft(name, rings, mat)


def subdivide(ob, levels=1):
    mod = ob.modifiers.new("subd", "SUBSURF")
    mod.levels = levels
    mod.render_levels = levels
    apply_modifiers(ob)
    return ob


def finish_normals(ob, sharp_angle=50):
    me = ob.data
    for poly in me.polygons:
        poly.use_smooth = True
    bm = bmesh.new()
    bm.from_mesh(me)
    for edge in bm.edges:
        if len(edge.link_faces) == 2:
            edge.smooth = edge.calc_face_angle(0) < math.radians(sharp_angle)
    bm.to_mesh(me)
    bm.free()
    mod = ob.modifiers.new("wn", "WEIGHTED_NORMAL")
    mod.keep_sharp = True
    mod.weight = 50
    apply_modifiers(ob)


def tri_count(ob):
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


def bounds(ob):
    ws = [ob.matrix_world @ Vector(c) for c in ob.bound_box]
    return (Vector([min(v[i] for v in ws) for i in range(3)]), Vector([max(v[i] for v in ws) for i in range(3)]))


# ----------------------------------------------------------------------------------------------
# Procedural source materials (baked into atlases later)
# ----------------------------------------------------------------------------------------------

TEXTURES = {}


def tex_set(name):
    if name not in TEXTURES:
        TEXTURES[name] = {k: bpy.data.images.load(str(v), check_existing=True) for k, v in ph_texture(name).items()}
        for k, image in TEXTURES[name].items():
            if k != "diff":
                image.colorspace_settings.name = "Non-Color"
    return TEXTURES[name]


class NodeBuilder:
    def __init__(self, mat):
        self.mat = mat
        self.nodes = mat.node_tree.nodes
        self.links = mat.node_tree.links

    def node(self, kind, **inputs):
        n = self.nodes.new(kind)
        for key, value in inputs.items():
            if key.startswith("_"):
                setattr(n, key[1:], value)
                continue
            self.set(n.inputs[key], value)
        return n

    def set(self, socket, value):
        if isinstance(value, bpy.types.NodeSocket):
            self.links.new(value, socket)
        elif value is not None:
            socket.default_value = value

    def math(self, op, a, b=None, clamp=False):
        n = self.nodes.new("ShaderNodeMath")
        n.operation = op
        n.use_clamp = clamp
        self.set(n.inputs[0], a)
        if b is not None:
            self.set(n.inputs[1], b)
        return n.outputs[0]

    def mix(self, fac, a, b):
        n = self.nodes.new("ShaderNodeMix")
        n.data_type = "RGBA"
        self.set(n.inputs["Factor"], fac)
        self.set(n.inputs[6], a)
        self.set(n.inputs[7], b)
        return n.outputs[2]

    def mixf(self, fac, a, b):
        n = self.nodes.new("ShaderNodeMix")
        n.data_type = "FLOAT"
        self.set(n.inputs["Factor"], fac)
        self.set(n.inputs[2], a)
        self.set(n.inputs[3], b)
        return n.outputs[0]

    def ramp(self, fac, lo, hi):
        """smoothstep-like remap of fac from [lo,hi] to [0,1]"""
        n = self.nodes.new("ShaderNodeMapRange")
        n.interpolation_type = "SMOOTHSTEP"
        self.set(n.inputs["Value"], fac)
        n.inputs["From Min"].default_value = lo
        n.inputs["From Max"].default_value = hi
        return n.outputs[0]

    def coord(self, scale=1.0):
        tc = self.nodes.new("ShaderNodeTexCoord")
        if scale == 1.0:
            return tc.outputs["Object"]
        m = self.nodes.new("ShaderNodeVectorMath")
        m.operation = "SCALE"
        self.links.new(tc.outputs["Object"], m.inputs[0])
        m.inputs["Scale"].default_value = scale
        return m.outputs[0]

    def image(self, image, vector, box=True):
        n = self.nodes.new("ShaderNodeTexImage")
        n.image = image
        if box:
            n.projection = "BOX"
            n.projection_blend = 0.3
        self.links.new(vector, n.inputs["Vector"])
        return n

    def noise(self, vector, scale, detail=4.0, rough=0.55):
        n = self.nodes.new("ShaderNodeTexNoise")
        self.links.new(vector, n.inputs["Vector"])
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        n.inputs["Roughness"].default_value = rough
        return n.outputs["Fac"]


def source_material(name, kind):
    """Creates a Cycles material with named sockets COLOR/ROUGH/METAL and a bump normal."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nb = NodeBuilder(mat)
    nb.nodes.clear()
    out = nb.node("ShaderNodeOutputMaterial")
    out.name = "OUT"
    bsdf = nb.node("ShaderNodeBsdfPrincipled")
    bsdf.name = "BSDF"
    emit = nb.node("ShaderNodeEmission")
    emit.name = "EMIT"
    target = nb.node("ShaderNodeTexImage")
    target.name = "BAKE"
    nb.links.new(bsdf.outputs[0], out.inputs[0])

    geo = nb.node("ShaderNodeNewGeometry")
    p = nb.coord()
    # convex edge mask from a bevel probe
    bev = nb.node("ShaderNodeBevel", Radius=0.0011)
    bev.samples = 8
    dot = nb.node("ShaderNodeVectorMath", _operation="DOT_PRODUCT")
    nb.links.new(bev.outputs[0], dot.inputs[0])
    nb.links.new(geo.outputs["Normal"], dot.inputs[1])
    edge_raw = nb.math("SUBTRACT", 1.0, dot.outputs["Value"])
    edge = nb.ramp(edge_raw, 0.004, 0.05)
    ao = nb.node("ShaderNodeAmbientOcclusion", Distance=0.012)
    ao.samples = 12
    cavity = nb.ramp(ao.outputs["AO"], 0.95, 0.35)
    up = nb.node("ShaderNodeSeparateXYZ")
    nb.links.new(geo.outputs["Normal"], up.inputs[0])
    upward = nb.ramp(up.outputs["Z"], 0.1, 0.9)
    big = nb.noise(p, 9.0, 6, 0.6)
    fine = nb.noise(p, 140.0, 5, 0.6)
    wear_noise = nb.math("ADD", nb.math("MULTIPLY", big, 0.55), nb.math("MULTIPLY", fine, 0.55))
    edge_wear = nb.ramp(nb.math("MULTIPLY", edge, wear_noise), 0.28, 0.42)
    dust_n = nb.noise(p, 22.0, 4, 0.6)
    dust = nb.math("MINIMUM", 1.0, nb.math("ADD", nb.math("MULTIPLY", cavity, 0.75),
                                          nb.math("MULTIPLY", upward, 0.32)))
    dust = nb.math("MULTIPLY", dust, nb.ramp(dust_n, 0.35, 0.68))
    dust_col = (0.36, 0.30, 0.22, 1)
    bump_h = None
    bump_strength = 0.3

    def lum(image_node):
        n = nb.node("ShaderNodeRGBToBW")
        nb.links.new(image_node.outputs["Color"], n.inputs[0])
        return n.outputs[0]

    if kind in ("anod", "anod_hg", "steel", "optic"):
        t = tex_set("metal_plate_02")
        vec = nb.coord(7.0)
        rough_t = nb.image(t["rough"], vec).outputs["Color"]
        diff_t = lum(nb.image(t["diff"], vec))
        scratches = nb.noise(nb.coord(1.0), 420.0, 2, 0.4)
        if kind == "steel":
            base = nb.mix(nb.math("MULTIPLY", diff_t, 1.4), (0.032, 0.034, 0.032, 1), (0.075, 0.075, 0.07, 1))
            bare = (0.52, 0.52, 0.5, 1)
            rough_base = nb.mixf(rough_t, 0.42, 0.68)
            metal_base, bare_rough = 0.75, 0.24
        else:
            tint = {"anod": (0.030, 0.031, 0.033, 1), "anod_hg": (0.026, 0.027, 0.028, 1),
                    "optic": (0.02, 0.021, 0.022, 1)}[kind]
            base = nb.mix(nb.math("MULTIPLY", diff_t, 0.9), tint, (0.07, 0.07, 0.072, 1))
            bare = (0.70, 0.70, 0.68, 1)
            rough_base = nb.mixf(rough_t, 0.38, 0.62)
            metal_base, bare_rough = 0.35, 0.28
        color = nb.mix(edge_wear, base, bare)
        rough = nb.mixf(edge_wear, rough_base, bare_rough)
        metal = nb.mixf(edge_wear, metal_base, 1.0)
        bump_h = nb.math("ADD", nb.math("MULTIPLY", diff_t, 0.6), nb.math("MULTIPLY", scratches, 0.15))
        bump_strength = 0.12
    elif kind in ("poly_fde", "poly_black", "rubber"):
        stipple = nb.noise(nb.coord(1.0), 900.0, 2, 0.5)
        blotch = nb.noise(p, 30.0, 3, 0.5)
        tint = {"poly_fde": (0.205, 0.150, 0.092, 1), "poly_black": (0.035, 0.035, 0.034, 1),
                "rubber": (0.022, 0.022, 0.021, 1)}[kind]
        tint2 = {"poly_fde": (0.25, 0.19, 0.12, 1), "poly_black": (0.05, 0.05, 0.048, 1),
                 "rubber": (0.03, 0.03, 0.03, 1)}[kind]
        base = nb.mix(blotch, tint, tint2)
        polished = nb.mix(0.4, base, (0.33, 0.27, 0.19, 1) if kind == "poly_fde" else (0.09, 0.09, 0.09, 1))
        color = nb.mix(edge_wear, base, polished)
        rough = nb.mixf(edge_wear, 0.72 if kind != "rubber" else 0.88, 0.5)
        metal = 0.0
        bump_h = stipple
        bump_strength = 0.18 if kind != "rubber" else 0.1
    else:
        raise ValueError(kind)

    if kind not in ("rubber",):
        color = nb.mix(nb.math("MULTIPLY", dust, 0.85), color, dust_col)
        rough = nb.mixf(nb.math("MULTIPLY", dust, 0.85), rough, 0.92)
        metal = nb.mixf(nb.math("MULTIPLY", dust, 0.85), metal, 0.0)
    # contact/cavity darkening
    color = nb.mix(nb.math("MULTIPLY", cavity, 0.55), color, (0.0, 0.0, 0.0, 1))

    finalize_source(nb, bsdf, color, rough, metal, bump_h, bump_strength)
    return mat


def finalize_source(nb, bsdf, color, rough, metal, bump_h, bump_strength, distance=0.0004):
    for label, value in (("COLOR", color), ("ROUGH", rough), ("METAL", metal)):
        r = nb.nodes.new("NodeReroute")
        r.name = label
        if isinstance(value, bpy.types.NodeSocket):
            nb.links.new(value, r.inputs[0])
        else:
            v = nb.nodes.new("ShaderNodeValue")
            v.outputs[0].default_value = value
            nb.links.new(v.outputs[0], r.inputs[0])
    nb.set(bsdf.inputs["Base Color"], color)
    nb.set(bsdf.inputs["Roughness"], rough)
    nb.set(bsdf.inputs["Metallic"], metal)
    if bump_h is not None:
        bump = nb.node("ShaderNodeBump", Strength=bump_strength, Distance=distance)
        nb.links.new(bump_h, bump.inputs["Height"])
        nb.links.new(bump.outputs[0], bsdf.inputs["Normal"])


def simple_material(name, color, rough, metal=0.0, emission=None, alpha=1.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emission:
        bsdf.inputs["Emission Color"].default_value = emission
        bsdf.inputs["Emission Strength"].default_value = 6.0
    if alpha < 1:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND"
        mat.surface_render_method = "BLENDED"
    return mat


# ----------------------------------------------------------------------------------------------
# AR-4 rifle
# ----------------------------------------------------------------------------------------------

def rail_half(top, base):
    """Right half of a picatinny rail cross-section (x,z) from its base up to the top centre."""
    return [(0.0079, base), (0.0079, top - 0.0061), (0.0106, top - 0.0034), (0.0106, top - 0.0028),
            (0.0079, top), (0.0, top)]


def rail_slots(y0, y1, top, half=0.012):
    cutters = []
    y = y0
    while y + 0.0053 <= y1:
        cutters.append(box("slot", (0, y + 0.00265, top + 0.003), (2 * half, 0.0053, 0.0062)))
        y += 0.01
    return cutters


def build_rifle(M):
    parts = []

    def add(ob, key):
        ob.data.materials.clear()
        ob.data.materials.append(M[key])
        parts.append(ob)
        return ob

    # --- upper receiver with integral flat-top rail ---
    up_half = [(0.0, -0.036), (0.0118, -0.036), (0.0118, -0.0145), (0.0107, -0.0128), (0.0107, -0.0075),
               (0.0094, -0.0040), (0.0079, -0.0030)]
    up_half += rail_half(RT, -0.002)[1:]
    upper = prism_y("upper", mirror_half(up_half), 0.016, 0.205)
    cuts = rail_slots(0.021, 0.203, RT)
    # rear notch where the charging handle sits and the ejection port recess
    cuts.append(box("ch_notch", (0, 0.016, RT - 0.004), (0.0135, 0.012, 0.0095)))
    cuts.append(prism_x("port", fillet([(0.078, -0.0305), (0.140, -0.0305), (0.140, -0.0125), (0.078, -0.0125)], 0.0015),
                        0.0105, 0.02))
    boolean(upper, cuts)
    bevel(upper, 0.0007, 2, 35)
    add(upper, "anod")

    # forward assist housing + plunger and brass deflector (right side)
    fa = revolve("fa_housing", [(0.020, 0.0), (0.020, 0.0058), (0.023, 0.0066), (0.046, 0.0066), (0.054, 0.0040),
                                (0.056, 0.0)], 32, "Y", closed=False)
    transform(fa, Matrix.Translation((0.0128, 0, -0.0095)) @ Matrix.Rotation(math.radians(-8), 4, "Z"))
    bevel(fa, 0.0005, 2, 30)
    add(fa, "anod")
    fa_btn = revolve("fa_button", [(0.010, 0.0), (0.010, 0.0042), (0.011, 0.0052), (0.021, 0.0052), (0.021, 0.0)],
                     28, "Y", closed=False)
    transform(fa_btn, Matrix.Translation((0.0128, 0, -0.0095)) @ Matrix.Rotation(math.radians(-8), 4, "Z"))
    add(fa_btn, "steel")
    deflector = prism_x("deflector", fillet([(0.060, -0.020), (0.080, -0.020), (0.078, -0.012), (0.066, -0.004),
                                             (0.060, -0.005)], [0.001, 0.003, 0.003, 0.002, 0.001]), 0.0100, 0.0178)
    bevel(deflector, 0.0012, 3, 30)
    add(deflector, "anod")

    # dust cover (closed) with stiffening bead and hinge rod
    cover = prism_x("dust_cover", fillet([(0.0792, -0.0300), (0.1393, -0.0300), (0.1393, -0.0130), (0.0792, -0.0130)],
                                         0.0012), 0.0104, 0.0113)
    bevel(cover, 0.0003, 1, 30)
    add(cover, "steel")
    bead = prism_x("cover_bead", stadium(0.109, -0.0215, 0.050, 0.0042), 0.0110, 0.0118)
    bevel(bead, 0.0004, 2, 30)
    add(bead, "steel")
    detent = prism_x("cover_detent", circle(0.0855, -0.0255, 0.002, 16), 0.0110, 0.0119)
    bevel(detent, 0.0003, 1, 30)
    add(detent, "steel")
    hinge = revolve("cover_hinge", [(0.074, 0.0), (0.074, 0.0011), (0.146, 0.0011), (0.146, 0.0)], 12, "Y",
                    (0.0118, -0.0318), closed=False)
    add(hinge, "steel")

    # charging handle (rear, under the rail) with latch
    ch_plan = fillet([(-0.0062, 0.021), (0.0062, 0.021), (0.0062, 0.002), (0.0215, 0.000), (0.0225, -0.006),
                      (0.0185, -0.010), (-0.0185, -0.010), (-0.0225, -0.006), (-0.0215, 0.000), (-0.0062, 0.002)],
                     [0, 0, 0.002, 0.002, 0.003, 0.003, 0.003, 0.003, 0.002, 0.002])
    ch = prism_z("charging_handle", ch_plan, RT - 0.0085, RT - 0.0018)
    boolean(ch, [prism_z("ch_grip", stadium(0.0, -0.0075, 0.03, 0.0018), RT - 0.003, RT)])
    bevel(ch, 0.0007, 2, 35)
    add(ch, "anod")

    # --- lower receiver ---
    lower_prof = fillet([(-0.006, -0.036), (0.196, -0.036), (0.199, -0.040), (0.199, -0.052), (0.193, -0.057),
                         (0.120, -0.057), (0.112, -0.056), (0.052, -0.056), (0.030, -0.0585), (0.012, -0.057),
                         (-0.002, -0.048), (-0.007, -0.040)],
                        [0.001, 0.001, 0.002, 0.002, 0.002, 0.002, 0.002, 0.002, 0.004, 0.006, 0.006, 0.002])
    lower = prism_x("lower", lower_prof, -0.0117, 0.0117)
    lower_cuts = [prism_x("pocket_l", fillet([(0.130, -0.052), (0.186, -0.052), (0.186, -0.040), (0.130, -0.040)],
                                             0.002), -0.02, -0.0110)]
    boolean(lower, lower_cuts)
    bevel(lower, 0.0008, 2, 35)
    add(lower, "anod")
    magwell = prism_x("magwell", fillet([(0.117, -0.045), (0.197, -0.045), (0.197, -0.083), (0.190, -0.0915),
                                         (0.123, -0.0895), (0.117, -0.082)], [0.002, 0.002, 0.004, 0.002, 0.003, 0.004]),
                      -0.0152, 0.0152)
    boolean(magwell, [prism_z("magwell_hole", rrect(0, 0.1555, 0.0238, 0.0665, 0.004), -0.12, -0.06)])
    bevel(magwell, 0.0012, 3, 35)
    add(magwell, "anod")
    # mag release fence (right) and button
    fence = prism_x("fence", fillet([(0.112, -0.050), (0.136, -0.050), (0.136, -0.056), (0.112, -0.056)], 0.002),
                    0.0117, 0.0148)
    boolean(fence, [prism_x("fence_cut", circle(0.124, -0.050, 0.0058, 24), 0.0125, 0.02)])
    bevel(fence, 0.0008, 2, 35)
    add(fence, "anod")
    rel = revolve("mag_release", [(0.0110, 0.0), (0.0110, 0.0045), (0.0146, 0.0045), (0.0152, 0.0038),
                                  (0.0152, 0.0)], 28, "X", (0.124, -0.050), closed=False)
    add(rel, "steel")
    # buffer tower ring
    tower = revolve("tower", [(-0.010, 0.0), (-0.010, 0.0162), (-0.008, 0.0178), (0.004, 0.0178), (0.004, 0.0)],
                    40, "Y", (0, B), closed=False)
    add(tower, "anod")
    # trigger guard
    tg_path = [(0.117, -0.056), (0.117, -0.0715), (0.111, -0.0775), (0.058, -0.0775), (0.050, -0.0700),
               (0.050, -0.0575)]
    inner = [(0.1135, -0.0575), (0.1135, -0.0702), (0.1095, -0.0740), (0.0595, -0.0740), (0.0535, -0.0690),
             (0.0535, -0.0575)]
    tg = prism_x("trigger_guard", fillet(tg_path + inner[::-1], [0, 0.001, 0.005, 0.005, 0.004, 0,
                                                                   0, 0.003, 0.003, 0.003, 0.001, 0]), -0.0058, 0.0058)
    bevel(tg, 0.0011, 3, 35)
    add(tg, "anod")
    # trigger
    trig = prism_x("trigger", fillet([(0.0905, -0.052), (0.0975, -0.052), (0.0985, -0.0585), (0.0995, -0.0650),
                                      (0.0975, -0.0712), (0.0935, -0.0745), (0.0915, -0.0738), (0.0945, -0.0700),
                                      (0.0955, -0.0645), (0.0940, -0.0585), (0.0905, -0.0555)],
                                     [0.001, 0.001, 0.003, 0.004, 0.003, 0.001, 0.001, 0.003, 0.004, 0.003, 0.001]),
                   -0.0034, 0.0034)
    bevel(trig, 0.0007, 2, 35)
    add(trig, "steel")
    # pins
    for (py, pz, r) in ((0.007, -0.043, 0.0036), (0.190, -0.041, 0.0036), (0.083, -0.050, 0.0024),
                        (0.104, -0.050, 0.0024)):
        for side in (-1, 1):
            x0 = side * 0.0117
            pin = revolve("pin", [(x0, 0.0), (x0, r), (x0 + side * 0.0004, r), (x0 + side * 0.0009, r * 0.7),
                                  (x0 + side * 0.0009, 0.0)], 20, "X", (py, pz), closed=False)
            add(pin, "steel")
    # selector (left)
    sel = revolve("selector", [(-0.0117, 0.0), (-0.0117, 0.0062), (-0.0128, 0.0062), (-0.0133, 0.0056),
                               (-0.0133, 0.0)], 28, "X", (0.051, -0.046), closed=False)
    add(sel, "steel")
    lever = prism_x("selector_lever", fillet([(0.049, -0.0435), (0.072, -0.0450), (0.073, -0.0490), (0.049, -0.0485)],
                                             [0.001, 0.002, 0.002, 0.001]), -0.0142, -0.0128)
    bevel(lever, 0.0004, 2, 35)
    add(lever, "steel")
    # bolt catch (left)
    bc = prism_x("bolt_catch", fillet([(0.149, -0.036), (0.171, -0.036), (0.172, -0.047), (0.165, -0.054),
                                       (0.158, -0.052), (0.156, -0.044), (0.149, -0.043)],
                                      [0.001, 0.002, 0.003, 0.003, 0.002, 0.002, 0.001]), -0.0135, -0.0112)
    boolean(bc, [prism_x("bc_rib", rrect(0.165, -0.048 + dz, 0.0012, 0.008, 0.0004), -0.02, -0.0131)
                 for dz in (-0.0025, 0.0, 0.0025)])
    bevel(bc, 0.0005, 2, 35)
    add(bc, "steel")

    # pistol grip
    grip_prof = fillet([(0.068, -0.0565), (0.066, -0.074), (0.061, -0.083), (0.0615, -0.090), (0.058, -0.098),
                        (0.047, -0.143), (0.044, -0.151), (0.019, -0.1535), (0.015, -0.148), (0.022, -0.104),
                        (0.026, -0.075), (0.017, -0.060), (0.012, -0.0565)],
                       [0.008, 0.008, 0.01, 0.007, 0.012, 0.007, 0.007, 0.007, 0.007, 0.03, 0.014, 0.009, 0.008], 5)
    grip = rounded_prism_x("grip", grip_prof, -0.0150, 0.0150, 0.0068, 6)
    add(grip, "poly_fde")
    grip_cap = prism_x("grip_cap", fillet([(0.0195, -0.152), (0.0455, -0.1495), (0.0455, -0.1545), (0.0195, -0.157)],
                                          0.0015), -0.0135, 0.0135)
    bevel(grip_cap, 0.0025, 3, 35)
    add(grip_cap, "poly_black")

    # --- buffer tube, castle nut, end plate ---
    tube = revolve("buffer_tube", [(-0.008, 0.0), (-0.008, 0.0147), (-0.176, 0.0147), (-0.178, 0.0135),
                                   (-0.178, 0.0)], 40, "Y", (0, B), closed=False)
    add(tube, "anod")
    plate = revolve("end_plate", [(-0.010, 0.0), (-0.010, 0.0185), (-0.0125, 0.0185), (-0.0125, 0.0)], 40, "Y",
                    (0, B), closed=False)
    add(plate, "anod")
    nut = revolve("castle_nut", [(-0.0125, 0.0), (-0.0125, 0.0172), (-0.0128, 0.0178), (-0.0212, 0.0178),
                                 (-0.0215, 0.0170), (-0.0215, 0.0)], 40, "Y", (0, B), closed=False)
    nut_cuts = []
    for k in range(3):
        a = math.radians(30 + 120 * k)
        c = box("notch", (0, -0.017, 0), (0.0045, 0.012, 0.01))
        transform(c, Matrix.Translation((0, 0, B)) @ Matrix.Rotation(a, 4, "Y") @ Matrix.Translation((0, 0, 0.019)))
        nut_cuts.append(c)
    boolean(nut, nut_cuts)
    bevel(nut, 0.0004, 1, 35)
    add(nut, "steel")
    # end plate sling loop (left)
    loop = torus("plate_loop", (-0.0205, -0.0112, B - 0.004), 0.0062, 0.0013, (1, 0, 0), 28, 10)
    transform(loop, Matrix.Translation((-0.0205, -0.0112, B - 0.004)) @ Matrix.Rotation(0.5, 4, "Y") @
              Matrix.Translation((0.0205, 0.0112, -(B - 0.004))))
    add(loop, "steel")

    # --- collapsible stock ---
    st_prof = fillet([(-0.062, B + 0.0175), (-0.090, B + 0.0205), (-0.172, B + 0.0255), (-0.180, B + 0.023),
                      (-0.181, -0.118), (-0.174, -0.123), (-0.150, -0.112), (-0.098, -0.062), (-0.072, B - 0.024),
                      (-0.062, B - 0.0215)],
                     [0.003, 0.02, 0.006, 0.004, 0.004, 0.004, 0.02, 0.02, 0.006, 0.003], 5)
    stock = prism_x("stock", st_prof, -0.0185, 0.0185)
    hole = fillet([(-0.164, -0.050), (-0.164, -0.102), (-0.150, -0.098), (-0.106, -0.058), (-0.114, -0.050)],
                  [0.008, 0.006, 0.01, 0.006, 0.006], 4)
    st_cuts = [prism_x("stock_hole", hole, -0.03, 0.03),
               prism_y("tube_hole", circle(0.0, B, 0.0153, 40), -0.172, -0.04)]
    # side relief panels (inset)
    for side in (-1, 1):
        x0, x1 = (0.0165, 0.03) if side > 0 else (-0.03, -0.0165)
        st_cuts.append(prism_x("stock_panel", fillet([(-0.160, -0.024), (-0.100, -0.026), (-0.090, -0.036),
                                                       (-0.160, -0.036)], 0.003), x0, x1))
    boolean(stock, st_cuts)
    bevel(stock, 0.003, 3, 35, clamp=True)
    add(stock, "poly_fde")
    pad = prism_x("butt_pad", fillet([(-0.1795, B + 0.0245), (-0.1875, B + 0.0245),
                          (-0.1885, -0.123), (-0.1795, -0.121)], [0.001, 0.005, 0.005,                           0.001], 4), -0.0205, 0.0205)
    pad_cuts = [prism_x("pad_groove", rrect(-0.1885, z, 0.003, 0.0016, 0.0006), -0.03, 0.03)
                for z in np.linspace(B + 0.012, -0.112, 13)]
    boolean(pad, pad_cuts)
    bevel(pad, 0.001, 2, 35, clamp=True)
    add(pad, "rubber")
    lever_s = prism_x("stock_lever", fillet([(-0.064, B - 0.022), (-0.098, B - 0.030), (-0.101, B - 0.036),
                                             (-0.096, B - 0.038), (-0.066, B - 0.029)], 0.002), -0.006, 0.006)
    bevel(lever_s, 0.0012, 2, 35)
    add(lever_s, "poly_black")
    swivel = torus("stock_swivel", (0.0, -0.168, -0.124), 0.0085, 0.0016, (1, 0, 0), 28, 10, arc=math.pi * 1.25)
    transform(swivel, Matrix.Translation((0, -0.168, -0.124)) @ Matrix.Rotation(math.radians(-150), 4, "X") @
              Matrix.Translation((0, 0.168, 0.124)))
    add(swivel, "steel")

    # --- free-float M-LOK handguard ---
    def octo(hw, hh, c, zc):
        return fillet([(hw - c, zc - hh), (hw, zc - hh + c), (hw, zc + hh - c), (hw - c, zc + hh), (-hw + c, zc + hh),
                       (-hw, zc + hh - c), (-hw, zc - hh + c), (-hw + c, zc - hh)], 0.0035, 4)
    hg0, hg1 = 0.207, 0.505
    outer = octo(0.0235, 0.0245, 0.0105, B)
    inner = octo(0.0210, 0.0220, 0.0095, B)
    rings = []
    for y in (hg0, hg1):
        rings.append([(x, y, z) for x, z in outer])
    hg = loft("handguard", [[Vector(v) for v in rings[0]], [Vector(v) for v in rings[1]]], cap=False)
    hgi = loft("handguard_in", [[Vector((x, hg0, z)) for x, z in inner], [Vector((x, hg1, z)) for x, z in inner]],
               cap=False)
    # end faces joining outer and inner loops
    n = len(outer)
    verts = [(x, hg0, z) for x, z in outer] + [(x, hg0, z) for x, z in inner] + \
            [(x, hg1, z) for x, z in outer] + [(x, hg1, z) for x, z in inner]
    faces = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    faces += [(2 * n + i, 2 * n + n + i, 2 * n + n + (i + 1) % n, 2 * n + (i + 1) % n) for i in range(n)]
    ends = mesh_object("hg_ends", verts, faces, recalc=False)
    join_into(hg, [hgi, ends])
    bm = bmesh.new()
    bm.from_mesh(hg.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(hg.data)
    bm.free()
    hg_cuts = []
    for yc in (0.252, 0.292, 0.332, 0.372, 0.412, 0.452):
        for ang in (0, 180, 90, 45, 135):
            # 32 x 7.4 mm M-LOK slot cut through the wall; +Y rotation turns +X toward -Z
            c = prism_x("mlok", stadium(yc, 0.0, 0.032, 0.0074), 0.015, 0.03)
            transform(c, Matrix.Translation((0, 0, B)) @ Matrix.Rotation(math.radians(ang), 4, "Y"))
            hg_cuts.append(c)
    boolean(hg, hg_cuts)
    bevel(hg, 0.0008, 2, 35)
    add(hg, "anod_hg")
    top_rail = prism_y("hg_rail", mirror_half(rail_half(RT, B + 0.022)), hg0 + 0.001, hg1 - 0.002)
    boolean(top_rail, rail_slots(hg0 + 0.004, hg1 - 0.004, RT))
    bevel(top_rail, 0.0006, 2, 35)
    add(top_rail, "anod_hg")
    # QD socket + sling swivel, front left
    qd = revolve("qd_socket", [(-0.0215, 0.0), (-0.0215, 0.0062), (-0.0268, 0.0062), (-0.0272, 0.0056),
                               (-0.0272, 0.0)], 28, "X", (0.488, B - 0.004), closed=False)
    boolean(qd, [revolve("qd_hole", [(-0.03, 0.0), (-0.03, 0.0026), (-0.024, 0.0026), (-0.024, 0.0)], 20, "X",
                         (0.488, B - 0.004), closed=False)])
    add(qd, "steel")

    # --- barrel and A2 flash hider ---
    barrel = revolve("barrel", [(0.180, 0.0), (0.180, 0.0105), (0.520, 0.0105), (0.523, 0.0094), (0.600, 0.0094),
                                (0.601, 0.0080), (0.606, 0.0080), (0.606, 0.0)], 40, "Y", (0, B), closed=False)
    bevel(barrel, 0.0004, 1, 30)
    add(barrel, "steel")
    washer = revolve("crush_washer", [(0.6005, 0.0), (0.6005, 0.0108), (0.6045, 0.0108), (0.6045, 0.0)], 40, "Y",
                     (0, B), closed=False)
    add(washer, "steel")
    hider = revolve("flash_hider", [(0.6045, 0.0037), (0.6045, 0.0098), (0.6065, 0.0111), (0.6475, 0.0111),
                                    (0.6500, 0.0098), (0.6500, 0.0072), (0.6460, 0.0062), (0.6460, 0.0037)], 40, "Y",
                    (0, B), closed=True)
    hider_cuts = []
    for a in (0, 60, -60, 120, -120):
        c = box("fh_slot", (0, 0.629, 0.010), (0.0024, 0.026, 0.012))
        bm_c = c
        transform(c, Matrix.Translation((0, 0, B)) @ Matrix.Rotation(math.radians(a), 4, "Y"))
        hider_cuts.append(c)
    boolean(hider, hider_cuts)
    bevel(hider, 0.0004, 1, 30)
    add(hider, "steel")
    bore = revolve("bore", [(0.640, 0.0), (0.640, 0.0034), (0.651, 0.0034), (0.651, 0.0)], 20, "Y", (0, B), closed=False)
    add(bore, "rubber")

    # --- folded back-up iron sights ---
    for (y0, y1, name) in ((0.024, 0.050, "rear_buis"), (0.468, 0.497, "front_buis")):
        base = prism_y(name, mirror_half([(0.0, RT - 0.0035), (0.0108, RT - 0.0035), (0.0108, RT + 0.0045),
                                          (0.0085, RT + 0.0085), (0.0, RT + 0.0085)]), y0, y1)
        boolean(base, [box("buis_slot", (0, (y0 + y1) / 2, RT + 0.009), (0.0125, y1 - y0 - 0.006, 0.004))])
        bevel(base, 0.0008, 2, 35)
        add(base, "anod")
        leaf = prism_x(name + "_leaf", fillet([(y0 + 0.003, RT + 0.0068), (y1 - 0.002, RT + 0.0068),
                                               (y1 - 0.002, RT + 0.0085), (y0 + 0.003, RT + 0.0085)], 0.0006),
                       -0.0058, 0.0058)
        bevel(leaf, 0.0003, 1, 35)
        add(leaf, "steel")
        knob = revolve(name + "_knob", [(0.0108, 0.0), (0.0108, 0.0035), (0.0142, 0.0035), (0.0145, 0.003),
                                        (0.0145, 0.0)], 20, "X", ((y0 + y1) / 2, RT - 0.0003), closed=False)
        add(knob, "steel")

    # --- compact red dot on a riser ---
    oy0, oy1 = 0.074, 0.120
    tube_o = revolve("optic_tube", [(oy0, 0.0118), (oy0, 0.0146), (oy0 + 0.003, 0.0150), (oy1 - 0.006, 0.0150),
                                    (oy1 - 0.004, 0.0160), (oy1, 0.0160), (oy1, 0.0124), (oy1 - 0.004, 0.0118)],
                     48, "Y", (0, SIGHT_Z), closed=True)
    bevel(tube_o, 0.0005, 2, 30)
    add(tube_o, "optic")
    body = prism_y("optic_body", mirror_half(fillet([(0.0, SIGHT_Z - 0.019), (0.0115, SIGHT_Z - 0.019),
                                                    (0.0125, SIGHT_Z - 0.009), (0.0, SIGHT_Z - 0.009)],
                                                   [0, 0.002, 0.003, 0])), oy0 + 0.006, oy1 - 0.009)
    bevel(body, 0.0012, 3, 35)
    add(body, "optic")
    for (pos, axis, r) in (((0, 0.094, SIGHT_Z + 0.0135), "Z", 0.0074), ((0.0135, 0.094, SIGHT_Z), "X", 0.0074),
                           ((-0.0135, 0.090, SIGHT_Z - 0.001), "-X", 0.0086)):
        h = 0.0068
        prof = [(0.0, 0.0), (0.0, r), (h - 0.0012, r), (h, r - 0.0012), (h, 0.0)]
        t = revolve("turret", prof, 36, "Z", (0, 0), closed=False)
        if axis == "X":
            transform(t, Matrix.Rotation(math.pi / 2, 4, "Y"))
        elif axis == "-X":
            transform(t, Matrix.Rotation(-math.pi / 2, 4, "Y"))
        transform(t, Matrix.Translation(pos))
        if axis == "-X":
            knurl = []
            for k in range(18):
                c = box("knurl", (0, 0, 0), (0.008, 0.0011, 0.0011))
                transform(c, Matrix.Translation(pos) @ Matrix.Rotation(2 * math.pi * k / 18, 4, "X") @
                          Matrix.Translation((-0.005, 0, r)))
                knurl.append(c)
            boolean(t, knurl)
        bevel(t, 0.0004, 1, 30)
        add(t, "optic")
    riser = prism_x("riser", fillet([(0.070, RT - 0.004), (0.123, RT - 0.004), (0.121, RT + 0.010),
                                     (0.114, SIGHT_Z - 0.017), (0.080, SIGHT_Z - 0.017), (0.072, RT + 0.010)],
                                    [0.001, 0.001, 0.008, 0.002, 0.002, 0.008]), -0.0118, 0.0118)
    boolean(riser, [prism_x("riser_win", fillet([(0.082, RT + 0.012), (0.111, RT + 0.012), (0.108, RT + 0.030),
                                                 (0.085, RT + 0.030)], 0.004), -0.03, 0.03),
                    box("riser_rail", (0, 0.0965, RT - 0.004), (0.0214, 0.06, 0.0092))])
    bevel(riser, 0.0009, 2, 35)
    add(riser, "optic")
    clamp_lever = prism_x("qd_lever", fillet([(0.080, RT - 0.001), (0.118, RT + 0.000), (0.119, RT + 0.006),
                                              (0.084, RT + 0.006)], 0.002), 0.0118, 0.0136)
    bevel(clamp_lever, 0.0005, 2, 35)
    add(clamp_lever, "steel")

    # --- curved polymer STANAG magazine ---
    R = 0.95
    top = Vector((0.0, 0.1555, -0.062))
    center = top + Vector((0, R, 0))
    rings = []
    L = 0.166
    steps = 56
    for i in range(steps + 1):
        s = L * i / steps
        th = s / R
        pos = Vector((0, center.y - R * math.cos(th), top.z - R * math.sin(th)))
        tangent = Vector((0, math.sin(th), -math.cos(th)))
        fwd = Vector((0, math.cos(th), math.sin(th)))
        w, d = 0.0232, 0.0645
        groove = 0.0
        for g in (0.048, 0.056, 0.064):
            groove = max(groove, math.exp(-((s - g) / 0.0016) ** 2))
        w -= 0.0012 * groove
        if s > L - 0.016:  # floor plate flare
            k = min(1.0, (s - (L - 0.016)) / 0.004)
            w += 0.0042 * k
            d += 0.0055 * k
        section = rrect(0, 0, w, d, 0.0042, 4)
        rings.append([pos + Vector((sx, 0, 0)) + fwd * sy for sx, sy in section])
    mag = loft("magazine", rings)
    bevel(mag, 0.0016, 3, 35)
    add(mag, "poly_fde")

    muzzle = Vector((0.0, 0.650, B))
    return parts, muzzle


# ----------------------------------------------------------------------------------------------
# Preview rendering
# ----------------------------------------------------------------------------------------------

def setup_world(strength=1.0):
    scene = bpy.context.scene
    world = bpy.data.worlds.new("preview")
    world.use_nodes = True
    nodes = world.node_tree.nodes
    env = nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(str(ROOT / "public" / "assets" / "materials" / "sunset.hdr"), check_existing=True)
    world.node_tree.links.new(env.outputs[0], nodes["Background"].inputs[0])
    nodes["Background"].inputs[1].default_value = strength
    scene.world = world
    if not any(o.type == "LIGHT" for o in scene.objects):
        sun = bpy.data.lights.new("preview_sun", "SUN")
        sun.energy = 2.2
        sun.color = (1.0, 0.88, 0.7)
        so = link(bpy.data.objects.new("preview_sun", sun))
        so.rotation_euler = (math.radians(50), math.radians(-20), math.radians(-60))


def render_view(path, location, target=None, lens=None, ortho=None, res=(1280, 720), fov_v=None, engine="EEVEE",
                rotation=None):
    scene = bpy.context.scene
    cam_data = bpy.data.cameras.new("preview_cam")
    cam_data.clip_start = 0.005
    cam = link(bpy.data.objects.new("preview_cam", cam_data))
    cam.location = location
    if rotation is not None:
        cam.rotation_euler = rotation
    else:
        direction = Vector(target) - Vector(location)
        cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    if ortho:
        cam_data.type = "ORTHO"
        cam_data.ortho_scale = ortho
    elif fov_v:
        cam_data.sensor_fit = "VERTICAL"
        cam_data.angle = math.radians(fov_v)
    else:
        cam_data.lens = lens or 50
    scene.camera = cam
    scene.render.engine = "BLENDER_EEVEE_NEXT" if engine == "EEVEE" else "CYCLES"
    if engine != "EEVEE":
        scene.cycles.samples = 64
        scene.cycles.use_denoising = True
    scene.render.resolution_x, scene.render.resolution_y = res
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam)


def preview_set(prefix, root, kind):
    """Side, three-quarter and in-game (hip / ADS) camera previews. root is the viewmodel root object."""
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    setup_world()
    length = 0.9 if kind == "rifle" else 0.42
    cy = 0.23 if kind == "rifle" else 0.16
    render_view(PREVIEW_DIR / f"{prefix}-side.png", (0.9, cy, 0.0), (0, cy, -0.04 if kind == "rifle" else -0.03),
                ortho=length)
    render_view(PREVIEW_DIR / f"{prefix}-left.png", (-0.9, cy, 0.0), (0, cy, -0.04 if kind == "rifle" else -0.03),
                ortho=length)
    render_view(PREVIEW_DIR / f"{prefix}-34.png", (0.42, -0.25, 0.22), (0, cy, -0.05), lens=35)
    # game camera: Blender camera at origin looking +Y, viewmodel placed like updateCamera() does
    for label in ("hip", "ads"):
        x, y, z, yaw = GAME_OFFSETS[kind][label]
        root.location = (x, -z, y)  # three.js (x, y, z) -> Blender (x, -z, y)
        root.rotation_euler = (0, 0, yaw)
        bpy.context.view_layer.update()
        render_view(PREVIEW_DIR / f"{prefix}-{label}.png", (0, 0, 0), rotation=(math.pi / 2, 0, 0), fov_v=59.7,
                    res=(1280, 720))
    root.location = (0, 0, 0)
    root.rotation_euler = (0, 0, 0)


# three.js viewmodel root offsets (x, y, z, yaw) relative to the camera; keep in sync with src/models.js
GAME_OFFSETS = {
    "rifle": {"hip": (0.12, -0.14, -0.20, 0.03), "ads": (0.0, -0.058, -0.07, 0.0)},
    "pistol": {"hip": (0.12, -0.13, -0.22, 0.06), "ads": (0.0, -0.018, -0.20, 0.0)},
}


# ----------------------------------------------------------------------------------------------
# Gloved hands and field-jacket sleeves
# ----------------------------------------------------------------------------------------------

MH = ROOT / "art" / "sources" / "makehuman"
_MH = {}
FINGER_BONES = {f: [f"finger{f}-{j}" for j in (1, 2, 3)] for f in range(1, 6)}
ARM_BONES = (["clavicle", "shoulder01", "upperarm01", "upperarm02", "lowerarm01", "lowerarm02", "wrist"] +
             [f"metacarpal{i}" for i in range(1, 5)] + [b for f in range(1, 6) for b in FINGER_BONES[f]])
LIMB = set(ARM_BONES[2:])


def mh_source():
    """MakeHuman 1.1 CC0 base mesh + default skeleton (fetched by art/fetch_character_sources.py)."""
    if _MH:
        return _MH
    if not (MH / "base.obj").exists():
        raise SystemExit("MakeHuman sources missing: run  py -3.11 art/fetch_character_sources.py")
    verts, faces, group = [], [], None
    for line in (MH / "base.obj").read_text().splitlines():
        if line.startswith("v "):
            verts.append(tuple(map(float, line.split()[1:4])))
        elif line.startswith("g "):
            group = line.split()[1]
        elif line.startswith("f ") and group == "body":
            faces.append([int(t.split("/")[0]) - 1 for t in line.split()[1:]])
    V = np.array(verts)
    used = sorted({i for f in faces for i in f})
    bottom = V[used, 1].min()
    scale = 1.80 / (V[used, 1].max() - bottom)
    P = np.stack([V[:, 0] * scale, -V[:, 2] * scale, (V[:, 1] - bottom) * scale], 1)  # not mirrored: .R stays a right hand
    sk = json.loads((MH / "default.mhskel").read_text())
    weights = json.loads((MH / "default_weights.mhw").read_text())["weights"]
    _MH.update(P=P, faces=faces, bones=sk["bones"], joints=sk["joints"], weights=weights)
    return _MH


def about(point, R):
    return Matrix.Translation(point) @ R.to_4x4() @ Matrix.Translation(-point)


def frame3(a, b):
    a = a.normalized()
    b = (b - a * b.dot(a)).normalized()
    return Matrix((a, b, a.cross(b))).transposed()


def rot(axis, deg):
    return Matrix.Rotation(math.radians(deg), 3, axis.normalized())


def signed_angle(a, b, axis):
    a = (a - axis * a.dot(axis)).normalized()
    b = (b - axis * b.dot(axis)).normalized()
    return math.atan2(axis.dot(a.cross(b)), a.dot(b))


class MHArm:
    """One MakeHuman arm (side +1 right / -1 left) skinned with our own linear blend skinning."""

    def __init__(self, side):
        src = mh_source()
        self.side = side
        sfx = ".R" if side > 0 else ".L"
        self.names = ARM_BONES
        bones = src["bones"]
        P = src["P"]

        def joint(name):
            return Vector(P[src["joints"][name]].mean(0))
        self.head = {n: joint(bones[n + sfx]["head"]) for n in ARM_BONES}
        self.tail = {n: joint(bones[n + sfx]["tail"]) for n in ARM_BONES}
        self.parent = {}
        for n in ARM_BONES:
            p = bones[n + sfx]["parent"]
            self.parent[n] = p[:-2] if p and p.endswith(sfx) and p[:-2] in ARM_BONES else None
        col = {n: i for i, n in enumerate(ARM_BONES)}
        W = np.zeros((len(P), len(ARM_BONES)))
        other = np.zeros(len(P))
        for bone, entries in src["weights"].items():
            c = col.get(bone[:-2]) if bone.endswith(sfx) else None
            for vi, val in entries:
                if c is None:
                    other[vi] += val
                else:
                    W[vi, c] += val
        limb = W[:, [col[n] for n in LIMB]].sum(1)
        keep_faces = [f for f in src["faces"] if all(limb[i] > 0.55 for i in f)]
        used = sorted({i for f in keep_faces for i in f})
        lookup = {v: k for k, v in enumerate(used)}
        self.rest = P[used].copy()
        self.faces = [tuple(lookup[i] for i in f) for f in keep_faces]
        W = W[used]
        W[:, col["shoulder01"]] += other[used]
        # keep the 4 strongest influences
        order = np.argsort(-W, 1)
        mask = np.zeros_like(W, bool)
        np.put_along_axis(mask, order[:, :4], True, 1)
        W = np.where(mask, W, 0.0)
        self.W = W / W.sum(1, keepdims=True)
        # rest frames
        self.Wr = self.head["wrist"].copy()
        self.Yr = (self.head["finger3-1"] - self.Wr).normalized()
        lateral = self.head["finger2-1"] - self.head["finger5-1"]
        Z = lateral.cross(self.Yr).normalized()
        mcp = sum((self.head[f"finger{f}-1"] for f in (2, 3, 4, 5)), Vector()) / 4
        if (self.tail["finger1-3"] - mcp).dot(Z) > 0:
            Z = -Z
        self.Zr = (Z - self.Yr * Z.dot(self.Yr)).normalized()
        self.Xr = self.Yr.cross(self.Zr)
        self.normals = self._normals(self.rest)
        self.flex = {f: [0.0, 0.0, 0.0] for f in range(2, 6)}
        self.splay = {2: 0.0, 3: 0.0, 4: 0.0, 5: 0.0}
        self.cup = 0.0
        self.thumb = dict(roll=0.0, flex0=0.0, swing=0.0, flex=[0.0, 0.0])
        self.X = {n: Matrix.Identity(4) for n in ARM_BONES}

    def _normals(self, pts):
        me = bpy.data.meshes.new("tmp")
        me.from_pydata(pts.tolist(), [], self.faces)
        me.update()
        n = np.array([v.normal[:] for v in me.vertices])
        bpy.data.meshes.remove(me)
        return n

    # --- posing ----------------------------------------------------------------------------
    def hand_rotation(self, direction, back):
        Yt = Vector(direction).normalized()
        Zt = Vector(back)
        Zt = (Zt - Yt * Zt.dot(Yt)).normalized()
        return Matrix((Yt.cross(Zt), Yt, Zt)).transposed() @ Matrix((self.Xr, self.Yr, self.Zr))

    def pose(self, shoulder, wrist, direction, back, pole):
        h, t = self.head, self.tail
        Sr, Er, Wr = h["upperarm01"], h["lowerarm01"], self.Wr
        a, b = (Er - Sr).length, (Wr - Er).length
        S, Wt = Vector(shoulder), Vector(wrist)
        d = Wt - S
        if d.length > (a + b) * 0.985:
            S = Wt - d.normalized() * (a + b) * 0.985
            d = Wt - S
        dist = d.length
        u = d.normalized()
        x = (a * a - b * b + dist * dist) / (2 * dist)
        hh = math.sqrt(max(a * a - x * x, 0.0))
        p = Vector(pole) - u * Vector(pole).dot(u)
        p.normalize()
        E = S + u * x + p * hh
        ut, ft = (E - S).normalized(), (Wt - E).normalized()
        nt = ut.cross(ft).normalized()
        ur, fr = (Er - Sr).normalized(), (Wr - Er).normalized()
        anterior = Vector((0, -1, 0))
        nr = ur.cross(anterior - ur * anterior.dot(ur)).normalized()
        R_up = frame3(ut, nt) @ frame3(ur, nr).transposed()
        R_f0 = frame3(ft, nt) @ frame3(fr, nr).transposed()
        R_hand = self.hand_rotation(direction, back)
        Zt = R_hand @ self.Zr
        phi = signed_angle(R_f0 @ self.Zr, Zt, ft)
        X = {}
        up = Matrix.Translation(S) @ R_up.to_4x4() @ Matrix.Translation(-Sr)
        for n in ("clavicle", "shoulder01", "upperarm01", "upperarm02"):
            X[n] = up
        X["lowerarm01"] = Matrix.Translation(E) @ (Matrix.Rotation(phi * 0.3, 3, ft) @ R_f0).to_4x4() @ \
            Matrix.Translation(-Er)
        X["lowerarm02"] = Matrix.Translation(E) @ (Matrix.Rotation(phi * 0.75, 3, ft) @ R_f0).to_4x4() @ \
            Matrix.Translation(-Er)
        X["wrist"] = Matrix.Translation(Wt) @ R_hand.to_4x4() @ Matrix.Translation(-Wr)
        for i, cup in ((1, 0.0), (2, 0.0), (3, 0.45), (4, 1.0)):
            m = f"metacarpal{i}"
            dm = (t[m] - h[m]).normalized()
            X[m] = X["wrist"] @ about(h[m], rot(self.Zr.cross(dm), self.cup * cup * 12))
        for f in range(2, 6):
            X.update(self._finger_chain(f, X[f"metacarpal{f - 1}"], self.flex[f], self.splay[f]))
        X.update(self._thumb_chain(X["wrist"]))
        self.X = X
        self.elbow = E
        return X

    def _finger_chain(self, f, parent, flex, splay):
        out = {}
        for j, name in enumerate(FINGER_BONES[f]):
            hd = self.head[name]
            d = (self.tail[name] - hd).normalized()
            R = rot(self.Zr.cross(d), flex[j])
            if j == 0 and splay:
                R = R @ rot(self.Zr, splay * self.side)
            parent = parent @ about(hd, R)
            out[name] = parent
        return out

    def _thumb_chain(self, parent):
        t = self.thumb
        out = {}
        palm = (self.Xr * 0.55 - self.Zr * 0.85).normalized()
        for j, name in enumerate(FINGER_BONES[1]):
            hd = self.head[name]
            d = (self.tail[name] - hd).normalized()
            if j == 0:
                R = rot(d.cross(palm), t["flex0"]) @ rot(self.Zr, t["swing"] * self.side) @ rot(d, t["roll"] * self.side)
            else:
                R = rot(d.cross(palm), t["flex"][j - 1])
            parent = parent @ about(hd, R)
            out[name] = parent
        return out

    def joints_posed(self, name):
        X = self.X[name]
        return X @ self.head[name], X @ self.tail[name]

    def skin(self, pts, W, X=None):
        X = X or self.X
        M = np.array([np.array(X[n]) for n in ARM_BONES])  # (B,4,4)
        hom = np.concatenate([pts, np.ones((len(pts), 1))], 1)
        per = np.einsum("bij,vj->vbi", M[:, :3, :], hom)  # (V,B,3)
        return np.einsum("vb,vbi->vi", W, per)

    # --- grasping ----------------------------------------------------------------------------
    def curl(self, f, bvh, pts, W, limits=(95, 100, 80), clearance=0.0006, step=2):
        """Flex each joint of finger f until its (gloved) vertices touch the BVH surface."""
        cols = [ARM_BONES.index(n) for n in FINGER_BONES[f]]
        sel = np.where(W[:, cols].sum(1) > 0.35)[0]
        sp, sw = pts[sel], W[sel]
        flex = list(self.flex[f])
        base = self.X[f"metacarpal{f - 1}"]
        def inside_mask(trial, jsel):
            X = dict(self.X)
            X.update(self._finger_chain(f, base, trial, self.splay[f]))
            posed = self.skin(sp[jsel], sw[jsel], X)
            return np.array([_inside(bvh, Vector(p), clearance) for p in posed], bool)

        for j in range(3):
            jsel = np.where(sw[:, cols[j:]].sum(1) > 0.5)[0]
            rest = [5.0] * (2 - j)  # later joints straight while this one closes
            # vertices already inside with this joint straight cannot be fixed by it (e.g. knuckle on the surface)
            jsel = jsel[~inside_mask(flex[:j] + [0.0] + rest, jsel)]
            if len(jsel) == 0:
                continue
            def hits(trial):
                return inside_mask(trial, jsel).any()
            ang = flex[j]
            # back off if the starting pose already penetrates, then close until contact
            while ang > 0 and hits(flex[:j] + [ang] + rest):
                ang -= step
            best = ang
            while ang <= limits[j]:
                if hits(flex[:j] + [ang] + rest):
                    break
                best = ang
                ang += step
            flex[j] = best
        self.flex[f] = flex
        self.X.update(self._finger_chain(f, base, flex, self.splay[f]))


def _inside(bvh, p, clearance):
    loc, normal, _, dist = bvh.find_nearest(p)
    if loc is None or dist > 0.03:
        return False
    return (p - loc).dot(normal) < clearance


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def seg_dist(P, a, b):
    a, b = np.array(a), np.array(b)
    ab = b - a
    u = np.clip(((P - a) @ ab) / max(ab @ ab, 1e-12), 0, 1)
    return np.linalg.norm(P - (a + u[:, None] * ab), axis=1)


GLOVE_ATTRS = ("palm", "pad", "strap", "tip")


def glove_and_sleeve(arm, seed=1):
    """Splits the rest-pose arm into a padded glove and a loose field-jacket sleeve (rest-pose geometry)."""
    rest, N, faces = arm.rest, arm.normals, arm.faces
    Wr, Yr, Zr = (np.array(v) for v in (arm.Wr, arm.Yr, arm.Zr))
    fr = np.array((arm.Wr - arm.head["lowerarm01"]).normalized())
    tw = (rest - Wr) @ fr  # signed distance along the forearm from the wrist joint
    back = N @ Zr
    # --- glove ---
    gf = [f for f in faces if np.mean(tw[list(f)]) > -0.075]
    gv = sorted({i for f in gf for i in f})
    gl = {v: k for k, v in enumerate(gv)}
    P, n, t, bk = rest[gv], N[gv], tw[gv], back[gv]
    mcp_a = np.array(arm.head["finger2-1"]) + Zr * 0.004
    mcp_b = np.array(arm.head["finger5-1"]) + Zr * 0.004
    knuckle = np.exp(-(seg_dist(P, mcp_a, mcp_b) / 0.011) ** 4) * smoothstep(0.25, 0.6, bk)
    prox = np.zeros(len(P))
    for f in range(2, 6):
        a, b = np.array(arm.head[f"finger{f}-1"]), np.array(arm.tail[f"finger{f}-1"])
        a2 = a + (b - a) * 0.35 + Zr * 0.003
        b2 = a + (b - a) * 0.75 + Zr * 0.003
        prox = np.maximum(prox, np.exp(-(seg_dist(P, a2, b2) / 0.0075) ** 4) * smoothstep(0.35, 0.7, bk))
    strap = smoothstep(-0.052, -0.048, t) * (1 - smoothstep(-0.026, -0.022, t))
    gauntlet = 1 - smoothstep(-0.03, 0.0, t)
    disp = 0.0011 + 0.0032 * gauntlet + 0.0019 * strap + 0.0032 * knuckle + 0.0021 * prox
    rng = np.random.default_rng(seed)
    disp += (rng.random(len(P)) - 0.5) * 0.00015
    GP = P + n * disp[:, None]
    palm = np.clip(smoothstep(-0.25, 0.1, -bk) * smoothstep(-0.015, 0.0, t), 0, 1)
    tips = np.zeros(len(P))
    # fingertip caps are leather all round
    for f in range(1, 6):
        tip_a = np.array(arm.head[f"finger{f}-3"])
        tip_b = np.array(arm.tail[f"finger{f}-3"])
        d = ((P - tip_a) @ (tip_b - tip_a)) / np.dot(tip_b - tip_a, tip_b - tip_a)
        near = seg_dist(P, tip_a, tip_b) < 0.02
        tips = np.maximum(tips, near * smoothstep(0.03, 0.32, d))
        palm = np.where(near & (d > 0.55), 1.0, palm)
    glove = dict(P=GP, W=arm.W[gv], faces=[tuple(gl[i] for i in f) for f in gf], palm=palm,
                 pad=np.clip(knuckle + prox, 0, 1), strap=strap, tip=tips)
    # --- sleeve ---
    sf = [f for f in faces if np.mean(tw[list(f)]) < -0.058]
    sv = sorted({i for f in sf for i in f})
    sl = {v: k for k, v in enumerate(sv)}
    P, n, t = rest[sv], N[sv], tw[sv]
    seed_v = Vector((seed * 3.7, seed * 1.3, 0.5))
    folds = np.array([noise.noise(Vector(p) * 38 + seed_v) for p in P])
    folds2 = np.array([noise.noise(Vector(p) * 95 + seed_v * 2) for p in P])
    s = -t  # distance up the arm from the wrist
    ang = np.arctan2(n @ np.cross(fr, Zr), n @ Zr)
    bunch = np.sin(s / 0.024 * 2 * np.pi + np.sin(ang) * 1.4 + folds * 2.5)
    bunch *= 0.5 + 0.5 * np.exp(-((s - 0.10) / 0.06) ** 2)
    loose = 0.010 + 0.006 * smoothstep(0.06, 0.16, s) + 0.004 * smoothstep(0.25, 0.4, s)
    disp = loose + 0.0042 * folds + 0.0016 * folds2 + 0.0024 * bunch
    disp *= 1 + 0.25 * np.clip(-(n @ Zr), 0, 1)  # cloth hangs away under the forearm
    SP = P + n * disp[:, None]
    sleeve_d = dict(P=SP, W=arm.W[sv], faces=[tuple(sl[i] for i in f) for f in sf], t=t)
    return glove, sleeve_d


def boundary_loop(faces, pick):
    """Ordered boundary loop whose vertices satisfy pick(index)."""
    edges = {}
    for f in faces:
        for a, b in zip(f, f[1:] + f[:1]):
            k = (min(a, b), max(a, b))
            edges[k] = edges.get(k, 0) + 1
    adj = {}
    for (a, b), c in edges.items():
        if c == 1 and pick(a) and pick(b):
            adj.setdefault(a, []).append(b)
            adj.setdefault(b, []).append(a)
    start = next(iter(adj))
    loop, prev, cur = [start], None, start
    while True:
        nxt = [v for v in adj[cur] if v != prev]
        if not nxt or nxt[0] == start:
            break
        prev, cur = cur, nxt[0]
        loop.append(cur)
    return loop


def rolled_cuff(points, center_axis, seed, name):
    """Rolled-up cuff tube following a closed loop of points."""
    n = len(points)
    pts = [Vector(p) for p in points]
    rings = []
    rnd = random.Random(seed)
    phase = rnd.random() * 6
    axis = center_axis.normalized()
    centre = sum(pts, Vector()) / n
    for i in range(n):
        p = pts[i]
        tangent = (pts[(i + 1) % n] - pts[i - 1]).normalized()
        out = (p - centre)
        out = (out - axis * out.dot(axis)).normalized()
        r = 0.0056 * (1 + 0.15 * math.sin(i / n * 2 * math.pi * 3 + phase))
        c = p + out * (r * 0.75) + axis * 0.0035
        ring = []
        for m in range(10):
            b = 2 * math.pi * m / 10
            ring.append(c + (out * math.cos(b) + axis * math.sin(b) * 1.2) * r)
        rings.append(ring)
    rings.append(rings[0])
    ob = loft(name, rings, cap=False)
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bm.to_mesh(ob.data)
    bm.free()
    return ob


def build_arm(arm, mats, label, seed, surface=None):
    """Poses (already posed via arm.pose / curls) glove + sleeve and returns finished objects."""
    glove, slv = arm.gs
    gp = arm.skin(glove["P"], glove["W"])
    g = mesh_object(f"{label}_glove", gp, glove["faces"], mats["glove"], recalc=False)
    for key in GLOVE_ATTRS:
        attr = g.data.attributes.new(key, "FLOAT", "POINT")
        attr.data.foreach_set("value", glove[key].astype(np.float32))
    if surface is not None:
        attr = g.data.attributes.new("scan_rest", "FLOAT_VECTOR", "POINT")
        attr.data.foreach_set("vector", glove["P"].astype(np.float32).ravel())
    sub = g.modifiers.new("sub", "SUBSURF")
    sub.levels = 1 if FAST else 2
    sub.quality = 3
    apply_modifiers(g)
    sp = arm.skin(slv["P"], slv["W"])
    s = mesh_object(f"{label}_sleeve", sp, slv["faces"], mats["jacket"], recalc=False)
    loop = boundary_loop(slv["faces"], lambda i: slv["t"][i] > -0.085)
    fore_axis = (arm.X["wrist"] @ arm.Wr) - arm.elbow
    cuff = rolled_cuff([sp[i] for i in loop], -fore_axis, seed, f"{label}_cuff")
    sol = s.modifiers.new("solid", "SOLIDIFY")
    sol.thickness = 0.0022
    sol.offset = -1
    sub = s.modifiers.new("sub", "SUBSURF")
    sub.levels = 1
    apply_modifiers(s)
    subdivide(cuff, 1)
    join_into(s, [cuff])
    s.data.materials.clear()
    s.data.materials.append(mats["jacket"])
    for o in (g, s):
        for p in o.data.polygons:
            p.use_smooth = True
    for key in GLOVE_ATTRS:
        s.data.attributes.new(key, "FLOAT", "POINT")
    if surface is not None:
        surface(g, s, arm)
    join_into(g, [s])
    return g


def arm_source_material(name, kind):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nb = NodeBuilder(mat)
    nb.nodes.clear()
    out = nb.node("ShaderNodeOutputMaterial")
    out.name = "OUT"
    bsdf = nb.node("ShaderNodeBsdfPrincipled")
    bsdf.name = "BSDF"
    emit = nb.node("ShaderNodeEmission")
    emit.name = "EMIT"
    target = nb.node("ShaderNodeTexImage")
    target.name = "BAKE"
    nb.links.new(bsdf.outputs[0], out.inputs[0])
    geo = nb.node("ShaderNodeNewGeometry")
    p = nb.coord()
    ao = nb.node("ShaderNodeAmbientOcclusion", Distance=0.03)
    ao.samples = 12
    cavity = nb.ramp(ao.outputs["AO"], 0.95, 0.25)
    up = nb.node("ShaderNodeSeparateXYZ")
    nb.links.new(geo.outputs["Normal"], up.inputs[0])
    dust_mask = nb.math("MULTIPLY", nb.ramp(nb.noise(p, 18.0, 4, 0.6), 0.4, 0.75),
                        nb.math("ADD", nb.math("MULTIPLY", cavity, 0.5), nb.math("MULTIPLY", nb.ramp(up.outputs["Z"], 0.0, 1.0), 0.35)))
    dust_col = (0.34, 0.29, 0.21, 1)
    grime = nb.noise(p, 40.0, 6, 0.65)
    if kind == "glove":
        lea = tex_set("brown_leather")
        sue = tex_set("scuba_suede")
        v_l = nb.coord(9.0)
        v_s = nb.coord(10.0)
        lea_d = nb.image(lea["diff"], v_l)
        lea_r = nb.image(lea["rough"], v_l)
        sue_d = nb.image(sue["diff"], v_s)
        sue_r = nb.image(sue["rough"], v_s)
        lea_l = nb.node("ShaderNodeRGBToBW")
        nb.links.new(lea_d.outputs[0], lea_l.inputs[0])
        sue_l = nb.node("ShaderNodeRGBToBW")
        nb.links.new(sue_d.outputs[0], sue_l.inputs[0])
        attr = nb.node("ShaderNodeAttribute")
        attr.attribute_name = "palm"
        palm = nb.ramp(attr.outputs["Fac"], 0.42, 0.58)
        seam = nb.math("SUBTRACT", 1.0, nb.ramp(nb.math("ABSOLUTE", nb.math("SUBTRACT", attr.outputs["Fac"], 0.5)), 0.0, 0.12))
        leather_col = nb.mix(nb.math("MULTIPLY", lea_l.outputs[0], 2.2), (0.030, 0.022, 0.016, 1), (0.10, 0.072, 0.048, 1))
        synth_col = nb.mix(nb.math("MULTIPLY", sue_l.outputs[0], 2.5), (0.070, 0.062, 0.040, 1), (0.150, 0.130, 0.085, 1))
        color = nb.mix(palm, synth_col, leather_col)
        color = nb.mix(nb.math("MULTIPLY", seam, 0.85), color, (0.015, 0.013, 0.01, 1))
        rough = nb.mixf(palm, nb.mixf(sue_r.outputs[0], 0.78, 0.95), nb.mixf(lea_r.outputs[0], 0.42, 0.7))
        bump_h = nb.math("ADD", nb.mixf(palm, sue_l.outputs[0], lea_l.outputs[0]), nb.math("MULTIPLY", seam, -0.6))
        # moulded rubber knuckle armour
        pad_a = nb.node("ShaderNodeAttribute")
        pad_a.attribute_name = "pad"
        pad = nb.ramp(pad_a.outputs["Fac"], 0.28, 0.42)
        pad_edge = nb.math("SUBTRACT", 1.0, nb.ramp(nb.math("ABSOLUTE", nb.math("SUBTRACT", pad_a.outputs["Fac"], 0.35)),
                                                    0.0, 0.05))
        rub_n = nb.noise(nb.coord(1.0), 650.0, 2, 0.5)
        rub_col = nb.mix(grime, (0.020, 0.020, 0.019, 1), (0.042, 0.041, 0.038, 1))
        color = nb.mix(pad, color, rub_col)
        color = nb.mix(nb.math("MULTIPLY", pad_edge, 0.7), color, (0.01, 0.01, 0.01, 1))
        rough = nb.mixf(pad, rough, 0.56)
        bump_h = nb.mixf(pad, bump_h, nb.math("ADD", nb.math("MULTIPLY", rub_n, 0.25), 0.6))
        bump_h = nb.math("SUBTRACT", bump_h, nb.math("MULTIPLY", pad_edge, 0.5))
        # nylon hook-and-loop wrist strap
        strap_a = nb.node("ShaderNodeAttribute")
        strap_a.attribute_name = "strap"
        strap = nb.ramp(strap_a.outputs["Fac"], 0.35, 0.6)
        den = tex_set("denim_fabric_04")
        dl = nb.node("ShaderNodeRGBToBW")
        nb.links.new(nb.image(den["diff"], nb.coord(26.0)).outputs[0], dl.inputs[0])
        strap_col = nb.mix(nb.math("MULTIPLY", dl.outputs[0], 2.0), (0.026, 0.028, 0.020, 1), (0.058, 0.060, 0.043, 1))
        color = nb.mix(strap, color, strap_col)
        rough = nb.mixf(strap, rough, 0.86)
        bump_h = nb.mixf(strap, bump_h, dl.outputs[0])
        bump_strength = 0.35
    elif kind == "rubber_g":
        color = nb.mix(grime, (0.025, 0.025, 0.024, 1), (0.045, 0.044, 0.04, 1))
        rough = 0.62
        bump_h = nb.noise(nb.coord(1.0), 500.0, 2, 0.5)
        bump_strength = 0.1
    elif kind == "nylon":
        den = tex_set("denim_fabric_04")
        v = nb.coord(22.0)
        dl = nb.node("ShaderNodeRGBToBW")
        nb.links.new(nb.image(den["diff"], v).outputs[0], dl.inputs[0])
        color = nb.mix(nb.math("MULTIPLY", dl.outputs[0], 2.0), (0.028, 0.03, 0.022, 1), (0.06, 0.062, 0.045, 1))
        rough = 0.85
        bump_h = dl.outputs[0]
        bump_strength = 0.4
    elif kind == "jacket":
        den = tex_set("denim_fabric_04")
        v = nb.coord(11.0)
        d = nb.image(den["diff"], v)
        dl = nb.node("ShaderNodeRGBToBW")
        nb.links.new(d.outputs[0], dl.inputs[0])
        r = nb.image(den["rough"], v)
        fade = nb.noise(p, 7.0, 5, 0.6)
        base = nb.mix(fade, (0.075, 0.072, 0.045, 1), (0.13, 0.12, 0.08, 1))
        color = nb.mix(nb.math("MULTIPLY", dl.outputs[0], 1.6), nb.mix(0.5, base, (0.0, 0.0, 0.0, 1)), base)
        rough = nb.mixf(r.outputs[0], 0.82, 0.97)
        bump_h = dl.outputs[0]
        bump_strength = 0.45
    else:
        raise ValueError(kind)
    color = nb.mix(nb.math("MULTIPLY", dust_mask, 0.8), color, dust_col)
    color = nb.mix(nb.math("MULTIPLY", cavity, 0.6), color, (0, 0, 0, 1))
    finalize_source(nb, bsdf, color, rough, 0.0, bump_h, bump_strength, 0.0006)
    return mat


# ----------------------------------------------------------------------------------------------
# Baking
# ----------------------------------------------------------------------------------------------

def select_only(ob):
    for o in bpy.context.scene.objects:
        o.select_set(o is ob)
    bpy.context.view_layer.objects.active = ob


def uv_unwrap(ob, margin=0.004, angle=55):
    select_only(ob)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(angle), island_margin=margin, area_weight=0.0,
                             correct_aspect=True, scale_to_bounds=False)
    bpy.ops.uv.pack_islands(rotate=True, margin=margin)
    bpy.ops.object.mode_set(mode="OBJECT")


def bake_atlas(ob, name, size, samples=12):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    scene.render.bake.margin = 8
    scene.render.bake.use_clear = True
    imgs = {}
    for k in ("color", "rough", "metal", "normal"):
        img = bpy.data.images.new(f"{name}_{k}", size, size, alpha=False)
        if k != "color":
            img.colorspace_settings.name = "Non-Color"
        imgs[k] = img
    mats = [s.material for s in ob.material_slots]
    select_only(ob)
    for k in ("color", "rough", "metal", "normal"):
        for m in mats:
            nt = m.node_tree
            node = nt.nodes["BAKE"]
            node.image = imgs[k]
            nt.nodes.active = node
            if k == "normal":
                nt.links.new(nt.nodes["BSDF"].outputs[0], nt.nodes["OUT"].inputs["Surface"])
            else:
                nt.links.new(nt.nodes[k.upper() if k != "color" else "COLOR"].outputs[0], nt.nodes["EMIT"].inputs["Color"])
                nt.links.new(nt.nodes["EMIT"].outputs[0], nt.nodes["OUT"].inputs["Surface"])
        if k == "normal":
            bpy.ops.object.bake(type="NORMAL", normal_space="TANGENT", margin=8)
        else:
            bpy.ops.object.bake(type="EMIT", margin=8)
        print("baked", name, k)
    # pack roughness/metal into a glTF metallicRoughness map (G = roughness, B = metallic)
    count = size * size * 4
    r = np.empty(count, np.float32)
    m = np.empty(count, np.float32)
    imgs["rough"].pixels.foreach_get(r)
    imgs["metal"].pixels.foreach_get(m)
    orm = np.ones(count, np.float32)
    orm[1::4] = r[0::4]
    orm[2::4] = m[0::4]
    img_orm = bpy.data.images.new(f"{name}_orm", size, size, alpha=False)
    img_orm.colorspace_settings.name = "Non-Color"
    img_orm.pixels.foreach_set(orm)
    tex_dir = WORK / "textures"
    tex_dir.mkdir(parents=True, exist_ok=True)
    final = {"color": imgs["color"], "orm": img_orm, "normal": imgs["normal"]}
    for k, img in final.items():
        img.filepath_raw = str(tex_dir / f"{name}_{k}.png")
        img.file_format = "PNG"
        img.save()
    for k in ("rough", "metal"):
        bpy.data.images.remove(imgs[k])
    return final


def baked_material(name, imgs):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    col = nt.nodes.new("ShaderNodeTexImage")
    col.image = imgs["color"]
    nt.links.new(col.outputs["Color"], bsdf.inputs["Base Color"])
    orm = nt.nodes.new("ShaderNodeTexImage")
    orm.image = imgs["orm"]
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(orm.outputs["Color"], sep.inputs[0])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    nor = nt.nodes.new("ShaderNodeTexImage")
    nor.image = imgs["normal"]
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def bake_and_replace(ob, name, size):
    uv_unwrap(ob)
    if NO_BAKE:
        return
    imgs = bake_atlas(ob, name, size, 6 if FAST else 16)
    mat = baked_material(name, imgs)
    ob.data.materials.clear()
    ob.data.materials.append(mat)
    for p in ob.data.polygons:
        p.material_index = 0


# ----------------------------------------------------------------------------------------------
# Assembly
# ----------------------------------------------------------------------------------------------

def rifle_materials():
    return {k: source_material(f"src_{k}", k)
            for k in ("anod", "anod_hg", "steel", "optic", "poly_fde", "poly_black", "rubber")}


def arm_materials():
    return {k: arm_source_material(f"src_{k}", k) for k in ("glove", "rubber_g", "nylon", "jacket")}


def optic_glass():
    glass = simple_material("Optic glass", (0.05, 0.09, 0.08, 1), 0.04, 0.0, alpha=0.22)
    glass.use_backface_culling = False
    dot = simple_material("Red dot", (1.0, 0.05, 0.02, 1), 0.3, 0.0, emission=(1.0, 0.06, 0.03, 1))
    lenses = []
    for y in (0.0765, 0.1165):
        lenses.append(revolve("lens", [(y, 0.0), (y, 0.0119)], 40, "Y", (0, SIGHT_Z), closed=False))
    lens = join_into(lenses[0], lenses[1:])
    lens.name = "optic_glass"
    lens.data.materials.append(glass)
    reticle = revolve("reticle", [(0.1150, 0.0), (0.1150, 0.00115)], 16, "Y", (0, SIGHT_Z), closed=False)
    reticle.data.materials.append(dot)
    dot.use_backface_culling = False
    return lens, reticle


def weapon_root(body_objs, muzzle):
    wb = link(bpy.data.objects.new("weapon-body", None))
    for o in body_objs:
        o.parent = wb
    mz = link(bpy.data.objects.new("Muzzle", None))
    mz.parent = wb
    mz.location = muzzle
    return wb


def bvh_of(objects):
    verts, polys = [], []
    for ob in objects:
        mw = ob.matrix_world
        off = len(verts)
        verts.extend([mw @ v.co for v in ob.data.vertices])
        polys.extend([[i + off for i in p.vertices] for p in ob.data.polygons])
    return BVHTree.FromPolygons(verts, polys)


# Arm poses in viewmodel space (Blender: +Y forward, +Z up). Finger flex/splay in degrees; fingers listed in
# "grasp" are curled onto the weapon surface after the starting flex.
RIFLE_POSE = {
    "right": dict(shoulder=(0.14, -0.50, -0.14), mcp=(0.027, 0.071, -0.090), direction=(0.0, 0.99, -0.12),
                  back=(1.0, 0.0, 0.1), pole=(0.6, 0.0, -1.0), cup=0.7,
                  flex={2: [-12, 60, 45], 3: [35, 25, 10], 4: [35, 25, 10], 5: [35, 25, 10]},
                  splay={2: -8, 3: 0, 4: 2, 5: 6},
                  thumb=dict(roll=-45, flex0=30, swing=-30, flex=[10, 10]), grasp=(3, 4, 5)),
    "left": dict(shoulder=(-0.24, -0.16, -0.24), mcp=(0.016, 0.400, -0.056), direction=(0.85, 0.5, 0.0),
                 back=(-0.3, 0.0, -0.95), pole=(-0.5, 0.0, -1.0), cup=0.5,
                 flex={2: [40, 20, 10], 3: [40, 20, 10], 4: [40, 20, 10], 5: [40, 20, 10]},
                 splay={2: -3, 3: 0, 4: 3, 5: 6},
                 thumb=dict(roll=-30, flex0=-20, swing=20, flex=[8, 5]), grasp=(2, 3, 4, 5)),
}
PISTOL_POSE = {
    "right": dict(shoulder=(0.12, -0.40, -0.22), mcp=(0.026, 0.132, -0.070), direction=(0.0, 1.0, 0.02),
                  back=(1.0, 0.0, 0.15), pole=(0.6, 0.0, -1.0), cup=0.7,
                  flex={2: [-5, 45, 30], 3: [35, 25, 10], 4: [35, 25, 10], 5: [35, 25, 10]},
                  splay={2: -6, 3: 0, 4: 2, 5: 6},
                  thumb=dict(roll=-45, flex0=20, swing=-20, flex=[10, 10]), grasp=(3, 4, 5)),
    "left": dict(shoulder=(-0.18, -0.36, -0.24), mcp=(-0.042, 0.150, -0.092), direction=(0.2, 0.75, -0.6),
                 back=(-0.9, 0.1, -0.35), pole=(-0.6, 0.0, -1.0), cup=0.5,
                 flex={2: [40, 30, 15], 3: [40, 30, 15], 4: [40, 30, 15], 5: [40, 30, 15]},
                 splay={2: -2, 3: 0, 4: 2, 5: 4},
                 thumb=dict(roll=-30, flex0=-20, swing=20, flex=[5, 5]), grasp=(2, 3, 4, 5)),
}

def posed_arm(side, spec, bvh, seed):
    arm = MHArm(side)
    arm.gs = glove_and_sleeve(arm, seed)
    arm.flex = {k: list(v) for k, v in spec["flex"].items()}
    arm.splay = dict(spec["splay"])
    arm.cup = spec["cup"]
    arm.thumb = dict(spec["thumb"])
    wrist = spec.get("wrist")
    if "mcp" in spec:  # place the hand by its middle-finger knuckle
        R = arm.hand_rotation(spec["direction"], spec["back"])
        wrist = Vector(spec["mcp"]) - R @ (arm.head["finger3-1"] - arm.Wr)
    arm.pose(spec["shoulder"], wrist, spec["direction"], spec["back"], spec["pole"])
    for f in spec["grasp"]:
        arm.curl(f, bvh, arm.gs[0]["P"], arm.gs[0]["W"])
    print(label_side(side), "flex", arm.flex, "wrist", tuple(round(c, 3) for c in arm.X["wrist"] @ arm.Wr))
    for name in ("finger2-1", "finger2-3", "finger3-1", "finger3-3", "finger5-1", "finger1-3"):
        hd, tl = arm.joints_posed(name)
        print("   ", name, tuple(round(c, 3) for c in hd), "->", tuple(round(c, 3) for c in tl))
    return arm


def label_side(side):
    return "right" if side > 0 else "left"


def build_arms(pose, weapon_objs, label):
    A = arm_materials()
    bvh = bvh_of(weapon_objs)
    right = posed_arm(1, pose["right"], bvh, 11)
    r_obj = build_arm(right, A, f"{label}_r", 11)
    bvh = bvh_of(weapon_objs + [r_obj])
    left = posed_arm(-1, pose["left"], bvh, 12)
    l_obj = build_arm(left, A, f"{label}_l", 12)
    join_into(r_obj, [l_obj])
    r_obj.name = r_obj.data.name = f"{label}-arms"
    return r_obj


def assemble_rifle():
    reset()
    M = rifle_materials()
    parts, muzzle = build_rifle(M)
    for p in parts:
        finish_normals(p)
    body = parts[0]
    join_into(body, parts[1:])
    body.name = body.data.name = "ar4-body"
    glass, reticle = optic_glass()
    arm = build_arms(RIFLE_POSE, [body], "ar4")
    bake_and_replace(body, "ar4_weapon", 1024 if FAST else 2048)
    bake_and_replace(arm, "ar4_arms", 1024 if FAST else 2048)
    wb = weapon_root([body, glass, reticle], muzzle)
    return wb, [arm], "rifle"


def build_pistol_body():
    path = ph_model("service_pistol", "2k")
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(path))
    imported = [o for o in bpy.data.objects if o not in before]
    keep = [o for o in imported if o.type == "MESH" and o.name.split(".")[0] in (
        "service_pistol_pistol_a", "service_pistol_slide_a", "service_pistol_hammer_a", "service_pistol_trigger_a")]
    for o in imported:
        if o not in keep:
            bpy.data.objects.remove(o)
    for o in keep:
        o.data.transform(o.matrix_world)
        o.parent = None
        o.matrix_world = Matrix.Identity(4)
    body = keep[0]
    join_into(body, keep[1:])
    body.name = body.data.name = "p12-body"
    co = [v.co.copy() for v in body.data.vertices]
    max_x = max(v.x for v in co)
    tip = [v for v in co if v.x > max_x - 0.0015]
    bore_y = (max(v.y for v in tip) + min(v.y for v in tip)) / 2
    bore_z = (max(v.z for v in tip) + min(v.z for v in tip)) / 2
    length = max_x - min(v.x for v in co)
    scale = 0.2 / length
    # scan: muzzle +X, up +Z  ->  viewmodel: muzzle +Y, up +Z, muzzle at (0, 0.287, 0.003)
    m = Matrix.Translation((0, 0.287, 0.003)) @ Matrix.Scale(scale, 4) @ Matrix.Rotation(math.pi / 2, 4, "Z") @ \
        Matrix.Translation((-max_x, -bore_y, -bore_z))
    body.data.transform(m)
    body.data.update()
    top = max(v.co.z for v in body.data.vertices if v.co.y > 0.24)
    print("pistol scale", scale, "front sight top", top, "length", length * scale)
    return body, Vector((0, 0.287, 0.003)), top


def assemble_pistol():
    reset()
    body, muzzle, sight_top = build_pistol_body()
    arm = build_arms(PISTOL_POSE, [body], "p12")
    bake_and_replace(arm, "p12_arms", 1024 if FAST else 2048)
    wb = weapon_root([body], muzzle)
    global PISTOL_SIGHT
    PISTOL_SIGHT = sight_top
    return wb, [arm], "pistol"


def export_glb(path, objects):
    for o in bpy.context.scene.objects:
        o.select_set(o in objects)
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", use_selection=True, export_apply=True,
                              export_animations=False, export_cameras=False, export_lights=False, export_yup=True,
                              export_image_format="WEBP", export_image_quality=85, export_texcoords=True,
                              export_normals=True, export_tangents=False, export_materials="EXPORT")
    print("exported", path, path.stat().st_size)


def all_children(ob):
    out = [ob]
    for c in ob.children:
        out += all_children(c)
    return out


def run(builder, filename):
    wb, extras, kind = builder()
    preview_root = link(bpy.data.objects.new("preview_root", None))
    wb.parent = preview_root
    for e in extras:
        e.parent = preview_root
    for o in [wb] + extras:
        for c in all_children(o):
            if c.type == "MESH":
                print("mesh", c.name, "tris", tri_count(c), "materials", [m.name for m in c.data.materials])
    if "--previews" in ARGS or "--preview" in ARGS:
        preview_set(Path(filename).stem, preview_root, kind)
    wb.parent = None
    for e in extras:
        e.parent = None
    bpy.data.objects.remove(preview_root)
    if "--no-export" not in ARGS:
        export_glb(OUT / filename, [o for root in [wb] + extras for o in all_children(root)])


if __name__ == "__main__":
    if ONLY in (None, "rifle"):
        run(assemble_rifle, "ar4-viewmodel.glb")
    if ONLY in (None, "pistol"):
        old = OUT / "p12-viewmodel.glb"
        backup = ROOT / "art" / "p12-viewmodel-old.glb"
        if old.exists() and not backup.exists():
            backup.write_bytes(old.read_bytes())
        run(assemble_pistol, "p12-viewmodel.glb")
