from pathlib import Path
f = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\build_viewmodels.py")
s = f.read_text(encoding="utf-8")
def rep(a, b, count=1):
    global s
    assert s.count(a) == count, (a, s.count(a))
    s = s.replace(a, b)
rep("P = np.stack([-V[:, 0] * scale, -V[:, 2] * scale, (V[:, 1] - bottom) * scale], 1)",
    "P = np.stack([V[:, 0] * scale, -V[:, 2] * scale, (V[:, 1] - bottom) * scale], 1)  # not mirrored: .R stays a right hand")
rep("self.faces = [tuple(lookup[i] for i in reversed(f)) for f in keep_faces]",
    "self.faces = [tuple(lookup[i] for i in f) for f in keep_faces]")
rep("""    mats = []
    for f in gf:
        idx = [gl[i] for i in f]
        if np.mean(strap[idx]) > 0.5:
            mats.append(2)
        elif np.mean(knuckle[idx] + prox[idx]) > 0.45:
            mats.append(1)
        else:
            mats.append(0)
    glove = dict(P=GP, W=arm.W[gv], faces=[tuple(gl[i] for i in f) for f in gf], mats=mats, palm=palm)""",
"""    glove = dict(P=GP, W=arm.W[gv], faces=[tuple(gl[i] for i in f) for f in gf], palm=palm,
                 pad=np.clip(knuckle + prox, 0, 1), strap=strap)""")
rep("""    g = mesh_object(f"{label}_glove", gp, glove["faces"], recalc=False)
    for k in GLOVE_MATS:
        g.data.materials.append(mats[k])
    for poly, m in zip(g.data.polygons, glove["mats"]):
        poly.material_index = m
    attr = g.data.attributes.new("palm", "FLOAT", "POINT")
    attr.data.foreach_set("value", glove["palm"].astype(np.float32))""",
"""    g = mesh_object(f"{label}_glove", gp, glove["faces"], mats["glove"], recalc=False)
    for key in GLOVE_ATTRS:
        attr = g.data.attributes.new(key, "FLOAT", "POINT")
        attr.data.foreach_set("value", glove[key].astype(np.float32))""")
rep('GLOVE_MATS = ("glove", "rubber_g", "nylon")', 'GLOVE_ATTRS = ("palm", "pad", "strap")')
rep("""    s.data.attributes.new("palm", "FLOAT", "POINT")
""", """    for key in GLOVE_ATTRS:
        s.data.attributes.new(key, "FLOAT", "POINT")
""")
f.write_text(s, encoding="utf-8")
