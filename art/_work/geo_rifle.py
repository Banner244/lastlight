import sys, time
sys.path.insert(0, r"C:\Users\waraw\Documents\projects\project shoot\art")
import bpy
import build_viewmodels as bv
from pathlib import Path
bv.PREVIEW_DIR = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\_work\prev")
t=time.time()
bv.reset()
M = {k: bv.simple_material(k, c, r, m) for k, c, r, m in (
    ("anod", (0.03,0.03,0.033,1), 0.45, 0.4), ("anod_hg", (0.03,0.03,0.03,1), 0.5, 0.4), ("optic", (0.02,0.02,0.02,1), 0.4, 0.4),
    ("steel", (0.06,0.06,0.06,1), 0.5, 0.8), ("poly_fde", (0.2,0.15,0.09,1), 0.7, 0), ("poly_black", (0.03,0.03,0.03,1), 0.7, 0),
    ("rubber", (0.02,0.02,0.02,1), 0.9, 0))}
parts, muzzle = bv.build_rifle(M)
print("built", len(parts), time.time()-t, sum(bv.tri_count(p) for p in parts))
root = bpy.data.objects.new("root", None); bpy.context.scene.collection.objects.link(root)
for p in parts: p.parent = root
for p in parts: bv.finish_normals(p)
bv.preview_set("rifle-geo", root, "rifle")
print("done", time.time()-t)
bv.setup_world()
bv.render_view(bv.PREVIEW_DIR / "rifle-geo-close-r.png", (0.30, 0.0, 0.06), (0, 0.09, -0.05), lens=40)
bv.render_view(bv.PREVIEW_DIR / "rifle-geo-close-l.png", (-0.30, 0.0, 0.06), (0, 0.09, -0.05), lens=40)
