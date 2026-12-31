from pathlib import Path
f = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\build_viewmodels.py")
s = f.read_text(encoding="utf-8")
a = s.index("RIFLE_POSE = {")
b = s.index("PISTOL_POSE = {")
s = s[:a] + '''RIFLE_POSE = {
    "right": dict(shoulder=(0.14, -0.50, -0.14), mcp=(0.027, 0.071, -0.090), direction=(0.0, 0.99, -0.12),
                  back=(1.0, 0.0, 0.1), pole=(0.6, 0.0, -1.0), cup=0.7,
                  flex={2: [5, 45, 35], 3: [70, 40, 20], 4: [70, 40, 20], 5: [70, 40, 20]},
                  splay={2: -12, 3: 0, 4: 2, 5: 6},
                  thumb=dict(roll=0, flex0=25, swing=0, flex=[20, 15]), grasp=(3, 4, 5)),
    "left": dict(shoulder=(-0.22, -0.18, -0.22), mcp=(0.031, 0.405, -0.054), direction=(0.45, 0.85, 0.0),
                 back=(-0.5, 0.2, -0.84), pole=(-0.6, 0.0, -1.0), cup=0.5,
                 flex={2: [60, 40, 20], 3: [60, 40, 20], 4: [60, 40, 20], 5: [60, 40, 20]},
                 splay={2: -3, 3: 0, 4: 3, 5: 6},
                 thumb=dict(roll=0, flex0=5, swing=0, flex=[5, 5]), grasp=(2, 3, 4, 5)),
}
''' + s[b:]
f.write_text(s, encoding="utf-8")
