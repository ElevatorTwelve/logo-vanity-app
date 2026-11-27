# Blender (headless): build a test scene with an animated camera (own keys, a parent, an animated lens) and save it as a .blend.
# Used by scripts/verify-blender.mjs.  blender --background --python make_camera.py -- out.blend
import bpy
import math
import sys

out = sys.argv[sys.argv.index('--') + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 25
scene.render.fps_base = 1.0
scene.render.resolution_x = 1080
scene.render.resolution_y = 1920
scene.frame_start = 1
scene.frame_end = 13

rig = bpy.data.objects.new('Rig', None)
scene.collection.objects.link(rig)
rig.location = (2.0, 0.0, 1.0)
rig.rotation_euler = (0.0, 0.0, math.radians(30))

data = bpy.data.cameras.new('ShotCam')
data.sensor_fit = 'HORIZONTAL'
data.sensor_width = 36.0
cam = bpy.data.objects.new('ShotCam', data)
scene.collection.objects.link(cam)
cam.parent = rig
for frame in range(1, 14):
    i = frame - 1
    cam.location = (i * 0.5, -10.0 + i * 0.25, 3.0)
    cam.rotation_euler = (math.radians(80 + i), 0.0, math.radians(i * 2))
    data.lens = 35.0 + i
    cam.keyframe_insert('location', frame=frame)
    cam.keyframe_insert('rotation_euler', frame=frame)
    data.keyframe_insert('lens', frame=frame)
scene.camera = cam
bpy.ops.wm.save_as_mainfile(filepath=out)
