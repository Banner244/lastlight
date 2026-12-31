import bpy
print("a")
bpy.ops.import_scene.gltf(filepath=r"C:\Users\waraw\Documents\projects\project shoot\public\assets\models\p12-viewmodel.glb")
print("b", len(bpy.data.objects))
