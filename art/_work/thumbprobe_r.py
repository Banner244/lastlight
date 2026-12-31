import sys, copy
sys.path.insert(0, r"C:\Users\waraw\Documents\projects\project shoot\art")
import bpy
import build_viewmodels as bv
spec = copy.deepcopy(bv.RIFLE_POSE["right"])
arm = bv.MHArm(1)
R = arm.hand_rotation(spec["direction"], spec["back"])
wrist = bv.Vector(spec["mcp"]) - R @ (arm.head["finger3-1"] - arm.Wr)
for f0 in (0, 15, 30):
    for sw in (-50, -30, -10):
        for roll in (-70, -45, -20):
            arm.thumb = dict(roll=roll, flex0=f0, swing=sw, flex=[10, 10])
            arm.flex = {k: list(v) for k, v in spec["flex"].items()}
            arm.splay = dict(spec["splay"]); arm.cup = spec["cup"]
            arm.pose(spec["shoulder"], wrist, spec["direction"], spec["back"], spec["pole"])
            h, t = arm.joints_posed("finger1-3")
            h1, _ = arm.joints_posed("finger1-2")
            print("f0", f0, "sw", sw, "roll", roll, "mid", tuple(round(c, 3) for c in h1), "tip", tuple(round(c, 3) for c in t))


