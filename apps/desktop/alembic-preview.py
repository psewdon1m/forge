import bpy
import json
import os
import sys
from pathlib import Path

source, destination, mode = sys.argv[sys.argv.index("--") + 1:]
target = Path(destination)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.alembic_import(filepath=source, set_frame_range=True, as_background_job=False)
scene = bpy.context.scene
start, end = scene.frame_start, scene.frame_end
rate = scene.render.fps / scene.render.fps_base
count = end - start + 1
if count < 1 or (mode != "thumbnail" and count > 240):
    raise ValueError("Alembic preview supports up to 240 frames")

frames = 1 if mode == "thumbnail" else count
written = 0
for index in range(frames):
    scene.frame_set(start + index)
    target_file = target / f"frame-{index}.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(target_file), export_format="GLB", export_apply=True,
        export_animations=False, export_cameras=True, export_lights=True,
    )
    written += os.path.getsize(target_file)
    if written > 256 * 1024 * 1024:
        raise ValueError("Alembic preview exceeds the geometry cache limit")

(target / "alembic.json").write_text(
    json.dumps({"start": start, "count": frames, "rate": rate}), encoding="utf-8"
)
