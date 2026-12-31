from pathlib import Path
f = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\build_viewmodels.py")
s = f.read_text(encoding="utf-8")
s = s.replace("""                  flex={2: [5, 45, 35], 3: [70, 40, 20], 4: [70, 40, 20], 5: [70, 40, 20]},
                  splay={2: -12, 3: 0, 4: 2, 5: 6},
                  thumb=dict(roll=0, flex0=25, swing=0, flex=[20, 15]), grasp=(3, 4, 5)),""",
"""                  flex={2: [22, 55, 12], 3: [70, 40, 20], 4: [70, 40, 20], 5: [60, 40, 20]},
                  splay={2: -8, 3: 0, 4: 2, 5: 6},
                  thumb=dict(roll=0, flex0=30, swing=0, flex=[35, 25]), grasp=(3, 4, 5)),""")
f.write_text(s, encoding="utf-8")
