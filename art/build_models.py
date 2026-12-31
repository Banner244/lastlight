"""Rebuild the Blender sources and bundled character GLBs from the pinned CC0 inputs.

Usage: py -3.11 art/build_models.py [makehuman-data-folder] [--with-pistol]
Run art/fetch_character_sources.py first. Only the two characters are exported by default;
the legacy p12-viewmodel export (now owned by build_viewmodels.py) needs --with-pistol.
"""

import heapq
import json
import math
import random
import sys
from pathlib import Path

import bpy
import bmesh  # noqa: E402  (needs bpy loaded first)
import numpy as np
from mathutils import Euler, Matrix, Vector, noise
from mathutils.bvhtree import BVHTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import character_textures as ct  # noqa: E402


ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "assets" / "models"
ARGS = [arg for arg in sys.argv[1:] if not arg.endswith(".py")]
WITH_PISTOL = "--with-pistol" in ARGS
POSITIONAL = [arg for arg in ARGS if not arg.startswith("--")]
INPUT = Path(POSITIONAL[-1]) if POSITIONAL else ROOT / "art" / "sources" / "makehuman"
POLYHAVEN = ROOT / "art" / "sources" / "polyhaven"
TEXTURES = ROOT / "art" / "character-textures"


def new_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = 30
    bpy.context.preferences.filepaths.save_version = 0


def export(name, animated=False, textured=False):
    OUT.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(ROOT / "art" / f"{name}.blend"), compress=True)
    options = dict(export_image_format="WEBP", export_image_quality=82, export_vertex_color="NONE") if textured else dict(export_vertex_color="MATERIAL")
    bpy.ops.export_scene.gltf(
        filepath=str(OUT / f"{name}.glb"),
        export_format="GLB",
        export_animations=animated,
        export_animation_mode="ACTIONS",
        export_rest_position_armature=True,
        **options,
    )


def textured_material(name, folder, stem, normal_strength=1.0, color=(1, 1, 1)):
    """Principled material driven by <stem>_color / _normal / _orm images (glTF metallic-roughness layout)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    bsdf = tree.nodes.get("Principled BSDF")

    def image(kind, data):
        node = tree.nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(str(folder / f"{stem}_{kind}.jpg"), check_existing=True)
        if data:
            node.image.colorspace_settings.name = "Non-Color"
        return node

    base = image("color", False)
    if color != (1, 1, 1):
        tint = tree.nodes.new("ShaderNodeMix")
        tint.data_type, tint.blend_type = "RGBA", "MULTIPLY"
        tint.inputs["Factor"].default_value = 1
        tree.links.new(base.outputs["Color"], tint.inputs[6])
        tint.inputs[7].default_value = (*color, 1)
        tree.links.new(tint.outputs[2], bsdf.inputs["Base Color"])
    else:
        tree.links.new(base.outputs["Color"], bsdf.inputs["Base Color"])
    split = tree.nodes.new("ShaderNodeSeparateColor")
    tree.links.new(image("orm", True).outputs["Color"], split.inputs["Color"])
    tree.links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
    tree.links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])
    normal_map = tree.nodes.new("ShaderNodeNormalMap")
    normal_map.inputs["Strength"].default_value = normal_strength
    tree.links.new(image("normal", True).outputs["Color"], normal_map.inputs["Color"])
    tree.links.new(normal_map.outputs["Normal"], bsdf.inputs["Normal"])
    mat.diffuse_color = (.5, .5, .5, 1)
    return mat


def save_set(folder, stem, color, normal, orm_map):
    folder.mkdir(parents=True, exist_ok=True)
    ct.save(color, folder / f"{stem}_color.jpg")
    ct.save(normal, folder / f"{stem}_normal.jpg", 95)
    ct.save(orm_map, folder / f"{stem}_orm.jpg")


def fabric(asset, size=1024):
    folder = POLYHAVEN / asset
    return {kind: ct.load(folder / f"{asset}_{key}_1k.jpg", size) for kind, key in (("diff", "diff"), ("nor", "nor_gl"), ("arm", "arm"))}


def box_uv(obj, tile):
    """Tri-planar style box projection in metres / tile for the survivor's canvas kit."""
    mesh = obj.data
    layer = mesh.uv_layers.new(name="UVMap")
    for poly in mesh.polygons:
        axis = max(range(3), key=lambda i: abs(poly.normal[i]))
        a, b = [(1, 2), (0, 2), (0, 1)][axis]
        for li in poly.loop_indices:
            co = obj.matrix_world @ mesh.vertices[mesh.loops[li].vertex_index].co
            layer.data[li].uv = (co[a] / tile, co[b] / tile)


def srgb(rgb):
    return tuple(c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4 for c in rgb)


