import sys
sys.path.insert(0, r"C:\Users\waraw\Documents\projects\project shoot\art")
import bpy
import bmesh
import build_viewmodels as bv
from build_viewmodels import fillet
bv.reset()
B = -0.019
def rep(ob, tag):
    bm = bmesh.new(); bm.from_mesh(ob.data)
    nm = sum(1 for e in bm.edges if not e.is_manifold)
    print(tag, "verts", len(bm.verts), "nonmanifold", nm)
st_prof = fillet([(-0.062, B + 0.0175), (-0.090, B + 0.0205), (-0.172, B + 0.0255), (-0.180, B + 0.023),
                  (-0.181, -0.118), (-0.174, -0.123), (-0.150, -0.112), (-0.098, -0.062), (-0.072, B - 0.024),
                  (-0.062, B - 0.0215)],
                 [0.003, 0.02, 0.006, 0.004, 0.004, 0.004, 0.02, 0.02, 0.006, 0.003], 5)
import itertools
d = [ (st_prof[i][0]-st_prof[i-1][0])**2 + (st_prof[i][1]-st_prof[i-1][1])**2 for i in range(len(st_prof))]
print("min seg", min(d) ** 0.5)
stock = bv.rounded_prism_x("stock", st_prof, -0.0185, 0.0185, 0.0065, 5)
rep(stock, "raw")
import bpy
import bmesh
import build_viewmodels as bv
from build_viewmodels import fillet, prism_x, prism_y, circle
B = -0.019
hole = fillet([(-0.164, -0.050), (-0.164, -0.102), (-0.150, -0.098), (-0.106, -0.058), (-0.114, -0.050)],
              [0.008, 0.006, 0.01, 0.006, 0.006], 4)
def panels():
    out = []
    for side in (-1, 1):
        x0, x1 = (0.0165, 0.03) if side > 0 else (-0.03, -0.0165)
        out.append(prism_x("stock_panel", fillet([(-0.160, -0.024), (-0.100, -0.026), (-0.090, -0.036),
                                                   (-0.160, -0.036)], 0.003), x0, x1))
    return out
for tag, mk in (("hole", lambda: [prism_x("h", hole, -0.03, 0.03)]),
                ("tube", lambda: [prism_y("t", circle(0.0, B, 0.0153, 40), -0.172, -0.04)]),
                ("panels", panels)):
    stock = bv.rounded_prism_x("stock", st_prof, -0.0185, 0.0185, 0.0065, 5)
    bv.boolean(stock, mk())
    rep(stock, tag)
def vol(ob):
    bm = bmesh.new(); bm.from_mesh(ob.data)
    return bm.calc_volume(signed=True)
s = bv.rounded_prism_x("stock", st_prof, -0.0185, 0.0185, 0.0065, 5)
h = prism_x("h", hole, -0.03, 0.03)
print("VOL stock", vol(s), "hole", vol(h))
bm = bmesh.new(); bm.from_mesh(s.data)
print("faces", len(bm.faces), "ngons", [len(f.verts) for f in bm.faces if len(f.verts) > 4])
for flag in ("use_self", "use_hole_tolerant"):
    s = bv.rounded_prism_x("stock", st_prof, -0.0185, 0.0185, 0.0065, 5)
    h = prism_x("h", hole, -0.03, 0.03)
    m = s.modifiers.new("b", "BOOLEAN"); m.solver = "EXACT"; m.object = h; setattr(m, flag, True)
    bv.apply_modifiers(s)
    rep(s, "FLAG " + flag)
s = bv.rounded_prism_x("stock", st_prof, -0.0185, 0.0185, 0.0065, 5)
bpy.context.view_layer.objects.active = s
s.select_set(True)
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.intersect(mode="SELECT", separate_mode="NONE")
bpy.ops.object.mode_set(mode="OBJECT")
rep(s, "SELFINTERSECT (verts grow if self-intersecting)")
s = prism_x("stock", st_prof, -0.0185, 0.0185)
bv.boolean(s, [prism_x("h", hole, -0.03, 0.03), prism_y("t", circle(0.0, B, 0.0153, 40), -0.172, -0.04)] + panels())
rep(s, "PRISM bool")
bv.bevel(s, 0.003, 3, 35, clamp=True)
rep(s, "PRISM bevel")
