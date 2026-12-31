"""Build the first-person arms and their material atlas from the glove footage."""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

import build_viewmodels as bv
import bpy  # initialized by build_viewmodels before it imports bmesh
from mathutils import Vector


ATLAS_SIZE = 1024
TILE = ATLAS_SIZE // 2
INSET = 12


def extract_patch(video, time, bounds):
    from imageio_ffmpeg import read_frames

    frames = read_frames(str(video), input_params=["-ss", str(time)])
    try:
        info = next(frames)
        image = Image.frombytes("RGB", info["size"], next(frames)).convert("L")
    finally:
        frames.close()
    w, h = image.size
    left, top, right, bottom = bounds
    return image.crop((round(left * w / 430), round(top * h / 764),
                       round(right * w / 430), round(bottom * h / 764)))


def make_atlas(video):
    knit = extract_patch(video, 4.1, (257, 577, 323, 643))
    grip = extract_patch(video, 32.1, (103, 539, 181, 617))
    coating = extract_patch(video, 4.1, (225, 148, 255, 179))
    sources = (
        (knit, (76, 81, 96), 1.20, 0.40, 234),
        (grip, (44, 49, 54), 1.45, 1.00, 202),
        (coating, (128, 135, 133), 0.95, 0.26, 168),
        (knit.rotate(90), (55, 68, 70), 0.30, 0.08, 232),
    )
    atlases = {key: Image.new("RGB", (ATLAS_SIZE, ATLAS_SIZE)) for key in ("color", "normal", "roughness")}
    for tile, (patch, tint, contrast, bump, roughness) in enumerate(sources):
        # Subtract broad changes in illumination before using the fabric as a material.
        detail = (np.asarray(patch, dtype=np.float32) -
                  np.asarray(patch.filter(ImageFilter.GaussianBlur(patch.width / 11)), dtype=np.float32)) / 255
        period = 90 if tile == 1 else 60 if tile == 3 else 112
        detail = np.asarray(Image.fromarray(detail).resize((period, period), Image.Resampling.LANCZOS))
        reflected = np.block([[detail, detail[:, ::-1]], [detail[::-1], detail[::-1, ::-1]]])
        repeats = (TILE + len(reflected) - 1) // len(reflected)
        detail = np.tile(reflected, (repeats, repeats))[:TILE, :TILE]
        albedo = np.clip(np.array(tint) + 255 * contrast * detail[:, :, None], 0, 255)
        if tile == 3:
            v, u = (np.indices(detail.shape) - INSET) / (TILE - 2 * INSET)
            binding = (v < .105)
            fine_seam = np.exp(-((u - .23) / .007) ** 2) + np.exp(-((u - .73) / .007) ** 2)
            row = np.exp(-((v - .108) / .005) ** 2)
            stitch = (((u * 150) % 1) < .62) * row
            albedo += (11 * stitch - 12 * fine_seam - 10 * binding)[:, :, None]
            tab = (v > .042) & (v < .076) & (u > .29) & (u < .36)
            albedo[tab] = np.array([110, 74, 44]) + 255 * contrast * detail[tab, None]
            detail = detail + .07 * (stitch - fine_seam - row)
        dy, dx = np.gradient(detail)
        normal = np.stack((-dx * 9 * bump, dy * 9 * bump, np.ones_like(dx)), axis=2)
        normal = normal / np.linalg.norm(normal, axis=2, keepdims=True)
        rough = np.repeat(np.clip(roughness - 100 * detail[:, :, None], 0, 255), 3, axis=2)
        origin = (tile % 2 * TILE, tile // 2 * TILE)
        for key, pixels in (("color", albedo), ("normal", (normal * 0.5 + 0.5) * 255), ("roughness", rough)):
            atlases[key].paste(Image.fromarray(pixels.astype(np.uint8)), origin)
    for key, image in atlases.items():
        image.save(bv.OUT.parent / "materials" / f"viewmodel-{key}.jpg", quality=91, subsampling=0, optimize=True)


def atlas_uv(tile, u, v):
    x = tile % 2 * TILE + INSET + np.clip(u, 0, 1) * (TILE - 2 * INSET)
    y = tile // 2 * TILE + INSET + np.clip(v, 0, 1) * (TILE - 2 * INSET)
    return x / ATLAS_SIZE, 1 - y / ATLAS_SIZE


def assign_surface(glove, sleeve, arm):
    mesh = glove.data
    points = np.empty((len(mesh.vertices), 3), np.float32)
    mesh.attributes["scan_rest"].data.foreach_get("vector", points.ravel())
    space = np.asarray((arm.Xr, arm.Yr, arm.Zr))
    points = (points - np.asarray(arm.Wr)) @ space.T
    low, span = points.min(axis=0), np.ptp(points, axis=0)
    palmar = mesh.attributes["palm"].data
    tips = mesh.attributes["tip"].data
    uv = mesh.uv_layers.new(name="ScanAtlas")
    for face in mesh.polygons:
        ids = list(face.vertices)
        region = 2 if sum(tips[i].value for i in ids) > 0.5 * len(ids) else (
            1 if sum(palmar[i].value for i in ids) > 0.47 * len(ids) else 0)
        a, b, c = points[ids[:3]]
        n = np.cross(b - a, c - a)
        lateral = 2 if abs(n[0]) > abs(n[2]) else 0
        for i, loop in zip(ids, face.loop_indices):
            p = (points[i] - low) / span
            uv.data[loop].uv = atlas_uv(region, p[lateral], 1 - p[1])

    mesh = sleeve.data
    wrist = arm.X["wrist"] @ arm.Wr
    axis = (arm.elbow - wrist).normalized()
    side = axis.cross(Vector((0, 0, 1))).normalized()
    out = side.cross(axis)
    along = [(v.co - wrist).dot(axis) for v in mesh.vertices]
    turns = [np.arctan2((v.co - wrist).dot(out), (v.co - wrist).dot(side)) / (2 * np.pi) + .5
             for v in mesh.vertices]
    near = min(along)
    length = max(along) - near
    uv = mesh.uv_layers.new(name="ScanAtlas")
    for face in mesh.polygons:
        seam = np.ptp([turns[i] for i in face.vertices]) > .5
        for i, loop in zip(face.vertices, face.loop_indices):
            u = turns[i]
            if seam:
                u = 0 if u < .5 else 1
            uv.data[loop].uv = atlas_uv(3, u, (along[i] - near) / length)


def reload_pose(arm, hold, point, direction, back, flex):
    arm.cup = 0.35
    arm.flex = {i: list(flex) for i in range(2, 6)}
    arm.splay = {2: -7, 3: -1, 4: 2, 5: 5}
    arm.thumb = dict(roll=-24, flex0=13, swing=2, flex=[19, 15])
    rotation = arm.hand_rotation(direction, back)
    wrist = Vector(point) - rotation @ (arm.head["finger3-1"] - arm.Wr)
    arm.pose(hold["shoulder"], wrist, direction, back, hold["pole"])


def build_pair(asset_name, poses, body, material, reload, support_extension=0):
    bvh = bv.bvh_of(body)
    mats = {"glove": material, "jacket": material}
    root = bv.link(bpy.data.objects.new(asset_name, None))
    right = bv.posed_arm(1, poses["right"], bvh, 11)
    right_arm = bv.build_arm(right, mats, f"{asset_name}Grip", 11, surface=assign_surface)
    right_arm.name = f"{asset_name}Grip"
    right_arm.parent = root
    left = bv.posed_arm(-1, poses["left"], bv.bvh_of([*body, right_arm]), 12)
    if support_extension:
        sleeve = left.gs[1]["P"]
        elbow = np.asarray(left.head["lowerarm01"])
        upper_arm = np.asarray(left.head["upperarm01"]) - elbow
        length = np.linalg.norm(upper_arm)
        direction = upper_arm / length
        # Keep the sleeve opening off camera without changing the elbow or wrist pose.
        shoulder = bv.smoothstep(0, length, (sleeve - elbow) @ direction)
        sleeve += shoulder[:, None] * direction * support_extension
    support = bv.build_arm(left, mats, f"{asset_name}Support", 12, surface=assign_surface)
    support.name = f"{asset_name}Support"
    support.parent = root
    support.shape_key_add(name="Basis")
    for key, point, direction, back, flex in reload:
        reload_pose(left, poses["left"], point, direction, back, flex)
        posed = bv.build_arm(left, mats, f"tmp-{key}", 12)
        if len(posed.data.vertices) != len(support.data.vertices):
            raise RuntimeError(f"{key} changed the topology of {asset_name}")
        coords = np.empty(len(posed.data.vertices) * 3, np.float32)
        posed.data.vertices.foreach_get("co", coords)
        support.shape_key_add(name=key).data.foreach_set("co", coords)
        bpy.data.objects.remove(posed, do_unlink=True)
    return root


def build_viewmodels():
    bv.FAST = True
    bv.reset()
    material = bpy.data.materials.new("Scan atlas")
    material.use_nodes = True
    bpy.ops.import_scene.gltf(filepath=str(bv.OUT / "p12-viewmodel.glb"))
    pistol = bpy.data.objects["weapon-body"]
    pistol_parts = [obj for obj in bv.all_children(pistol) if obj.type == "MESH"]
    bpy.context.view_layer.update()
    p12 = build_pair("P12Arms", bv.PISTOL_POSE, pistol_parts, material, (
        ("Reach", (-.135, .143, -.205), (.63, .65, .42), (-.69, .1, .62), (22, 26, 18)),
        ("Seat", (-.049, .119, -.169), (.30, .64, .65), (-.90, .24, .1), (32, 43, 22)),
    ))

    # These contact volumes follow the two grips of the in-game AR-4.
    ar4_parts = [
        bv.box("grip-reference", (0, .101, -.103), (.044, .05, .10)),
        bv.box("foregrip-reference", (0, .4275, -.031), (.062, .275, .08)),
    ]
    bpy.context.view_layer.update()
    ar4_pose = dict(bv.RIFLE_POSE)
    ar4_pose["right"] = dict(ar4_pose["right"], mcp=(.026, .126, -.083))
    # Palm cups the underside of the handguard with the wrist nearly in line with the forearm.
    ar4_pose["left"] = dict(ar4_pose["left"], mcp=(-.01, .41, -.103), direction=(.55, .83, -.05), back=(-.5, .05, -.86),
                            thumb=dict(roll=10, flex0=-14, swing=-6, flex=[4, 4]))
    ar4 = build_pair("AR4Arms", ar4_pose, ar4_parts, material, (
        ("Reach", (-.132, .248, -.211), (.57, .68, .43), (-.74, .08, .63), (20, 28, 18)),
        ("Seat", (-.062, .235, -.145), (.56, .70, .45), (-.91, .28, .14), (38, 40, 23)),
    ), support_extension=.17)
    bv.export_glb(bv.OUT / "viewmodel-arms.glb", [node for root in (p12, ar4) for node in bv.all_children(root)])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path, help="The original spread-glove recording (IMG_0841.MOV)")
    args = parser.parse_args()
    make_atlas(args.video)
    build_viewmodels()