def material(name, rgb, roughness, metallic=0, vertex_color=False):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    mat.diffuse_color = bsdf.inputs["Base Color"].default_value = (*srgb(rgb), 1)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if vertex_color:
        attr = mat.node_tree.nodes.new("ShaderNodeVertexColor")
        attr.layer_name = "Albedo"
        mat.node_tree.links.new(attr.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def mesh_object(name, points, faces):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def organic_model(survivor=False):
    new_scene()
    model_name = "rescue-volunteer" if survivor else "infected-dockhand"
    source, texcoords, surface, surface_uv = [], [], [], []
    group = None
    for line in (INPUT / "base.obj").read_text().splitlines():
        words = line.split()
        if not words:
            continue
        flag, *values = words
        if flag == "v":
            source.append(Vector(tuple(map(float, values))))
        elif flag == "vt":
            texcoords.append(tuple(map(float, values[:2])))
        elif flag == "g":
            group = values[0]
        elif flag == "f" and group == "body":
            surface.append([int(token.split("/")[0]) - 1 for token in values])
            surface_uv.append([texcoords[int(token.split("/")[1]) - 1] for token in values])
    # MakeHuman's low-poly eyes: one basemesh helper vertex per eye vertex ("verts 0" fitting).
    clo = (INPUT / "low-poly.mhclo").read_text(encoding="utf-8", errors="replace").splitlines()
    eye_refs = [int(line.split()[0]) for line in clo[clo.index("verts 0") + 1:] if line.strip() and not line.startswith("#")]
    eye_uv, eye_faces = [], []
    for line in (INPUT / "low-poly.obj").read_text().splitlines():
        words = line.split()
        if words and words[0] == "vt":
            eye_uv.append(tuple(map(float, words[1:3])))
        elif words and words[0] == "f":
            eye_faces.append([tuple(int(t) - 1 for t in token.split("/")[:2]) for token in words[1:]])
    keep = sorted({i for face in surface for i in face})
    lookup = {i: k for k, i in enumerate(keep)}
    bottom = min(source[i].y for i in keep)
    stature = 1.80 if survivor else 1.76
    scale = stature / (max(source[i].y for i in keep) - bottom)

    def convert(p):
        x, y, z = p
        return Vector((-x * scale, -z * scale, (y - bottom) * scale))

    src_rig = json.loads((INPUT / "default.mhskel").read_text())
    src_weights = json.loads((INPUT / "default_weights.mhw").read_text())["weights"]
    source_bones = src_rig["bones"]
    joints = src_rig["joints"]

    def endpoint(name, end):
        indices = joints[source_bones[name][end]]
        return convert(sum((source[i] for i in indices), Vector((0, 0, 0))) / len(indices))

    rig_data = bpy.data.armatures.new("Infected skeleton")
    rig = bpy.data.objects.new("Infected rig", rig_data)
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    remap = {}

    def add(name, parent, sources):
        bone = rig_data.edit_bones.new(name)
        bone.head = endpoint(sources[0], "head")
        bone.tail = endpoint(sources[-1], "tail")
        if parent:
            bone.parent = rig_data.edit_bones[parent]
        for key in sources:
            remap[key] = name

    add("Pelvis", None, ["root"])
    add("Abdomen", "Pelvis", ["spine05", "spine04", "spine03"])
    add("Chest", "Abdomen", ["spine02", "spine01"])
    add("Neck", "Chest", ["neck01", "neck02", "neck03"])
    add("Head", "Neck", ["head"])
    add("Jaw", "Head", ["jaw"])
    for side in "LR":
        def segment(name, parent, *keys):
            add(f"{name}.{side}", parent, [f"{key}.{side}" for key in keys])

        segment("Shoulder", "Chest", "clavicle", "shoulder01")
        segment("UpperArm", f"Shoulder.{side}", "upperarm01", "upperarm02")
        segment("Forearm", f"UpperArm.{side}", "lowerarm01", "lowerarm02")
        segment("Hand", f"Forearm.{side}", "wrist")
        for finger in range(1, 6):
            segment(f"Finger{finger}", f"Hand.{side}", *(f"finger{finger}-{j}" for j in (1, 2, 3)))
        segment("Hip", "Pelvis", "pelvis")
        segment("Thigh", f"Hip.{side}", "upperleg01", "upperleg02")
        segment("Shin", f"Thigh.{side}", "lowerleg01", "lowerleg02")
        segment("Foot", f"Shin.{side}", "foot")
    bpy.ops.object.mode_set(mode="OBJECT")

    all_refs = keep + eye_refs
    lookup = {i: k for k, i in enumerate(all_refs)}
    weights = [{} for _ in all_refs]
    for source_name, entries in src_weights.items():
        current = source_name
        while current not in remap:
            current = source_bones[current]["parent"]
        bone_name = remap[current]
        for index, value in entries:
            if index in lookup:
                w = weights[lookup[index]]
                w[bone_name] = w.get(bone_name, 0) + value

    points = [convert(source[i]) for i in all_refs]
    # Mirroring source X preserves the rig's side naming but reverses winding.
    body_faces = [tuple(lookup[i] for i in reversed(face)) for face in surface]
    eye_start = len(keep)
    faces = body_faces + [tuple(eye_start + v for v, _ in reversed(face)) for face in eye_faces]
    body = mesh_object("Rescue volunteer" if survivor else "Dock worker", points, faces)
    mesh = body.data
    for poly in mesh.polygons:
        poly.use_smooth = True
    loop_uv = [uv for face in surface_uv for uv in reversed(face)]
    loop_uv += [eye_uv[t] for face in eye_faces for _, t in reversed(face)]
    flat_uv = np.array(loop_uv, np.float32).ravel()
    for layer in ("UVMap", "MHUV"):
        mesh.uv_layers.new(name=layer).data.foreach_set("uv", flat_uv)
    bpy.context.view_layer.update()
    normals = [v.normal.copy() for v in mesh.vertices]
    P = np.array([tuple(p) for p in points], np.float32)
    PN = np.array([tuple(n) for n in normals], np.float32)
    s = stature / 1.76

    def fbm(p, f):
        return noise.fractal(p * f, 1, 2, 3, noise_basis="PERLIN_ORIGINAL")

    JACKET, TROUSERS, BOOT, SKIN, EYE = range(5)
    CLOTH = (JACKET, TROUSERS, BOOT)

    def clothing(p):
        x, y, z = p
        z *= 1.76 / stature
        a = abs(x)
        if z < .16 + .007 * math.sin(x * 37):
            return BOOT
        if z < .875 + .035 * math.sin(15 * x - 4 * y) + .015 * fbm(p, 40):
            return TROUSERS
        if a > .32:
            cuff = .446 if survivor else .395 if x > 0 else .282
            return JACKET if a + .1 * max(0, -y) < cuff + .011 * fbm(p, 46) else SKIN
        collar = (1.50 if y < 0 else 1.525) - max(0, -y - .045) * .68 - (.018 if x > 0 else 0)
        return JACKET if z < collar else SKIN

    for poly in mesh.polygons:
        if poly.index >= len(body_faces):
            poly.material_index = EYE
            continue
        p = sum((points[i] for i in poly.vertices), Vector((0, 0, 0))) / len(poly.vertices)
        poly.material_index = clothing(p)
    mesh.attributes.new("src", "INT", "POINT").data.foreach_set("value", np.arange(len(points), dtype=np.int32))

    # Garments become separate shells: split them from the skin, then extrude every opening
    # (collar, cuffs, hems, boot tops) back towards the body so they read as real fabric edges.
    bm = bmesh.new()
    bm.from_mesh(mesh)
    seams = [e for e in bm.edges if len(e.link_faces) == 2 and e.link_faces[0].material_index != e.link_faces[1].material_index]
    bmesh.ops.split_edges(bm, edges=seams)
    edge_layer = bm.verts.layers.float.new("edge")
    rim_layer = bm.verts.layers.int.new("rim")
    bm.verts.index_update()
    for v in bm.verts:
        v[edge_layer] = 1
    for kind in CLOTH:
        heap = []
        for e in bm.edges:
            if e.is_boundary and e.link_faces[0].material_index == kind:
                for v in e.verts:
                    if v[edge_layer] > 0:
                        v[edge_layer] = 0
                        heap.append((0.0, v.index, v))
        heapq.heapify(heap)
        while heap:
            d, _, v = heapq.heappop(heap)
            if d > v[edge_layer] or d > .3:
                continue
            for e in v.link_edges:
                w = e.other_vert(v)
                nd = d + e.calc_length()
                if nd < w[edge_layer]:
                    w[edge_layer] = nd
                    heapq.heappush(heap, (nd, w.index, w))
    for kind in CLOTH:
        edges = [e for e in bm.edges if e.is_boundary and e.link_faces[0].material_index == kind]
        result = bmesh.ops.extrude_edge_only(bm, edges=edges)
        for elem in result["geom"]:
            if isinstance(elem, bmesh.types.BMVert):
                elem[rim_layer] = 1
                elem[edge_layer] = 0
            elif isinstance(elem, bmesh.types.BMFace):
                elem.material_index = kind
                elem.smooth = True
    bm.to_mesh(mesh)
    bm.free()

    count = len(mesh.vertices)

    def attribute(key, dtype):
        values = np.empty(count, dtype)
        mesh.attributes[key].data.foreach_get("value", values)
        return values
    src = attribute("src", np.int32)
    rim = attribute("rim", np.int32)
    edge = attribute("edge", np.float32)
    vclass = np.full(count, SKIN)
    for poly in mesh.polygons:
        for i in poly.vertices:
            vclass[i] = poly.material_index
    hair = ct.hair_mask(P[src], s, survivor)
    co = np.empty((count, 3), np.float32)
    shells = ((.030 if survivor else .025), .016, .021)
    for i in range(count):
        p, n, kind = points[src[i]], normals[src[i]], vclass[i]
        if rim[i]:
            q = p - n * .0025
        elif kind in CLOTH:
            wrinkles = .003 * math.sin(p.z * (80 if kind == JACKET else 56) + fbm(p, 12) * 4)
            q = p + n * max(.004, shells[kind] + fbm(p, 34) * .003 + wrinkles)
            if kind == BOOT:
                q.z = max(0, q.z)
        elif kind == SKIN:
            q = p + n * (.011 * hair[i] * (.75 + .5 * fbm(p, 45)) + (.0012 * fbm(p, 160) if p.z > 1.54 * s else 0))
        else:
            q = p
        co[i] = q

    # Let the garments drape: Laplacian smoothing bridges anatomical grooves (toes, abs, pecs)
    # while a push-out constraint keeps every shell vertex a minimum distance above the body.
    edge_pairs = np.empty(len(mesh.edges) * 2, np.int32)
    mesh.edges.foreach_get("vertices", edge_pairs)
    edge_pairs = edge_pairs.reshape(-1, 2)
    body_rest, body_normal = P[src], PN[src]
    for kind, iterations, lift in ((JACKET, 24, .013 if survivor else .011), (TROUSERS, 12, .008), (BOOT, 160, .013)):
        member = (vclass == kind) & (rim == 0)
        pairs = edge_pairs[member[edge_pairs[:, 0]] & member[edge_pairs[:, 1]]]
        degree = np.bincount(pairs.ravel(), minlength=count).astype(np.float32)
        moving = member & (degree > 0) & (edge > 0)

        def laplacian(values):
            acc = np.zeros_like(values)
            np.add.at(acc, pairs[:, 0], values[pairs[:, 1]])
            np.add.at(acc, pairs[:, 1], values[pairs[:, 0]])
            out = values.copy()
            out[moving] += .6 * (acc[moving] / degree[moving, None] - values[moving])
            return out
        # The lift is measured from a smoothed copy of the body so small bumps (nipples,
        # knuckles of the spine) don't print through; the real body only needs a thin clearance.
        reference = body_rest.copy()
        for _ in range(30):
            reference = laplacian(reference)
        for _ in range(iterations):
            co = laplacian(co)
            for base, clearance in ((reference, lift), (body_rest, .007)):
                height = ((co - base) * body_normal).sum(1)
                fix = moving & (height < clearance)
                co[fix] += body_normal[fix] * (clearance - height[fix])[:, None]
        if kind == JACKET:
            # Fabric spans hollows instead of following them: in thin horizontal slices pull the
            # torso front and back onto the slice's convex envelope (no pecs/sternum/spine).
            torso = moving & (np.abs(co[:, 0]) < .17 * s) & (co[:, 2] > .98 * s) & (co[:, 2] < 1.43 * s)
            out = co.copy()
            for z0 in np.arange(.98 * s, 1.43 * s, .005):
                window = co[torso & (np.abs(co[:, 2] - z0) < .012)]
                here = np.nonzero(torso & (np.abs(co[:, 2] - z0) <= .0025))[0]
                if len(window) < 6 or not len(here):
                    continue
                pts = sorted(map(tuple, window[:, :2]))
                envelopes = []
                for sign in (1, -1):
                    chain = []
                    for p in pts:
                        while len(chain) >= 2 and sign * ((chain[-1][0] - chain[-2][0]) * (p[1] - chain[-2][1]) - (chain[-1][1] - chain[-2][1]) * (p[0] - chain[-2][0])) <= 0:
                            chain.pop()
                        chain.append(p)
                    hx, hy = np.array(chain).T
                    envelopes.append(np.interp(co[here, 0], hx, hy))
                front, back = envelopes
                centre = window[:, 1].mean()
                w = np.clip((.15 * s - np.abs(co[here, 0])) / (.04 * s), 0, 1)
                target = np.where(co[here, 1] < centre, front, back)
                out[here, 1] += (target - co[here, 1]) * w
            co = out
            # Same in vertical slices down the front so the shirt falls straight off the chest.
            front_zone = torso & (co[:, 1] < -.03 * s) & (co[:, 2] > 1.0 * s) & (co[:, 2] < 1.4 * s)
            out = co.copy()
            for x0 in np.arange(-.15 * s, .15 * s, .005):
                window = co[front_zone & (np.abs(co[:, 0] - x0) < .012)]
                here = np.nonzero(front_zone & (np.abs(co[:, 0] - x0) <= .0025))[0]
                if len(window) < 6 or not len(here):
                    continue
                chain = []
                for p in sorted(map(tuple, window[:, [2, 1]])):
                    while len(chain) >= 2 and ((chain[-1][0] - chain[-2][0]) * (p[1] - chain[-2][1]) - (chain[-1][1] - chain[-2][1]) * (p[0] - chain[-2][0])) <= 0:
                        chain.pop()
                    chain.append(p)
                hz, hy = np.array(chain).T
                target = np.interp(co[here, 2], hz, hy)
                z = co[here, 2]
                w = np.clip(np.minimum(z - 1.0 * s, 1.4 * s - z) / (.04 * s), 0, 1)
                w *= np.clip((.15 * s - np.abs(co[here, 0])) / (.04 * s), 0, 1)
                out[here, 1] += np.minimum(0, target - co[here, 1]) * w
            co = out
        if kind == BOOT:
            # Toes would still show through a draped shell: snap the foot part of each boot
            # onto the convex hull of that foot, which gives a solid, closed toe box.
            for side in (-1, 1):
                foot = member & (np.sign(body_rest[:, 0]) == side) & (body_rest[:, 2] < .1 * s)
                hull_bm = bmesh.new()
                for p in co[foot & (body_rest[:, 2] < .075 * s)]:
                    hull_bm.verts.new(p)
                bmesh.ops.convex_hull(hull_bm, input=hull_bm.verts)
                tree = BVHTree.FromBMesh(hull_bm)
                hull_bm.free()
                for i in np.nonzero(foot)[0]:
                    w = min(1, max(0, (.1 * s - body_rest[i, 2]) / (.03 * s)))
                    hit = tree.find_nearest(Vector(co[i]))[0]
                    if hit is not None:
                        co[i] = co[i] + (np.array(hit) - co[i]) * w
            co[member, 2] = np.maximum(co[member, 2], 0)
            co[member & (body_normal[:, 2] < -.5), 2] = 0
    mesh.vertices.foreach_set("co", co.ravel())
    mesh.update()

    # UVs: each material keeps the MakeHuman layout (few, low-distortion islands with a consistent
    # up direction for fabric weave) but its own islands are repacked to fill a full texture.
    for obj in bpy.context.selected_objects:
        obj.select_set(False)
    bpy.context.view_layer.objects.active = body
    body.select_set(True)
    mesh.uv_layers.active = mesh.uv_layers["UVMap"]
    bpy.context.scene.tool_settings.use_uv_select_sync = True
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_mode(type="FACE")

    def select(kind):
        bpy.ops.mesh.select_all(action="DESELECT")
        edit = bmesh.from_edit_mesh(mesh)
        for face in edit.faces:
            face.select_set(face.material_index == kind)
        bmesh.update_edit_mesh(mesh)
    for kind in (*CLOTH, SKIN):
        select(kind)
        bpy.ops.uv.pack_islands(rotate=True, margin=.006)
    bpy.ops.object.mode_set(mode="OBJECT")

    # ---- texture painting in final UV space
    mesh.calc_loop_triangles()
    tris = mesh.loop_triangles
    tri_loops = np.empty(len(tris) * 3, np.int32)
    tris.foreach_get("loops", tri_loops)
    tri_loops = tri_loops.reshape(-1, 3)
    tri_mat = np.empty(len(tris), np.int32)
    tris.foreach_get("material_index", tri_mat)
    loop_vert = np.empty(len(mesh.loops), np.int32)
    mesh.loops.foreach_get("vertex_index", loop_vert)

    def uv_array(layer):
        values = np.empty(len(mesh.loops) * 2, np.float32)
        mesh.uv_layers[layer].data.foreach_get("uv", values)
        return values.reshape(-1, 2)
    uv_new, uv_old = uv_array("UVMap"), uv_array("MHUV")
    rest, rest_n = P[src], PN[src]

    def paint_attributes(kind, size, tile_m=None):
        loops = tri_loops[tri_mat == kind]
        verts = loop_vert[loops]
        uv = uv_new[loops]
        pos = rest[verts]
        tile = np.zeros_like(uv)
        if tile_m:
            disp = co[verts]
            area3 = np.linalg.norm(np.cross(disp[:, 1] - disp[:, 0], disp[:, 2] - disp[:, 0]), axis=1).sum()
            e1, e2 = uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]
            area_uv = np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]).sum()
            tile = uv * (math.sqrt(area3 / area_uv) / tile_m)
        data = np.concatenate([pos, rest_n[verts], uv_old[loops], tile, edge[verts][..., None]], -1)
        image, mask = ct.rasterize(size, uv, data)
        image = ct.dilate(image, mask)
        return {"pos": image[..., :3], "nrm": image[..., 3:6], "olduv": image[..., 6:8], "tile": image[..., 8:10], "edge": image[..., 10:11]}

    def ep(bone, end="head"):
        return np.array(tuple(endpoint(bone, end)), np.float32)

    skin_points = rest[vclass == SKIN]

    def on_skin(guess):
        return skin_points[np.argmin(np.linalg.norm(skin_points - guess, axis=1))]

    sides = sorted("LR", key=lambda side: ep(f"lowerarm01.{side}")[0])
    elbow, wrist = ep(f"lowerarm01.{sides[0]}"), ep(f"wrist.{sides[0]}")
    gash_mid = on_skin(elbow + (wrist - elbow) * .5 + np.array((0, -.08, .02), np.float32))
    gash_dir = (wrist - elbow) / np.linalg.norm(wrist - elbow)
    neck = ep("neck02")
    landmarks = {
        "scale": s,
        "eyes": [ep(f"eye.{side}") for side in "LR"],
        "mouth": np.array((0, -.133 * s, 1.569 * s), np.float32),
        "head_center": (ep("head") + ep("head", "tail")) * .5 + np.array((0, .01, 0), np.float32),
        "hands": [(ep(f"wrist.{side}") + ep(f"finger3-3.{side}", "tail")) * .5 for side in "LR"],
        "knees": [ep(f"lowerleg01.{side}") for side in "LR"],
        "armpits": [ep(f"upperarm01.{side}") + np.array((0, 0, -.07), np.float32) for side in "LR"],
        "fold_points": [ep(f"lowerarm01.{side}") for side in "LR"] + [ep(f"lowerleg01.{side}") for side in "LR"]
        + [ep(f"lowerleg01.{side}") * np.array((1, 1, 0), np.float32) + np.array((0, 0, .1), np.float32) for side in "LR"],
        "neck_wound": on_skin(neck + np.array((.1, -.04, .01), np.float32)),
        "forearm_wound": (gash_mid - gash_dir * .045 + np.array((0, -.004, 0), np.float32), gash_mid + gash_dir * .045 + np.array((0, -.004, 0), np.float32)),
    }

    folder = TEXTURES / model_name
    mh_skin = ct.load(INPUT / ("young_lightskinned_male_diffuse.png" if survivor else "middleage_lightskinned_male_diffuse.png"))
    save_set(folder, "skin", *ct.skin_textures(paint_attributes(SKIN, 1024), mh_skin, landmarks, survivor))
    del mh_skin

    def cloth_point(kind, guess):
        pts = rest[vclass == kind]
        return pts[np.argmin(np.linalg.norm(pts - np.asarray(guess, np.float32), axis=1))]

    def band(lo, hi, extra):
        return lambda pos: ct.smooth(lo - .004, lo, pos[..., 2]) * ct.smooth(hi + .004, hi, pos[..., 2]) * extra(pos)

    if survivor:
        specs = {
            JACKET: ("bi_stretch", 1024, dict(kind="jacket", recolor=(.6, .61, .58), contrast=1.25, folds=.8, bands=(
                band(1.185 * s, 1.215 * s, lambda pos: ct.smooth(.27 * s, .24 * s, np.abs(pos[..., 0]))),
                lambda pos: ct.smooth(.405 * s, .41 * s, np.abs(pos[..., 0])) * ct.smooth(.44 * s, .435 * s, np.abs(pos[..., 0])),
            ))),
            TROUSERS: ("stretch_poplin", 1024, dict(kind="trousers", recolor=(.25, .26, .22), contrast=1.2, dirt=.8)),
            BOOT: ("fabric_leather_02", 512, dict(kind="boot", recolor=(.2, .155, .11), contrast=1.1, rough_scale=.9)),
        }
    else:
        specs = {
            JACKET: ("caban", 1024, dict(kind="jacket", recolor=(.34, .35, .3), contrast=1.6, hem_fray=1, tears=(
                (cloth_point(JACKET, (.12 * s, -.2, 1.0 * s)), .03),
                (cloth_point(JACKET, (-.2 * s, -.12, 1.28 * s)), .022),
                (cloth_point(JACKET, (ep(f"lowerarm01.{sides[1]}")[0], -.1, 1.38 * s)), .025),
            ))),
            TROUSERS: ("denim_fabric_04", 1024, dict(kind="trousers", gain=.6, desaturate=.4, hem_fray=1, dirt=1.2, tears=(
                (cloth_point(TROUSERS, landmarks["knees"][0] + np.array((0, -.1, 0), np.float32)), .035),
                (cloth_point(TROUSERS, (-.12 * s, -.12, .62 * s)), .018),
            ))),
            BOOT: ("brown_leather", 512, dict(kind="boot", gain=.62, dirt=1.3)),
        }
    for kind, (asset, size, spec) in specs.items():
        attrs = paint_attributes(kind, size, .27)
        save_set(folder, ("jacket", "trousers", "boots")[kind], *ct.cloth_textures(attrs, fabric(asset, 1024), spec, landmarks, survivor))
    eye_rgb = ct.eye_texture(INPUT / "brown_eye.png", 256, not survivor)
    save_set(folder, "eyes", eye_rgb, np.full(eye_rgb.shape, (.5, .5, 1.0), np.float32), ct.orm(np.full(eye_rgb.shape[:2], .1, np.float32)))

    for mat_name, stem, strength in (("Jacket", "jacket", 1), ("Trousers", "trousers", 1), ("Scuffed boot leather", "boots", 1), ("Skin", "skin", .8), ("Eyes", "eyes", 1)):
        mat = textured_material(mat_name, folder, stem, strength)
        mat.use_backface_culling = stem in ("skin", "eyes")
        mesh.materials.append(mat)
    mesh.uv_layers.remove(mesh.uv_layers["MHUV"])
    for key in ("src", "rim", "edge"):
        mesh.attributes.remove(mesh.attributes[key])

    # MakeHuman lets the arm bones pull on the pectorals; with the arms lowered from the
    # rest pose that bunches the chest into bulges, so the inner chest follows the ribcage only.
    for k, p in enumerate(points):
        if 1.0 * s < p.z < 1.47 * s:
            keep_arm = min(1, max(0, (abs(p.x) - .08 * s) / (.08 * s)))
            values = weights[k]
            for bone_name in [b for b in values if b.startswith(("Shoulder", "UpperArm"))]:
                moved = values[bone_name] * (1 - keep_arm)
                values[bone_name] -= moved
                values["Chest"] = values.get("Chest", 0) + moved

    groups = {bone.name: body.vertex_groups.new(name=bone.name) for bone in rig_data.bones}
    for i in range(count):
        values = weights[src[i]]
        strongest = sorted(values.items(), key=lambda item: -item[1])[:4]
        total = sum(weight for _, weight in strongest)
        if total <= 0:
            raise ValueError(f"Unweighted body vertex: {all_refs[src[i]]}")
        for bone_name, weight in strongest:
            groups[bone_name].add([i], weight / total, "REPLACE")
    body.parent = rig
    armature = body.modifiers.new("Skin", "ARMATURE")
    armature.object = rig

    def bone_parent(obj, name):
        bone = rig.pose.bones[name]
        obj.parent = rig
        obj.parent_type = "BONE"
        obj.parent_bone = name
        obj.matrix_parent_inverse = (rig.matrix_world @ bone.matrix @ Matrix.Translation((0, bone.length, 0))).inverted()

    if survivor:
        canvas = fabric("rough_linen", 512)
        for stem, rgb in (("canvas", (.31, .31, .26)), ("canvas_flap", (.37, .36, .29)), ("webbing", (.17, .18, .16))):
            arm = canvas["arm"][..., 1] + .05
            save_set(folder, stem, ct.tiled_fabric(canvas, rgb, 1.3), canvas["nor"], ct.orm(arm))
        pack_cloth = textured_material("Dusty canvas", folder, "canvas")
        pack_flap = textured_material("Canvas reinforcement", folder, "canvas_flap")
        webbing = textured_material("Woven harness", folder, "webbing")
        buckle = material("Dark alloy", (.26, .27, .25), .51, .42)

        def pouch(name, center, size, rounding, mat):
            bpy.ops.mesh.primitive_cube_add(size=1, location=center)
            obj = bpy.context.object
            obj.name = name
            obj.dimensions = size
            bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
            bevel = obj.modifiers.new("Tailored corners", "BEVEL")
            bevel.width, bevel.segments = rounding, 4
            obj.modifiers.new("Corner normals", "WEIGHTED_NORMAL")
            for modifier in list(obj.modifiers):
                bpy.ops.object.modifier_apply(modifier=modifier.name)
            box_uv(obj, .14)
            obj.data.materials.append(mat)
            bone_parent(obj, "Chest")

        pouch("Canvas rucksack", (0, .144, 1.275), (.314, .151, .411), .044, pack_cloth)
        pouch("Rain flap", (0, .179, 1.424), (.323, .163, .145), .033, pack_flap)
        pouch("Front utility pocket", (.021, .226, 1.190), (.236, .086, .163), .022, pack_flap)
        for side in (-1, 1):
            x = side * .107
            strap_points = [(x, y, z) for y, z in [
                (.18, 1.28), (.169, 1.45), (.099, 1.511), (.017, 1.517), (-.085, 1.510),
                (-.142, 1.468), (-.179, 1.398), (-.174, 1.315), (-.143, 1.218), (-.072, 1.159), (.141, 1.122),
            ]]
            strip = [(x + dx, y, z) for x, y, z in strap_points for dx in (-.020, .020)]
            strap = mesh_object("Shoulder webbing", strip, [(i, i+1, i+3, i+2) for i in range(0, len(strip)-2, 2)])
            strap.data.materials.append(webbing)
            thickness = strap.modifiers.new("Webbing thickness", "SOLIDIFY")
            thickness.thickness = .004
            bpy.context.view_layer.objects.active = strap
            bpy.ops.object.modifier_apply(modifier=thickness.name)
            box_uv(strap, .14)
            bone_parent(strap, "Chest")
            pouch("Flap strap", (x, .267, 1.380), (.025, .009, .102), .004, webbing)
            pouch("Flap buckle", (x, .273, 1.337), (.037, .016, .031), .005, buckle)

    def turn(bone, x=0, y=0, z=0, order="XYZ"):
        rest = bone.bone.matrix_local.to_quaternion()
        bone.rotation_quaternion = rest.inverted() @ Euler(tuple(map(math.radians, (x, y, z))), order).to_quaternion() @ rest

    def pose(stride, lift, amount, reach=0, recoil=0):
        bones = rig.pose.bones
        if survivor:
            turn(bones["Pelvis"], 1 + 4 * amount, 0, stride * 3 * amount)
            bones["Pelvis"].location = bones["Pelvis"].bone.matrix_local.to_3x3().inverted() @ Vector((0, 0, .011 + lift * amount))
            turn(bones["Abdomen"], 1 + 4 * amount, 0, -stride * 2 * amount)
            turn(bones["Chest"], 1 + 3 * amount, 0, -stride * 4 * amount)
            turn(bones["Head"], -4 * amount, 0, stride * -.8)
            for side, sign in (("L", 1), ("R", -1)):
                swing = sign * stride
                turn(bones[f"Hip.{side}"], 0, sign * 2)
                turn(bones[f"Thigh.{side}"], swing * 34 * amount, sign * -6)
                turn(bones[f"Shin.{side}"], -3 - max(0, -swing) * 55 * amount)
                turn(bones[f"Foot.{side}"], max(0, -swing) * 15 * amount)
                turn(bones[f"UpperArm.{side}"], -7 - swing * 17 * amount, sign * -38)
                turn(bones[f"Forearm.{side}"], -5 + max(0, swing) * 12 * amount, 0, sign * 5)
                turn(bones[f"Hand.{side}"], 2, sign * 14)
                for finger in range(1, 6):
                    turn(bones[f"Finger{finger}.{side}"], -16, sign * (10 + finger))
            return
        turn(bones["Pelvis"], 1 + 4 * reach, stride * 1.2, 2.8 * stride)
        bones["Pelvis"].location = bones["Pelvis"].bone.matrix_local.to_3x3().inverted() @ Vector((0, 0, .032 + lift))
        turn(bones["Abdomen"], 5 + reach * 9, 0, -2.7 * stride)
        turn(bones["Chest"], 10 + reach * 14, -2 - stride * 2, -4 * stride)
        turn(bones["Neck"], -3, 0, 0)
        turn(bones["Head"], -6 - recoil * 10, 8 - stride * 5, -6)
        turn(bones["Jaw"], 6 + reach * 9)
        for side, sign in (("L", 1), ("R", -1)):
            def rotate(key, x=0, y=0, z=0, order="XYZ"):
                turn(bones[f"{key}.{side}"], x, y, z, order)

            swing = stride * sign
            rotate("Hip", 0, sign * 2)
            rotate("Thigh", swing * (22 if sign == 1 else 19) * amount - 3 - reach * 7, sign * -6)
            rotate("Shin", -6 - max(0, -swing) * 34 * amount - reach * 7)
            rotate("Foot", max(0, -swing) * 10 * amount, 0, sign * 3)
            rotate("Shoulder", reach * -5, sign * (1 - 4 * reach))
            rotate("UpperArm", -11 - reach * (59 if sign == 1 else 43) - swing * 15 * amount, sign * (-35 + 6 * reach), sign * (8 - 7 * reach), "ZYX")
            rotate("Forearm", 16 + min(0, swing) * 12 * amount - reach * 15, 0, sign * (-9 - 18 * reach))
            rotate("Hand", 4 + reach * 9, sign * 9)
            for finger in range(1, 6):
                rotate(f"Finger{finger}", -10 + 7 * reach, sign * (7 + finger), 4 if finger == 1 else 0)

    actions = {
        "Idle": [(1, 0, -.022, 0), (19, .12, -.014, 0), (37, 0, -.022, 0), (55, -.13, -.025, 0), (73, 0, -.022, 0)],
        "Walk": [
            (1 + frame, math.cos(frame / 30 * math.tau), -.025 - .013 * math.cos(frame / 15 * math.tau), 1)
            for frame in (0, 4, 8, 12, 15, 19, 23, 27, 30)
        ],
        "Lunge": [
            (1, 0, -.030, 0, .38, 0), (4, .10, -.058, 0, 1, .2),
            (9, .1, -.063, 0, .74, .6), (19, -.22, -.046, 0, .22, .1), (29, 0, -.022, 0, 0, 0),
        ],
    }
    if survivor:
        del actions["Lunge"]
    rig.animation_data_create()
    for name, samples in actions.items():
        action = bpy.data.actions.new(name)
        action.use_fake_user = True
        rig.animation_data.action = action
        for frame, *parameters in samples:
            pose(*parameters)
            for bone in rig.pose.bones:
                bone.keyframe_insert("rotation_quaternion", frame=frame, group=bone.name)
            rig.pose.bones["Pelvis"].keyframe_insert("location", frame=frame, group="Pelvis")
    rig.animation_data.action = bpy.data.actions["Idle"]
    bpy.context.scene.frame_end = 73
    bpy.context.scene.frame_set(1)
    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    export(model_name, animated=True, textured=True)


