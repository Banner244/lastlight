import sys
sys.path.insert(0, r"C:\Users\waraw\Documents\projects\project shoot\art")
import bpy
import numpy as np
import build_viewmodels as bv
bv.reset()
with bpy.data.libraries.load(r"C:\Users\waraw\Documents\projects\project shoot\art\_work\pistol_cache.blend") as (s, d):
    d.objects = s.objects
ob = d.objects[0]
V = np.array([ob.matrix_world @ v.co for v in ob.data.vertices])
print("bounds", V.min(0).round(3), V.max(0).round(3))
for z in np.arange(0.02, -0.12, -0.01):
    m = (V[:, 2] < z + 0.005) & (V[:, 2] >= z - 0.005)
    S = V[m]
    if len(S):
        print("z %.3f  y %.3f..%.3f  x %.3f..%.3f  n %d" % (z, S[:, 1].min(), S[:, 1].max(), S[:, 0].min(), S[:, 0].max(), len(S)))
    rear = S[S[:, 1] < 0.12] if len(S) else S
    if len(rear):
        print("        rear y %.3f..%.3f" % (rear[:, 1].min(), rear[:, 1].max()))
