"""从零开发桌宠机器人（2026-12-27 用户令：坏资产用不了就完全开发一个）。
Blender 全流程：建模（方块+圆角）→骨架（Hips→Neck→Head+EyeL/EyeR+四肢）→
刚性权重（每件一骨，零权重涂刷）→14 段动作（名对齐桌宠调度）→导出 GLB。
设计：橙色方块机器人、黑圆眼眶+白眼球瞳孔（一体建在模型里=跟脑袋一体）。
"""
import bpy, math, json
from mathutils import Vector

OUT = '/home/climbing/tmp-pet/robot_new.glb'

bpy.ops.wm.read_factory_settings(use_empty=True)

# ── 材质 ─────────────────────────────────────────────────────────────
COLS = {
    'orange': (0.92, 0.42, 0.10), 'dark': (0.13, 0.14, 0.16),
    'gray': (0.52, 0.53, 0.55), 'white': (0.93, 0.93, 0.95),
    'black': (0.035, 0.035, 0.045), 'pupil': (0.10, 0.11, 0.13),
}
mats = {}
for name, col in COLS.items():
    m = bpy.data.materials.new('Mat_' + name)
    m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (*col, 1)
    b.inputs['Roughness'].default_value = 0.55
    if name in ('orange', 'white'):
        b.inputs['Metallic'].default_value = 0.1
    mats[name] = m

def box(name, size, loc, mat, bevel=0.018):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.active_object
    o.name = name
    o.scale = (size[0] / 2, size[1] / 2, size[2] / 2)
    bpy.ops.object.transform_apply(scale=True)
    if bevel:
        mod = o.modifiers.new('Bevel', 'BEVEL')
        mod.width = bevel
        mod.segments = 2
        mod.limit_method = 'ANGLE'
    o.data.materials.append(mats[mat])
    return o

def cyl(name, r, depth, loc, mat, rot=(math.pi / 2, 0, 0), verts=20):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=depth, vertices=verts, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    o.data.materials.append(mats[mat])
    return o

