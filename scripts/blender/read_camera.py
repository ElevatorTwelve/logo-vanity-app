# Blender (headless): print the active camera of the loaded scene for every frame, in Blender axes (Z up), as JSON.
# Used by scripts/verify-blender.mjs as an independent reference.  blender --background scene.blend --python read_camera.py -- out.json
import bpy
import json
import math
import sys

out = sys.argv[sys.argv.index('--') + 1]
scene = bpy.context.scene
cam = scene.camera
r = scene.render
aspect = r.resolution_x / r.resolution_y
rows = []
for frame in range(scene.frame_start, scene.frame_end + 1):
    scene.frame_set(frame)
    m = cam.matrix_world
    q = m.to_quaternion()
    d = cam.data
    sensor = d.sensor_width if d.sensor_fit == 'HORIZONTAL' else d.sensor_height
    angle = 2 * math.atan(sensor / 2 / d.lens)
    vfov = 2 * math.atan(math.tan(angle / 2) / aspect) if d.sensor_fit == 'HORIZONTAL' else angle
    rows.append({'frame': frame, 'location': list(m.translation), 'quat_wxyz': [q.w, q.x, q.y, q.z], 'lens': d.lens, 'vfov_deg': math.degrees(vfov)})
json.dump({'fps': r.fps / r.fps_base, 'resolution': [r.resolution_x, r.resolution_y], 'rows': rows}, open(out, 'w'))
