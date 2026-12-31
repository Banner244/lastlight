from pathlib import Path
f = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\build_viewmodels.py")
s = f.read_text(encoding="utf-8")
pose = '''# Arm poses in viewmodel space (Blender: +Y forward, +Z up). Finger flex/splay in degrees; fingers listed in
# "grasp" are curled onto the weapon surface after the starting flex.
RIFLE_POSE = {
    "right": dict(shoulder=(0.14, -0.50, -0.12), wrist=(0.034, -0.032, -0.074), direction=(0.0, 0.995, -0.12),
                  back=(1.0, 0.0, 0.25), pole=(0.6, 0.0, -1.0), cup=0.6,
                  flex={2: [8, 28, 18], 3: [30, 15, 8], 4: [30, 15, 8], 5: [30, 15, 8]},
                  splay={2: -6, 3: 0, 4: 3, 5: 8},
                  thumb=dict(roll=0, flex0=10, swing=0, flex=[15, 10]), grasp=(3, 4, 5)),
    "left": dict(shoulder=(-0.22, -0.20, -0.20), wrist=(-0.042, 0.335, -0.074), direction=(0.5, 0.82, 0.28),
                 back=(-0.45, 0.1, -0.9), pole=(-0.6, 0.0, -1.0), cup=0.5,
                 flex={2: [15, 10, 5], 3: [15, 10, 5], 4: [15, 10, 5], 5: [15, 10, 5]},
                 splay={2: -3, 3: 0, 4: 3, 5: 6},
                 thumb=dict(roll=0, flex0=5, swing=0, flex=[5, 5]), grasp=(2, 3, 4, 5)),
}
PISTOL_POSE = {
    "right": dict(shoulder=(0.14, -0.45, -0.20), wrist=(0.030, 0.035, -0.105), direction=(-0.05, 0.99, 0.12),
                  back=(1.0, 0.0, 0.2), pole=(0.6, 0.0, -1.0), cup=0.6,
                  flex={2: [8, 28, 18], 3: [30, 15, 8], 4: [30, 15, 8], 5: [30, 15, 8]},
                  splay={2: -6, 3: 0, 4: 3, 5: 8},
                  thumb=dict(roll=0, flex0=10, swing=0, flex=[15, 10]), grasp=(3, 4, 5)),
    "left": dict(shoulder=(-0.20, -0.42, -0.22), wrist=(-0.045, 0.045, -0.125), direction=(0.6, 0.72, 0.2),
                 back=(-0.6, -0.1, -0.75), pole=(-0.6, 0.0, -1.0), cup=0.5,
                 flex={2: [20, 15, 8], 3: [20, 15, 8], 4: [20, 15, 8], 5: [20, 15, 8]},
                 splay={2: -3, 3: 0, 4: 3, 5: 6},
                 thumb=dict(roll=0, flex0=5, swing=0, flex=[5, 5]), grasp=(2, 3, 4, 5)),
}


def posed_arm(side, spec, bvh, seed):
    arm = MHArm(side)
    arm.gs = glove_and_sleeve(arm, seed)
    arm.flex = {k: list(v) for k, v in spec["flex"].items()}
    arm.splay = dict(spec["splay"])
    arm.cup = spec["cup"]
    arm.thumb = dict(spec["thumb"])
    arm.pose(spec["shoulder"], spec["wrist"], spec["direction"], spec["back"], spec["pole"])
    for f in spec["grasp"]:
        arm.curl(f, bvh, arm.gs[0]["P"], arm.gs[0]["W"])
    print(label_side(side), "flex", arm.flex)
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
'''
a = s.index("@@POSE@@")
s = s[:a] + pose.strip("\n") + s[a + len("@@POSE@@"):]
s = s.replace('''    bvh = bvh_of([body])
    arm = build_arms(pose_rifle(bvh), "ar4")''', '''    arm = build_arms(RIFLE_POSE, [body], "ar4")''')
a = s.index("def pose_pistol(bvh_gun):")
b = s.index("def assemble_pistol():")
s = s[:a] + s[b:]
a = s.index("    bvh = bvh_of([body])\n    right = pose_pistol(bvh)")
b = s.index("    bake_and_replace(arm, \"p12_arms\"")
s = s[:a] + "    arm = build_arms(PISTOL_POSE, [body], \"p12\")\n" + s[b:]
f.write_text(s, encoding="utf-8")
