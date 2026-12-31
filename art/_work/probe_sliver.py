import sys
sys.path.insert(0, r"C:\Users\waraw\Documents\projects\project shoot\art")
import bpy
import bmesh
import build_viewmodels as bv
bv.reset()
M = bv.rifle_materials()
parts, muzzle = bv.build_rifle(M)
for p in parts:
    bv.apply_modifiers(p)
    bm = bmesh.new(); bm.from_mesh(p.data)
    bad = 0
    for f in bm.faces:
        el = max(e.calc_length() for e in f.edges)
        if el > 0.03 and f.calc_area() < el * 0.0003:
            bad += 1
    nm = sum(1 for e in bm.edges if not e.is_manifold)
    if bad or nm:
        print(p.name, "slivers", bad, "nonmanifold", nm, [round(v, 3) for v in p.matrix_world.translation])
