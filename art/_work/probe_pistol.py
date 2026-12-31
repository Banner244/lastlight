import bpy
from mathutils import Vector
bpy.ops.import_scene.gltf(filepath=r"art\sources\polyhaven\service_pistol\service_pistol.gltf")
for o in bpy.data.objects:
    if o.type=='MESH':
        ws=[o.matrix_world@Vector(c) for c in o.bound_box]
        mn=[min(v[i] for v in ws) for i in range(3)]; mx=[max(v[i] for v in ws) for i in range(3)]
        print(o.name, o.parent.name if o.parent else None, [round(x,4) for x in mn],[round(x,4) for x in mx], len(o.data.polygons), [m.name for m in o.data.materials], [u.name for u in o.data.uv_layers])
    else: print(o.name,o.type, o.matrix_world)
