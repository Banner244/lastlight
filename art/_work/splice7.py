from pathlib import Path
f = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\build_viewmodels.py")
s = f.read_text(encoding="utf-8")
a = s.index("RIFLE_POSE = {")
b = s.index("PISTOL_POSE = {")
s = s[:a] + '''RIFLE_POSE = {
    "right": dict(shoulder=(0.14, -0.50, -0.14), mcp=(0.027, 0.071, -0.090), direction=(0.0, 0.99, -0.12),
                  back=(1.0, 0.0, 0.1), pole=(0.6, 0.0, -1.0), cup=0.7,
                  flex={2: [22, 55, 12], 3: [35, 25, 10], 4: [35, 25, 10], 5: [35, 25, 10]},
                  splay={2: -8, 3: 0, 4: 2, 5: 6},
                  thumb=dict(roll=0, flex0=30, swing=0, flex=[35, 25]), grasp=(3, 4, 5)),
    "left": dict(shoulder=(-0.24, -0.16, -0.24), mcp=(0.027, 0.400, -0.049), direction=(0.9, 0.42, 0.0),
                 back=(-0.3, 0.0, -0.95), pole=(-0.5, 0.0, -1.0), cup=0.5,
                 flex={2: [30, 20, 10], 3: [30, 20, 10], 4: [30, 20, 10], 5: [30, 20, 10]},
                 splay={2: -3, 3: 0, 4: 3, 5: 6},
                 thumb=dict(roll=0, flex0=10, swing=0, flex=[10, 10]), grasp=(2, 3, 4, 5)),
}
''' + s[b:]
s = s.replace("""            while ang > -25 and hits(flex[:j] + [ang] + flex[j + 1:], jsel):""",
              """            floor = ang - 30
            while ang > floor and hits(flex[:j] + [ang] + flex[j + 1:], jsel):""")
# configurable game-camera offsets for previews (mirrors VIEWMODEL_OFFSETS in src/models.js)
s = s.replace("""    yaw = 0.075 if kind == "pistol" else 0.0
    for label, loc, rot in (("hip", (0.15, 0.43, -0.18), yaw),
                            ("ads", (0.0, 0.43, -(0.058 if kind == "rifle" else PISTOL_SIGHT)), 0.0)):
        root.location = loc
        root.rotation_euler = (0, 0, rot)""", """    for label in ("hip", "ads"):
        x, y, z, yaw = GAME_OFFSETS[kind][label]
        root.location = (x, -z, y)  # three.js (x, y, z) -> Blender (x, -z, y)
        root.rotation_euler = (0, 0, yaw)""")
s = s.replace("""PISTOL_SIGHT = 0.035
""", """# three.js viewmodel root offsets (x, y, z, yaw) relative to the camera; keep in sync with src/models.js
GAME_OFFSETS = {
    "rifle": {"hip": (0.115, -0.125, -0.30, 0.035), "ads": (0.0, -0.058, -0.20, 0.0)},
    "pistol": {"hip": (0.13, -0.12, -0.30, 0.06), "ads": (0.0, -0.035, -0.28, 0.0)},
}
""")
f.write_text(s, encoding="utf-8")
