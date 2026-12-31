import sys
sys.path.insert(0, r"C:\Users\waraw\Documents\projects\project shoot\art")
import bpy  # noqa
import build_viewmodels as bv
from mathutils import Vector
from pathlib import Path
out = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\_work\prev")
bv.reset()
A = bv.arm_materials()
for side, x in ((1, 0.12), (-1, -0.12)):
    arm = bv.MHArm(side)
    arm.gs = bv.glove_and_sleeve(arm, 1)
    print("side", side, "Yr", arm.Yr, "Zr", arm.Zr, "Xr", arm.Xr, "thumb tip", arm.tail["finger1-3"] - arm.Wr)
    arm.flex = {f: [40, 30, 20] for f in range(2, 6)}
    arm.splay = {2: -8, 3: 0, 4: 0, 5: 8}
    arm.thumb = dict(roll=0, flex0=20, swing=0, flex=[20, 20])
    arm.pose((x, -0.55, 0.0), (x, 0.0, 0.0), (0, 1, 0), (0, 0, 1), (0, 0, -1))
    bv.build_arm(arm, A, f"c{side}", 1)
bv.setup_world()
bv.render_view(out / "calib-top.png", (0, 0.05, 0.45), (0, 0.05, 0), lens=40, res=(800, 600))
bv.render_view(out / "calib-side.png", (0.5, 0.05, 0.0), (0, 0.05, 0), lens=40, res=(800, 600))
bv.render_view(out / "calib-front.png", (0.0, 0.5, 0.05), (0, 0.05, 0), lens=40, res=(800, 600))
