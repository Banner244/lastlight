import bpy, math
from mathutils import Vector
for o in list(bpy.data.objects): bpy.data.objects.remove(o)
bpy.ops.import_scene.gltf(filepath=r"art\sources\polyhaven\service_pistol\service_pistol.gltf")
sc=bpy.context.scene
cam=bpy.data.cameras.new("c"); cam.type='ORTHO'; cam.ortho_scale=0.42
co=bpy.data.objects.new("c",cam); sc.collection.objects.link(co); sc.camera=co
co.location=(0.03,-1,0.08); co.rotation_euler=(math.pi/2,0,0)
w=bpy.data.worlds.new("w"); sc.world=w; w.use_nodes=True; w.node_tree.nodes["Background"].inputs[1].default_value=1.5
l=bpy.data.lights.new("s",'SUN'); l.energy=3; lo=bpy.data.objects.new("s",l); sc.collection.objects.link(lo); lo.rotation_euler=(0.8,0.3,0.4)
sc.render.engine='BLENDER_EEVEE_NEXT'; sc.render.resolution_x=1000; sc.render.resolution_y=600
sc.render.filepath=r"art\_work\pistol_side.png"; bpy.ops.render.render(write_still=True)
