
import bpy, json
from mathutils import Vector

SRC = '/home/climbing/tmp-pet/upstream.glb' if __import__('os').path.exists('/home/climbing/tmp-pet/upstream.glb') and __import__('os').path.getsize('/home/climbing/tmp-pet/upstream.glb') > 100000 else '/home/climbing/tmp-pet/src.glb'
OUT = '/home/climbing/tmp-pet/out3.glb'

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)

arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
# 变换归一（2026-12-27 根治：FBX2glTF 遗留骨架 scale=100/旋转，Blender 往返=rest pose
# 打散（fit sizeX 实测 100 倍）——apply all transforms 清 artifact，导出=单位变换）。
bpy.ops.object.select_all(action='SELECT')
bpy.context.view_layer.objects.active = arm
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

head = next((b for b in arm.data.bones if 'head' in b.name.lower()), None)
assert head, '没找到头骨'

# 世界包围盒（Blender 轴系：X=宽 Y=深 Z=高；脸在 -Y，glTF +Z→Blender -Y）
lo = Vector((1e9, 1e9, 1e9)); hi = Vector((-1e9, -1e9, -1e9))
for o in bpy.data.objects:
    if o.type != 'MESH':
        continue
    for c in o.bound_box:
        w = o.matrix_world @ Vector(c)
        for i in range(3):
            lo[i] = min(lo[i], w[i]); hi[i] = max(hi[i], w[i])
size = hi - lo; c = (lo + hi) / 2
H = size.z  # 身高=高度轴（Blender Z）

# 眼位换算（three.js Y-up 公式→Blender Z-up）：x=脸心+H*0.09、间距 ±H*0.142、高=顶下 23%
xC = c.x + H * 0.02  # 脸心≈中线（同帧实证：黑圆眼中点=画面中心=模型中线；+0.09 偏移系 T-pose bbox 假象）
dx = H * 0.142
hT = hi.z - H * 0.23
r = max(0.05, H * 0.05)

# 射线沿深度轴打脸（-Y 前方射入 +Y）=表面 y（贴合）
def surface_y(x, h):
    best = None
    for o in bpy.data.objects:
        if o.type != 'MESH':
            continue
        inv = o.matrix_world.inverted()
        origin = inv @ Vector((x, lo.y - 5, h))
        direction = (inv.to_3x3() @ Vector((0, 1, 0))).normalized()
        hit, loc, nrm, idx = o.ray_cast(origin, direction)
        if hit:
            wy = (o.matrix_world @ loc).y
            if best is None or wy < best:
                best = wy
    return best if best is not None else lo.y + size.y * 0.5

report = {'size': [round(v, 3) for v in size], 'head': head.name, 'eyes': {}}

def make_eye(label, xoff):
    x = xC + xoff
    y = surface_y(x, hT)
    center = Vector((x, y + r * 0.25, hT))  # 半嵌入（+Y 朝头内）=贴合
    report['eyes'][label] = [round(v, 4) for v in center]
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.data.edit_bones.get(label) or arm.data.edit_bones.new(label)
    eb.head = arm.matrix_world.inverted() @ center
    eb.tail = eb.head + Vector((0, 0, 0.002))
    eb.parent = arm.data.edit_bones[head.name]
    eb.use_deform = True
    bpy.ops.object.mode_set(mode='OBJECT')
    parts = []
    specs = [(r * 0.8, 0xffffff, Vector((0, 0, 0))),
             (r * 0.42, 0x22262e, Vector((0, -r * 0.62, 0))),
             (r * 0.12, 0xffffff, Vector((r * 0.2, -r * 0.78, r * 0.2)))]
    for rad, col, off in specs:
        bpy.ops.mesh.primitive_uv_sphere_add(radius=rad, segments=16, ring_count=10,
                                             location=center + off)
        ob = bpy.context.active_object
        mat = bpy.data.materials.new('Eye_' + label + '_' + str(len(parts)))
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get('Principled BSDF')
        bsdf.inputs['Base Color'].default_value = ((col >> 16 & 255) / 255, (col >> 8 & 255) / 255, (col & 255) / 255, 1)
        ob.data.materials.append(mat)
        parts.append(ob)
    bpy.ops.object.select_all(action='DESELECT')
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    eye = bpy.context.active_object
    eye.name = 'Eyeball_' + label
    vg = eye.vertex_groups.new(name=label)
    vg.add(list(range(len(eye.data.vertices))), 1.0, 'REPLACE')
    mod = eye.modifiers.new('Armature', 'ARMATURE')
    mod.object = arm
    return eye

make_eye('EyeL', -dx)
make_eye('EyeR', dx)

bpy.ops.object.select_all(action='DESELECT')
for o in bpy.data.objects:
    o.select_set(True)
bpy.context.view_layer.objects.active = arm
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_animations=True,
                          export_animation_mode='ACTIONS', export_cameras=False,
                          export_lights=False, export_apply=False)
report['anim'] = len(bpy.data.actions)
print('BLEND_REPORT ' + json.dumps(report))