def sph(name, r, loc, mat, seg=18):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, segments=seg, ring_count=max(6, seg // 2), location=loc)
    o = bpy.context.active_object
    o.name = name
    bpy.ops.object.shade_smooth()
    o.data.materials.append(mats[mat])
    return o

# ── 建模（脸朝 -Y）──────────────────────────────────────────────────
parts = {}
parts['head'] = box('Head', (0.60, 0.55, 0.52), (0, 0, 1.68), 'orange', 0.05)
parts['face'] = box('FacePanel', (0.50, 0.03, 0.40), (0, -0.278, 1.68), 'dark', 0.02)
parts['socketL'] = cyl('SocketL', 0.135, 0.05, (-0.155, -0.302, 1.70), 'black')
parts['socketR'] = cyl('SocketR', 0.135, 0.05, (0.155, -0.302, 1.70), 'black')
eye_parts = {'EyeL': [], 'EyeR': []}
for side, x in (('EyeL', -0.155), ('EyeR', 0.155)):
    eye_parts[side].append(sph(side + '_white', 0.105, (x, -0.315, 1.70), 'white'))
    eye_parts[side].append(sph(side + '_pupil', 0.052, (x, -0.372, 1.70), 'pupil', 14))
    eye_parts[side].append(sph(side + '_glint', 0.017, (x + 0.024, -0.392, 1.733), 'white', 10))
parts['neck'] = cyl('Neck', 0.085, 0.16, (0, 0, 1.36), 'gray', rot=(0, 0, 0))
parts['torso'] = box('Torso', (0.60, 0.42, 0.58), (0, 0, 1.02), 'orange', 0.05)
parts['belly'] = box('Belly', (0.42, 0.03, 0.36), (0, -0.215, 1.02), 'dark', 0.012)
parts['waist'] = box('Waist', (0.42, 0.32, 0.16), (0, 0, 0.80), 'orange', 0.03)
parts['hips'] = box('HipsMesh', (0.46, 0.34, 0.22), (0, 0, 0.66), 'dark', 0.03)
for side, x in (('L', -1), ('R', 1)):
    parts['shoulder' + side] = sph('Shoulder' + side, 0.115, (x * 0.355, 0, 1.22), 'gray', 14)
    parts['uarm' + side] = box('UpperArm' + side, (0.15, 0.15, 0.36), (x * 0.40, 0, 1.02), 'orange', 0.025)
    parts['larm' + side] = box('LowerArm' + side, (0.13, 0.13, 0.32), (x * 0.40, 0, 0.68), 'orange', 0.022)
    parts['hand' + side] = box('Hand' + side, (0.15, 0.11, 0.16), (x * 0.40, -0.01, 0.44), 'white', 0.03)
    parts['uleg' + side] = box('UpperLeg' + side, (0.18, 0.19, 0.30), (x * 0.155, 0, 0.45), 'orange', 0.028)
    parts['lleg' + side] = box('LowerLeg' + side, (0.16, 0.17, 0.28), (x * 0.155, 0, 0.16), 'orange', 0.025)
    parts['foot' + side] = box('Foot' + side, (0.19, 0.30, 0.11), (x * 0.155, -0.055, 0.055), 'dark', 0.025)

# ── 骨架 ─────────────────────────────────────────────────────────────
bpy.ops.object.armature_add(location=(0, 0, 0))
arm = bpy.context.active_object
arm.name = 'RobotRig'
bpy.ops.object.mode_set(mode='EDIT')
eb = arm.data.edit_bones
eb.remove(eb[0])
def bone(name, head, tail, parent=None, connect=False):
    b = eb.new(name)
    b.head, b.tail = head, tail
    if parent:
        b.parent = eb[parent]
        b.use_connect = connect
    return b
bone('Hips', (0, 0, 0.58), (0, 0, 0.72))
bone('Spine', (0, 0, 0.72), (0, 0, 1.28), 'Hips', True)
bone('Neck', (0, 0, 1.28), (0, 0, 1.45), 'Spine', True)
bone('Head', (0, 0, 1.45), (0, 0, 1.92), 'Neck', True)
bone('EyeL', (-0.155, -0.315, 1.70), (-0.155, -0.317, 1.70), 'Head')
bone('EyeR', (0.155, -0.315, 1.70), (0.155, -0.317, 1.70), 'Head')
for side, x in (('L', -1), ('R', 1)):
    bone('Shoulder' + side, (x * 0.10, 0, 1.22), (x * 0.355, 0, 1.22), 'Spine')
    bone('UpperArm' + side, (x * 0.355, 0, 1.22), (x * 0.40, 0, 1.02), 'Shoulder' + side, True)
    bone('LowerArm' + side, (x * 0.40, 0, 1.02), (x * 0.40, 0, 0.68), 'UpperArm' + side, True)
    bone('Hand' + side, (x * 0.40, 0, 0.68), (x * 0.40, 0, 0.44), 'LowerArm' + side, True)
    bone('UpperLeg' + side, (x * 0.155, 0, 0.66), (x * 0.155, 0, 0.45), 'Hips')
    bone('LowerLeg' + side, (x * 0.155, 0, 0.45), (x * 0.155, 0, 0.16), 'UpperLeg' + side, True)
    bone('Foot' + side, (x * 0.155, 0, 0.16), (x * 0.155, -0.12, 0.05), 'LowerLeg' + side, True)
bpy.ops.object.mode_set(mode='OBJECT')

# ── 刚性权重（每件一骨，零涂刷）────────────────────────────────────
def bind(obj, bname):
    vg = obj.vertex_groups.new(name=bname)
    vg.add(list(range(len(obj.data.vertices))), 1.0, 'REPLACE')
    mod = obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = arm

for key, bname in [('head', 'Head'), ('face', 'Head'), ('socketL', 'Head'), ('socketR', 'Head'),
                   ('neck', 'Neck'), ('torso', 'Spine'), ('belly', 'Spine'), ('waist', 'Hips'), ('hips', 'Hips'),
                   ('shoulderL', 'ShoulderL'), ('uarmL', 'UpperArmL'), ('larmL', 'LowerArmL'), ('handL', 'HandL'),
                   ('shoulderR', 'ShoulderR'), ('uarmR', 'UpperArmR'), ('larmR', 'LowerArmR'), ('handR', 'HandR'),
                   ('ulegL', 'UpperLegL'), ('llegL', 'LowerLegL'), ('footL', 'FootL'),
                   ('ulegR', 'UpperLegR'), ('llegR', 'LowerLegR'), ('footR', 'FootR')]:
    bind(parts[key], bname)
for side in ('EyeL', 'EyeR'):
    for o in eye_parts[side]:
        bind(o, side)  # 眼球权重→眼骨=视线/眨眼走骨架（与脑袋一体）

# ── 动作（名对齐桌宠调度：14 段）────────────────────────────────────
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='POSE')
pb = arm.pose.bones

