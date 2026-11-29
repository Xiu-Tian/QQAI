import bpy, math, os
from mathutils import Vector

sc = bpy.context.scene
OUT = r"C:\Users\89845\Desktop\AI\工作区\dsh\house3d\render"

# ---------- 世界：黄昏渐变天空（光遇那种暖橘到青蓝） ----------
w = sc.world
w.use_nodes = True
nt = w.node_tree
nt.nodes.clear()
tc = nt.nodes.new('ShaderNodeTexCoord')
sep = nt.nodes.new('ShaderNodeSeparateXYZ')
ramp = nt.nodes.new('ShaderNodeValToRGB')
bg = nt.nodes.new('ShaderNodeBackground')
out = nt.nodes.new('ShaderNodeOutputWorld')
nt.links.new(tc.outputs['Generated'], sep.inputs['Vector'])
nt.links.new(sep.outputs['Z'], ramp.inputs['Fac'])
nt.links.new(ramp.outputs['Color'], bg.inputs['Color'])
nt.links.new(bg.outputs['Background'], out.inputs['Surface'])
els = ramp.color_ramp.elements
els[0].position = 0.35
els[0].color = (0.42, 0.52, 0.60, 1)     # 地平线：雾青
els[1].position = 0.75
els[1].color = (0.10, 0.14, 0.24, 1)     # 天顶：夜蓝
mid = ramp.color_ramp.elements.new(0.52)
mid.color = (0.95, 0.66, 0.42, 1)        # 中间一条暖橘
bg.inputs[1].default_value = 1.0

# ---------- 门打开：把门扇转开，别挡视线 ----------
door = bpy.data.objects.get("DSLAB")
if door:
    door.rotation_euler = (0, 0, math.radians(-72))
    door.location = (6.0, 0.06, 1.02)

# ---------- 灯光收敛：一个暖主光 + 窗光 + 灯罩 ----------
for o in list(sc.objects):
    if o.type == 'LIGHT':
        bpy.data.objects.remove(o, do_unlink=True)

def light(name, kind, loc, energy, color, rot=None, size=None):
    ld = bpy.data.lights.new(name, kind)
    ld.energy = energy
    ld.color = color
    if size and kind == 'AREA':
        ld.size = size
        ld.size_y = size * 0.7
    ob = bpy.data.objects.new(name, ld)
    ob.location = loc
    if rot:
        ob.rotation_euler = rot
    sc.collection.objects.link(ob)
    return ob

light("SunWarm", 'SUN', (0, 0, 10), 4.2, (1.0, 0.82, 0.60)).rotation_euler = (math.radians(48), math.radians(6), math.radians(20))
light("WinCool", 'AREA', (3.9, 9.4, 2.2), 420, (0.70, 0.85, 1.0), rot=(math.radians(-72), 0, math.radians(180)), size=4.4)
light("LampGlow", 'POINT', (4.55, 6.6, 1.45), 70, (1.0, 0.76, 0.46)).data.shadow_soft_size = 0.2
light("Bounce", 'AREA', (2.0, 1.6, 2.6), 120, (1.0, 0.88, 0.72), rot=(math.radians(70), 0, math.radians(15)), size=5.0)

# ---------- 相机：宽一点、高一点，像娃娃屋 ----------
cam = bpy.data.objects.get("Cam")
cam.data.lens = 26
cam.location = (13.2, -9.4, 9.6)
tgt = Vector((4.0, 4.0, 0.7))
cam.rotation_euler = (tgt - cam.location).to_track_quat('-Z', 'Y').to_euler()
cam.data.dof.use_dof = True
cam.data.dof.focus_distance = (tgt - cam.location).length
cam.data.dof.aperture_fstop = 6.3

# ---------- 色调：AgX + 高对比 + 泛光 ----------
sc.view_settings.view_transform = 'AgX'
try:
    sc.view_settings.look = 'AgX - Punchy'
except Exception:
    pass
sc.view_settings.exposure = 0.35
sc.render.resolution_x, sc.render.resolution_y = 1800, 1100
sc.eevee.taa_render_samples = 128

# 合成：泛光 + 暗角
sc.use_nodes = True
ct = sc.node_tree
ct.nodes.clear()
rl = ct.nodes.new('CompositorNodeRLayers')
glare = ct.nodes.new('CompositorNodeGlare')
glare.glare_type = 'FOG_GLOW'
glare.quality = 'HIGH'
glare.threshold = 0.9
glare.size = 9
comp = ct.nodes.new('CompositorNodeComposite')
ct.links.new(rl.outputs['Image'], glare.inputs['Image'])
ct.links.new(glare.outputs['Image'], comp.inputs['Image'])

# 藏近侧墙
for o in sc.objects:
    if o.type == 'MESH' and (o.name.startswith("WALL_S") or o.name.startswith("WALL_W")):
        o.hide_render = True

sc.render.filepath = os.path.join(OUT, "sky_01.png")
bpy.ops.render.render(write_still=True)
print("SKY1", os.path.getsize(sc.render.filepath))
