import sys
sys.path.insert(0, r"C:\Users\waraw\Documents\projects\project shoot\art")
import bpy
import numpy as np
with bpy.data.libraries.load(r"C:\Users\waraw\Documents\projects\project shoot\art\_work\pistol_cache.blend") as (s, d):
    d.objects = s.objects
ob = d.objects[0]
V = np.array([ob.matrix_world @ v.co for v in ob.data.vertices])
# trigger: thin part inside the guard near x=0
m = (np.abs(V[:, 0]) < 0.004) & (V[:, 1] > 0.12) & (V[:, 1] < 0.2) & (V[:, 2] < -0.01) & (V[:, 2] > -0.06)
S = V[m]
for z in np.arange(-0.015, -0.06, -0.005):
    k = S[(S[:, 2] < z + 0.0025) & (S[:, 2] >= z - 0.0025)]
    if len(k):
        print("TRG z %.3f ys %s" % (z, np.unique(np.round(k[:, 1], 3))[:30]))