def key(bone_name, frame, rot=None, loc=None):
    b = pb[bone_name]
    if rot is not None:
        b.rotation_euler = rot
        b.keyframe_insert('rotation_euler', frame=frame)
    if loc is not None:
        b.location = loc
        b.keyframe_insert('location', frame=frame)

def anim(name, fn, frames):
    act = bpy.data.actions.new(name)
    arm.animation_data_create()
    arm.animation_data.action = act
    fn(frames)
    return act

def f_idle(fr):
    for i, f in enumerate(range(1, fr + 1, 15)):
        t = i % 2
        key('Spine', f, rot=(0.02 * (1 - t), 0.03 * (1 if t else -1), 0))
        key('Head', f, rot=(-0.04 * (1 - t), 0.05 * (1 if t else -1), 0))
        key('UpperArmL', f, rot=(0.06 * (1 - t), 0, 0.04))
        key('UpperArmR', f, rot=(0.06 * (1 - t), 0, -0.04))
def f_wave(fr):
    key('ShoulderR', 1, rot=(0, 0, 0)); key('UpperArmR', 1, rot=(0, 0, 0))
    key('ShoulderR', 12, rot=(0, -1.35, 0)); key('UpperArmR', 12, rot=(0, -0.25, 0))
    for f in range(18, fr, 8):
        key('LowerArmR', f, rot=(0, 0.5 if (f // 8) % 2 else -0.5, 0))
    key('ShoulderR', fr, rot=(0, 0, 0)); key('UpperArmR', fr, rot=(0, 0, 0))
    key('Head', 12, rot=(0, 0.12, -0.12)); key('Head', fr, rot=(0, 0, 0))
def f_dance(fr):
    for f in range(1, fr + 1, 8):
        t = (f // 8) % 2
        key('Hips', f, loc=(0, 0, 0.06 * t))
        key('UpperArmL', f, rot=(-0.7 if t else 0.5, 0, 0.35 if t else 0.1))
        key('UpperArmR', f, rot=(0.5 if t else -0.7, 0, -0.1 if t else -0.35))
        key('Head', f, rot=(0, 0.15 if t else -0.15, 0.1 if t else -0.1))
        key('Spine', f, rot=(0, -0.08 if t else 0.08, 0))
def f_jump(fr):
    key('Hips', 1, loc=(0, 0, 0)); key('Hips', 10, loc=(0, 0, -0.12))
    key('Hips', 20, loc=(0, 0, 0.22)); key('Hips', 30, loc=(0, 0, -0.06)); key('Hips', fr, loc=(0, 0, 0))
    for s in ('L', 'R'):
        key('UpperLeg' + s, 10, rot=(0.5, 0, 0)); key('UpperLeg' + s, 20, rot=(-0.25, 0, 0)); key('UpperLeg' + s, fr, rot=(0, 0, 0))
        key('LowerLeg' + s, 10, rot=(0.55, 0, 0)); key('LowerLeg' + s, 20, rot=(-0.15, 0, 0)); key('LowerLeg' + s, fr, rot=(0, 0, 0))
        key('UpperArm' + s, 10, rot=(0.3, 0, 0)); key('UpperArm' + s, 20, rot=(-1.2, 0, 0)); key('UpperArm' + s, fr, rot=(0, 0, 0))
def f_yes(fr):
    for f in (1, 12, 22, fr):
        key('Head', f, rot=(0.3 if f in (12, 22) else 0, 0, 0))
def f_no(fr):
    for f in (1, 12, 22, fr):
        key('Head', f, rot=(0, 0.35 if f == 12 else (-0.35 if f == 22 else 0), 0))
def f_punch(fr):
    key('UpperArmR', 1, rot=(0, 0, 0)); key('UpperArmR', 10, rot=(-1.35, 0, 0))
    key('LowerArmR', 1, rot=(0, 0, 0)); key('LowerArmR', 10, rot=(0.45, 0, 0))
    key('Spine', 10, rot=(0, -0.18, 0))
    key('UpperArmR', fr, rot=(0, 0, 0)); key('LowerArmR', fr, rot=(0, 0, 0)); key('Spine', fr, rot=(0, 0, 0))
def f_thumb(fr):
    key('UpperArmR', 1, rot=(0, 0, 0)); key('UpperArmR', 12, rot=(-1.5, 0, -0.25))
    key('LowerArmR', 12, rot=(0.35, 0, 0)); key('Head', 12, rot=(0, -0.12, 0.1))
    for b in ('UpperArmR', 'LowerArmR', 'Head'):
        key(b, fr, rot=(0, 0, 0))
def f_walk(fr):
    for f in range(1, fr + 1, 12):
        t = (f // 12) % 2
        key('UpperLegL', f, rot=(0.5 if t else -0.5, 0, 0)); key('UpperLegR', f, rot=(-0.5 if t else 0.5, 0, 0))
        key('LowerLegL', f, rot=(0.35 if not t else 0.1, 0, 0)); key('LowerLegR', f, rot=(0.1 if not t else 0.35, 0, 0))
        key('UpperArmL', f, rot=(-0.4 if t else 0.4, 0, 0)); key('UpperArmR', f, rot=(0.4 if t else -0.4, 0, 0))
def f_run(fr):
    for f in range(1, fr + 1, 8):
        t = (f // 8) % 2
        key('UpperLegL', f, rot=(0.8 if t else -0.8, 0, 0)); key('UpperLegR', f, rot=(-0.8 if t else 0.8, 0, 0))
        key('UpperArmL', f, rot=(-0.8 if t else 0.8, 0, 0)); key('UpperArmR', f, rot=(0.8 if t else -0.8, 0, 0))
        key('Spine', f, rot=(-0.12, 0, 0))
def f_sit(fr):
    key('Hips', 1, loc=(0, 0, -0.30))
    for s in ('L', 'R'):
        key('UpperLeg' + s, 1, rot=(-1.35, 0, 0)); key('LowerLeg' + s, 1, rot=(1.25, 0, 0))
        key('UpperArm' + s, 1, rot=(-0.3, 0, 0))
def f_stand(fr):
    key('Spine', 1, rot=(0, 0, 0))
def f_death(fr):
    key('Hips', 1, loc=(0, 0, 0)); key('Hips', 24, loc=(0, 0.35, -0.42))
    key('Spine', 24, rot=(-0.5, 0, 0)); key('Head', 24, rot=(-0.45, 0, 0))
    for s in ('L', 'R'):
        key('UpperArm' + s, 24, rot=(-1.1, 0, 0.25 if s == 'L' else -0.25))
        key('UpperLeg' + s, 24, rot=(0.35, 0, 0))
def f_walkjump(fr):
    key('Hips', 1, loc=(0, 0, 0)); key('Hips', 12, loc=(0, 0, 0.2)); key('Hips', fr, loc=(0, 0, 0))
    for s in ('L', 'R'):
        key('UpperLeg' + s, 12, rot=(0.5, 0, 0)); key('UpperArm' + s, 12, rot=(-1.0, 0, 0))

anim('Idle', f_idle, 60); anim('Wave', f_wave, 56); anim('Dance', f_dance, 64); anim('Jump', f_jump, 40)
anim('Yes', f_yes, 32); anim('No', f_no, 32); anim('Punch', f_punch, 28); anim('ThumbsUp', f_thumb, 32)
anim('Walking', f_walk, 48); anim('Running', f_run, 32); anim('Sitting', f_sit, 12); anim('Standing', f_stand, 8)
anim('Death', f_death, 40); anim('WalkJump', f_walkjump, 30)
bpy.ops.object.mode_set(mode='OBJECT')

# ── 导出 GLB（14 动作+骨骼+蒙皮）────────────────────────────────────
bpy.ops.object.select_all(action='SELECT')
bpy.context.view_layer.objects.active = arm
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_animations=True,
                          export_animation_mode='ACTIONS', export_cameras=False,
                          export_lights=False, export_apply=False)
meshes = len([o for o in bpy.data.objects if o.type == 'MESH'])
print('BUILD_REPORT ' + json.dumps({'meshes': meshes, 'bones': len(arm.data.bones),
                                    'anims': len(bpy.data.actions), 'out': OUT}))
