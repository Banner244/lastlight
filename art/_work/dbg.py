import sys
sys.path.insert(0, r"C:\Users\waraw\Documents\projects\project shoot\art")
import bpy, math
import build_viewmodels as bv
from build_viewmodels import *
reset()
up_half = [(0.0, -0.036), (0.0118, -0.036), (0.0118, -0.0095), (0.0099, -0.0045), (0.0079, -0.0030)]
up_half += rail_half(RT, -0.002)[1:]
upper = prism_y("upper", mirror_half(up_half), 0.016, 0.205)
print("prism", len(upper.data.vertices), len(upper.data.polygons))
cuts = rail_slots(0.021, 0.203, RT)
boolean(upper, cuts); print("slots", len(upper.data.vertices))
boolean(upper,[box("ch_notch", (0, 0.016, RT - 0.004), (0.0135, 0.012, 0.0095))]); print("notch", len(upper.data.vertices))
boolean(upper,[prism_x("port", fillet([(0.078, -0.0305), (0.140, -0.0305), (0.140, -0.0125), (0.078, -0.0125)], 0.0015), 0.0105, 0.02)]); print("port", len(upper.data.vertices))
boolean(upper,[prism_x("flat", fillet([(0.150, -0.031), (0.199, -0.031), (0.199, -0.014), (0.150, -0.014)], 0.002), 0.0112, 0.02)]); print("flat", len(upper.data.vertices))
bevel(upper, 0.0007, 2, 35); print("bevel", len(upper.data.vertices))
print(bounds(upper))