def pistol():
    new_scene()
    rng = random.Random(12)
    oxide = material("Oxide coated steel", (.24, .26, .26), .38, .62)
    edge = material("Burnished bevels", (.34, .35, .34), .34, .70)
    polymer = material("Textured charcoal polymer", (.13, .14, .14), .79)
    recessed = material("Dark recesses", (.07, .073, .071), .82)
    optic = material("Paint inset", (.65, .63, .49), .64)
    fabric = material("Desaturated field jacket", (.34, .35, .30), .88, vertex_color=True)
    glove = material("Worn leather over canvas", (.21, .22, .19), .84, vertex_color=True)
    stitching = material("Thread and binding", (.31, .30, .24), .91)
    root = bpy.data.objects.new("weapon-body", None)
    bpy.context.collection.objects.link(root)

    def finish(obj, mat, parent=root):
        obj.parent = parent
        obj.data.materials.append(mat)
        return obj

    def bevel(obj, width, segments=2):
        mod = obj.modifiers.new("Catchlight bevel", "BEVEL")
        mod.width = width
        mod.segments = segments
        obj.modifiers.new("Weighted corner normals", "WEIGHTED_NORMAL")

    def prism(name, profile, half_width, mat, rounding=.002):
        # Side profile coordinates are (depth, height) in metres.
        n = len(profile)
        obj = mesh_object(name, [(side * half_width, y, z) for side in (-1, 1) for y, z in profile],
                          [tuple(reversed(range(n))), tuple(range(n, 2*n))] +
                          [(i, (i+1) % n, (i+1) % n+n, i+n) for i in range(n)])
        bevel(obj, rounding)
        return finish(obj, mat)

    def block(name, x, depth, height, w, d, h, mat, rounding=.0007, rotation=0):
        points = [(a*w/2, b*d/2, c*h/2) for c in (-1, 1) for a, b in ((-1,-1),(1,-1),(1,1),(-1,1))]
        obj = mesh_object(name, points, [(3,2,1,0),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)])
        obj.location = (x, depth, height)
        obj.rotation_euler.x = rotation
        bevel(obj, rounding)
        return finish(obj, mat)

    prism("Milled slide", [(.081,-.010),(.088,-.018),(.274,-.018),(.282,-.011),(.282,.011),(.261,.023),(.087,.023),(.080,.014)], .0171, oxide, .003)
    prism("Polymer frame", [(.081,-.031),(.106,-.112),(.152,-.112),(.173,-.053),(.204,-.043),(.268,-.035),(.269,-.014),(.092,-.015)], .0187, polymer, .004)
    prism("Flared grip shoe", [(.103,-.110),(.108,-.123),(.153,-.123),(.158,-.111)], .0195, polymer)
    prism("Trigger guard", [(.159,-.075),(.185,-.076),(.219,-.063),(.225,-.038),(.216,-.038),(.209,-.059),(.183,-.068),(.160,-.065)], .0106, polymer, .0014)
    prism("Inert display trigger", [(.178,-.059),(.190,-.047),(.192,-.041),(.184,-.041),(.177,-.051),(.173,-.058)], .0042, oxide, .0007)
    block("Port recess", .011, .150, .0219, .012, .035, .0034, recessed)
    block("Extractor", .0173, .150, .0105, .0016, .024, .0031, edge)
    block("Front sight", 0, .260, .0257, .0071, .0099, .0092, polymer)
    block("Front sight inset", 0, .25488, .0286, .0024, .00085, .0023, optic, .00015)
    block("Rear sight foot", 0, .094, .023, .028, .012, .006, oxide)
    for side in (-1, 1):
        block("Notch", side * .0095, .093, .0275, .009, .011, .010, polymer)
        block("Rear sight inset", side * .0095, .0874, .03, .0022, .0006, .0017, optic, .00012)
        block("Slide catch", side * .019, .13, -.026, .004, .022, .0044, oxide)
        block("Takedown pin", side * .0185, .169, -.028, .0025, .004, .004, edge)
        for i in range(7):
            block("Cocked slide serration", side * .01693, .091 + i * .0052, .001, .0011, .0017, .025, recessed, .00025, -.22)
        for i in range(4):
            block("Front slide serration", side * .01693, .241 + i * .0052, -.002, .001, .0016, .020, recessed, .0002, -.22)
        for _ in range(29):
            d, z = rng.uniform(.097, .273), rng.uniform(-.012, .018)
            block("Finish wear", side * .01712, d, z, .00023, rng.uniform(.0006, .0036), rng.uniform(.00023, .00056), edge, .00007, rng.uniform(-.4,.4))
    for radius, y, mat in ((.0097, .283, edge), (.0062, .2838, recessed)):
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=radius, depth=.0019, location=(0,y,.003), rotation=(math.pi/2,0,0))
        finish(bpy.context.object, mat)

    def sweep(name, rings, mat, sides=12, parent=None):
        points = []
        for i, (center, width, depth) in enumerate(rings):
            center = Vector(center)
            tangent = Vector(rings[min(i+1, len(rings)-1)][0]) - Vector(rings[max(0, i-1)][0])
            tangent.normalize()
            axis = Vector((0, 1, 0)).cross(tangent).normalized()
            normal = tangent.cross(axis)
            for j in range(sides):
                a = j * math.tau / sides
                perturb = 1 + noise.noise_vector((i * .71, math.cos(a), math.sin(a)))[0] * .10
                points.append(center + perturb * (axis * width * math.cos(a) + normal * depth * math.sin(a)))
        faces = [tuple(reversed(range(sides)))]
        for i in range(len(rings)-1):
            for j in range(sides):
                k = (j+1) % sides
                faces.append((i*sides+j, i*sides+k, (i+1)*sides+k, (i+1)*sides+j))
        faces.append(tuple((len(rings)-1)*sides + j for j in range(sides)))
        obj = finish(mesh_object(name, points, faces), mat, parent)
        for face in obj.data.polygons:
            face.use_smooth = True
        if mat in (fabric, glove):
            color = obj.data.color_attributes.new(name="Albedo", type="BYTE_COLOR", domain="CORNER")
            base = (.36,.36,.30) if mat == fabric else (.24,.24,.20)
            for loop in obj.data.loops:
                p = points[loop.vertex_index]
                tone = 1 + .28 * noise.fractal(p*170, 1, 2, 3, noise_basis="PERLIN_ORIGINAL")
                color.data[loop.index].color_srgb = tuple(tone*c for c in base) + (1,)

    sleeve = [
        ((.127,-.25,-.265),.056,.047), ((.114,-.168,-.225),.051,.045), ((.091,-.073,-.178),.043,.038),
        ((.071,-.034,-.156),.046,.037), ((.054,.025,-.119),.035,.030), ((.046,.046,-.108),.033,.028),
    ]
    support = [
        ((-.185,-.25,-.286),.054,.046), ((-.144,-.142,-.234),.052,.044), ((-.106,-.053,-.179),.041,.037),
        ((-.088,-.022,-.164),.045,.039), ((-.058,.033,-.131),.032,.030), ((-.051,.056,-.118),.034,.028),
    ]
    for name, rings in (("Right sleeve", sleeve), ("Left sleeve", support)):
        sweep(name, rings, fabric)
        start = Vector(rings[-1][0])
        sweep(f"{name} cuff", [(start-Vector((0,.016,.009)),.036,.031),(start,.035,.030),(start+Vector((0,.013,.005)),.033,.028)], stitching)
    for side, z in ((1, -.083), (-1, -.101)):
        sweep("Glove palm", [
            ((side*.045,.049,z-.023),.029,.026),((side*.037,.075,z-.012),.033,.030),
            ((side*.027,.111,z),.033,.028),((side*.022,.132,z+.011),.027,.023),
        ], glove)
        for i in range(4):
            finger_h = z + .024 - i*.019
            depth = .137 - i*.006
            sweep("Curled digit", [
                ((side*.032,depth-.017,finger_h),.012,.013),((side*.030,depth+.005,finger_h),.012,.011),
                ((side*.017,depth+.020,finger_h-.006),.0105,.010),((side*.002,depth+.021,finger_h-.011),.009,.008),
                ((-side*.013,depth+.009,finger_h-.014),.006,.005),
            ], glove, 10)
        sweep("Thumb over frame", [
            ((side*.042,.075,z+.007),.015,.014),((side*.032,.093,z+.034),.014,.013),
            ((side*.026,.122,z+.040),.012,.010),((side*.013,.142,z+.034),.006,.006),
        ], glove, 10)
    tip = bpy.data.objects.new("Muzzle", None)
    bpy.context.collection.objects.link(tip)
    tip.parent = root
    tip.location = (0, .287, .003)

    bpy.ops.object.select_all(action="DESELECT")
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
            for modifier in list(obj.modifiers):
                bpy.ops.object.modifier_apply(modifier=modifier.name)
            obj.select_set(False)
    buckets = {}
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH" and obj.parent == root:
            buckets.setdefault(obj.data.materials[0], []).append(obj)
    for mat, objects in buckets.items():
        # Coalesce the machined parts without including the first-person sleeves in weapon bounds.
        for obj in objects:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
        bpy.ops.object.join()
        objects[0].name = mat.name
        objects[0].select_set(False)
    export("p12-viewmodel")


if "--survivor-only" not in ARGS:
    organic_model()
if "--infected-only" not in ARGS:
    organic_model(survivor=True)
if WITH_PISTOL:
    pistol()
