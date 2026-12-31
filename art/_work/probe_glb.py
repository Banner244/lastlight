import bpy, sys
[bpy.data.objects.remove(o) for o in list(bpy.data.objects)]
bpy.ops.import_scene.gltf(filepath=r"C:\Users\waraw\Documents\projects\project shoot\public\assets\models\p12-viewmodel.glb")
from mathutils import Vector
for o in bpy.data.objects:
    bb=""
    if o.type=='MESH':
        ws=[o.matrix_world@Vector(c) for c in o.bound_box]
        mn=[min(v[i] for v in ws) for i in range(3)]; mx=[max(v[i] for v in ws) for i in range(3)]
        bb=f"min {[round(x,3) for x in mn]} max {[round(x,3) for x in mx]} tris {sum(len(p.vertices)-2 for p in o.data.polygons)} mats {[m.name for m in o.data.materials]}"
    print(o.name, o.type, o.parent.name if o.parent else None, [round(x,3) for x in o.matrix_world.translation], bb)
