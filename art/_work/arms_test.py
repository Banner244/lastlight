import sys
from pathlib import Path
sys.path.insert(0, r"C:\Users\waraw\Documents\projects\project shoot\art")
import bpy  # noqa
import build_viewmodels as bv
from mathutils import Vector

kind = sys.argv[sys.argv.index("--kind") + 1] if "--kind" in sys.argv else "rifle"
cache = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\_work") / f"{kind}_cache.blend"
out = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\_work\prev")
bv.reset()
if cache.exists():
    with bpy.data.libraries.load(str(cache)) as (src, dst):
        dst.objects = src.objects
    for o in dst.objects:
        bv.link(o)
    body = dst.objects[0]
else:
    if kind == "rifle":
        M = bv.rifle_materials()
        parts, muzzle = bv.build_rifle(M)
        for p in parts:
            bv.finish_normals(p)
        body = parts[0]
        bv.join_into(body, parts[1:])
    else:
        body, muzzle, top = bv.build_pistol_body()
        print("SIGHT", top)
    body.name = "body"
    bpy.data.libraries.write(str(cache), {body}, fake_user=True)
pose = bv.RIFLE_POSE if kind == "rifle" else bv.PISTOL_POSE
arm = bv.build_arms(pose, [body], "t")
print("arm tris", bv.tri_count(arm), "body", bv.tri_count(body))
bv.setup_world()
c = Vector((0.0, 0.0, -0.06)) if kind == "rifle" else Vector((0, 0.05, -0.06))
L = Vector((0.0, 0.33, -0.05))
views = {
    "rg": ((0.32, 0.02, -0.02), c),
    "rgb": ((0.2, 0.15, -0.3), c),
    "lg": ((-0.3, 0.05, 0.0), c),
}
if kind == "rifle":
    views.update({"lh": ((-0.28, 0.25, 0.05), L), "lhb": ((0.15, 0.35, -0.3), L), "top": ((0.05, 0.1, 0.45), Vector((0, 0.15, -0.05))), "lfront": ((0.02, 0.62, -0.02), Vector((0, 0.38, -0.04))), "rback": ((0.0, -0.25, -0.02), Vector((0, 0.05, -0.08)))})
else:
    views.update({"top": ((0.02, -0.1, 0.35), c), "front": ((0.1, 0.45, -0.05), c)})
only = sys.argv[sys.argv.index("--views") + 1].split(",") if "--views" in sys.argv else list(views)
for k in only:
    loc, tgt = views[k]
    bv.render_view(out / f"t-{kind}-{k}.png", loc, tgt, lens=40, res=(800, 600))
if "--game" in sys.argv:
    root = bv.link(bpy.data.objects.new("root", None))
    body.parent = root
    arm.parent = root
    bv.preview_set(f"t-{kind}", root, kind)
