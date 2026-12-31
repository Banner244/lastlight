import sys, copy
sys.path.insert(0, r"C:\Users\waraw\Documents\projects\project shoot\art")
import bpy
import build_viewmodels as bv
spec = copy.deepcopy(bv.RIFLE_POSE["right"])
arm = bv.MHArm(1)
R = arm.hand_rotation(spec["direction"], spec["back"])
wrist = bv.Vector(spec["mcp"]) - R @ (arm.head["finger3-1"] - arm.Wr)
for sp in (-8,):
    for f in ([-12, 60, 45], [-15, 55, 50], [-20, 60, 40]):
        arm.thumb = dict(spec["thumb"])
        arm.flex = {k: list(v) for k, v in spec["flex"].items()}
        arm.flex[2] = f
        arm.splay = dict(spec["splay"]); arm.splay[2] = sp; arm.cup = spec["cup"]
        arm.pose(spec["shoulder"], wrist, spec["direction"], spec["back"], spec["pole"])
        pts = [arm.joints_posed(n)[0] for n in ("finger2-1", "finger2-2", "finger2-3")] + [arm.joints_posed("finger2-3")[1]]
        print("sp", sp, f, " ".join(str(tuple(round(c, 3) for c in p)) for p in pts))

