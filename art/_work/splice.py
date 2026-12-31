from pathlib import Path
f = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\build_viewmodels.py")
s = f.read_text(encoding="utf-8")
new = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\_work\arms_section.py").read_text(encoding="utf-8")
a = s.index("def rot_x(a):")
b = s.index("def arm_source_material(")
s = s[:a] + new + "\n\n" + s[b:]
a = s.index("def pose_rifle(bvh):")
b = s.index("def assemble_rifle():")
s = s[:a] + "@@POSE@@\n\n\n" + s[b:]
f.write_text(s, encoding="utf-8")
