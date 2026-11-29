"""大肥鱼的家 · 3D 房间（米制重建，Blender 4.2）
真实尺度：房间 8.0 × 8.0 m，墙高 2.7 m，家具按真实尺寸（床 1.6×2.0、书桌 1.4×0.7…）。
坐标：X 向右、Y 向里、Z 向上；房间中心在 (4,4)。
"""
import bpy, math, os, json
from mathutils import Vector

OUT = r"C:\Users\89845\Desktop\AI\工作区\dsh\house3d"
os.makedirs(OUT, exist_ok=True)

# ---------- 清场 ----------
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
for c in list(bpy.data.collections):
    bpy.data.collections.remove(c)
sc = bpy.context.scene
sc.unit_settings.system = 'METRIC'

def coll(name):
    c = bpy.data.collections.new(name)
    sc.collection.children.link(c)
    return c

C_ROOM = coll("COL_Room")
C_FURN = coll("COL_Furniture")
C_DETAIL = coll("COL_Detail")

def mat(name, rgb, rough=0.65, metal=0.0, alpha=1.0):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None) or nt.nodes.new('ShaderNodeBsdfPrincipled')
    o = next((n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL'), None) or nt.nodes.new('ShaderNodeOutputMaterial')
    if not o.inputs[0].is_linked:
        nt.links.new(b.outputs[0], o.inputs[0])
    b.inputs[0].default_value = (*rgb, 1.0)
    b.inputs[2].default_value = rough
    b.inputs[1].default_value = metal
    if alpha < 1.0:
        b.inputs[4].default_value = alpha
        try:
            m.surface_render_method = 'BLENDED'
        except Exception:
            pass
    return m

M = {
    "floor":  mat("Floor_A", (0.53, 0.37, 0.23), 0.55),
    "floorB": mat("Floor_B", (0.47, 0.32, 0.19), 0.6),
    "wall":   mat("Wall", (0.88, 0.84, 0.76), 0.9),
    "trim":   mat("Trim", (0.96, 0.94, 0.90), 0.7),
    "wood":   mat("Wood", (0.44, 0.29, 0.18), 0.6),
    "woodL":  mat("WoodLight", (0.64, 0.47, 0.29), 0.55),
    "woodD":  mat("WoodDark", (0.27, 0.17, 0.10), 0.7),
    "fabric": mat("FabricBlue", (0.40, 0.48, 0.66), 0.95),
    "fabricL": mat("FabricBlueL", (0.66, 0.73, 0.87), 0.95),
    "pink":   mat("Pink", (0.84, 0.56, 0.63), 0.95),
    "cloth":  mat("Cloth", (0.95, 0.94, 0.90), 0.9),
    "metal":  mat("Metal", (0.66, 0.70, 0.74), 0.3, 0.9),
    "dark":   mat("Dark", (0.10, 0.11, 0.13), 0.5),
    "green":  mat("Green", (0.27, 0.44, 0.24), 0.9),
    "green2": mat("Green2", (0.19, 0.33, 0.17), 0.9),
    "pot":    mat("Pot", (0.64, 0.40, 0.30), 0.8),
    "water":  mat("Water", (0.28, 0.60, 0.74), 0.15, 0.0, 0.7),
    "glass":  mat("Glass", (0.80, 0.90, 0.95), 0.05, 0.0, 0.25),
    "warm":   mat("Warm", (1.0, 0.87, 0.64), 0.5),
    "rug":    mat("Rug", (0.36, 0.20, 0.22), 0.95),
    "rugIn":  mat("RugIn", (0.72, 0.52, 0.44), 0.95),
    "screen": mat("Screen", (0.35, 0.72, 0.82), 0.3),
}

def box(n, size, loc, m, c=C_FURN, rot=(0, 0, 0), bev=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object
    o.name = n
    o.scale = (size[0], size[1], size[2])
    o.rotation_euler = rot
    for col in list(o.users_collection):
        col.objects.unlink(o)
    c.objects.link(o)
    o.data.materials.append(m)
    if bev > 0:
        md = o.modifiers.new("bev", 'BEVEL')
        md.width = bev
        md.segments = 2
    return o

def cyl(n, r, h, loc, m, c=C_FURN, rot=(0, 0, 0), v=24):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=h, vertices=v, location=loc)
    o = bpy.context.object
    o.name = n
    o.rotation_euler = rot
    for col in list(o.users_collection):
        col.objects.unlink(o)
    c.objects.link(o)
    o.data.materials.append(m)
    return o

def sph(n, r, loc, m, c=C_FURN, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=loc, segments=20, ring_count=12)
    o = bpy.context.object
    o.name = n
    o.scale = scale
    for col in list(o.users_collection):
        col.objects.unlink(o)
    c.objects.link(o)
    o.data.materials.append(m)
    return o

# ---------- 房间 8×8 m ----------
R = 8.0
H = 2.7
T = 0.15

# 地板：一条条木板（宽 0.5 m），交错颜色
plank_w = 0.5
i = 0
y = 0.0
while y < R - 0.01:
    box(f"FLOOR_{i}", (R, plank_w - 0.012, 0.04), (R / 2, y + plank_w / 2, -0.02),
        M["floor"] if i % 2 else M["floorB"], C_ROOM)
    y += plank_w
    i += 1

# 南墙（y=0）留 0.9 m 门洞，位置 x=6.6
door_x0, door_x1 = 6.0, 7.0
box("WALL_S1", ((door_x0) / 2, T, H), (door_x0 / 2, 0, H / 2), M["wall"], C_ROOM)
box("WALL_S2", ((R - door_x1) / 2, T, H), (door_x1 + (R - door_x1) / 2, 0, H / 2), M["wall"], C_ROOM)
box("WALL_S3", (door_x1 - door_x0, T, H - 2.1), ((door_x0 + door_x1) / 2, 0, 2.1 + (H - 2.1) / 2), M["wall"], C_ROOM)

# 北墙（y=R）：两扇窗 1.2×1.3，窗台 1.0
wins = [(1.6, 2.8), (5.2, 6.4)]
edges = [0.0]
for a, b in wins:
    edges += [a, b]
edges.append(R)
# 竖向分块
for k in range(0, len(edges) - 1, 2):
    a, b = edges[k], edges[k + 1]
    box(f"WALL_N{k}", (b - a, T, H), ((a + b) / 2, R, H / 2), M["wall"], C_ROOM)
# 窗户上下
for a, b in wins:
    box(f"WIN_B_{a}", (b - a, T, 1.0), ((a + b) / 2, R, 0.5), M["wall"], C_ROOM)
    box(f"WIN_A_{a}", (b - a, T, H - 2.3), ((a + b) / 2, R, 2.3 + (H - 2.3) / 2), M["wall"], C_ROOM)

# 东西墙
box("WALL_W", (T, R, H), (0, R / 2, H / 2), M["wall"], C_ROOM)
box("WALL_E", (T, R, H), (R, R / 2, H / 2), M["wall"], C_ROOM)

# 踢脚线 + 顶角线
for (x, y, sx, sy) in [(R / 2, 0.09, R, 0.06), (R / 2, R - 0.09, R, 0.06),
                       (0.09, R / 2, 0.06, R), (R - 0.09, R / 2, 0.06, R)]:
    box(f"SKIRT{int(x*10)}_{int(y*10)}", (sx, sy, 0.12), (x, y, 0.06), M["trim"], C_DETAIL)
    box(f"CROWN{int(x*10)}_{int(y*10)}", (sx, sy, 0.08), (x, y, H - 0.04), M["trim"], C_DETAIL)

# 窗户：框 + 玻璃 + 窗台
for a, b in wins:
    cx = (a + b) / 2
    box(f"WFRAME{a}", (b - a + 0.12, 0.16, 1.42), (cx, R - 0.02, 1.65), M["trim"], C_DETAIL)
    box(f"WGLASS{a}", (b - a - 0.08, 0.03, 1.22), (cx, R - 0.06, 1.65), M["glass"], C_DETAIL)
    box(f"WMULL{a}", (0.05, 0.06, 1.22), (cx, R - 0.06, 1.65), M["trim"], C_DETAIL)
    box(f"WSILL{a}", (b - a + 0.2, 0.22, 0.05), (cx, R - 0.14, 0.98), M["trim"], C_DETAIL)

# 门：框 + 门扇 + 把手
box("DFRAME_L", (0.08, 0.16, 2.1), (door_x0, 0.05, 1.05), M["woodD"], C_ROOM)
box("DFRAME_R", (0.08, 0.16, 2.1), (door_x1, 0.05, 1.05), M["woodD"], C_ROOM)
box("DFRAME_T", (door_x1 - door_x0 + 0.1, 0.16, 0.08), ((door_x0 + door_x1) / 2, 0.05, 2.14), M["woodD"], C_ROOM)
box("DSLAB", (door_x1 - door_x0 - 0.1, 0.05, 2.0), ((door_x0 + door_x1) / 2, 0.05, 1.02), M["woodL"], C_ROOM, bev=0.008)
sph("DKNOB", 0.035, (door_x1 - 0.16, 0.1, 1.02), M["metal"], C_DETAIL, scale=(1, 0.6, 1))

# ---------- 家具（真实尺寸） ----------
def bed(x, y):
    """1.6 × 2.0 的床，床头在 -Y 侧"""
    w, d = 1.6, 2.0
    cx, cy = x + w / 2, y + d / 2
    box("BED_FRAME", (w, d, 0.24), (cx, cy, 0.12), M["wood"])
    box("BED_MATTRESS", (w - 0.1, d - 0.12, 0.2), (cx, cy, 0.34), M["cloth"], bev=0.02)
    box("BED_BLANKET", (w - 0.06, d * 0.55, 0.08), (cx, cy + d * 0.18, 0.46), M["pink"], bev=0.02)
    box("BED_PILLOW1", (w * 0.7, 0.34, 0.1), (cx, y + 0.26, 0.46), M["cloth"], bev=0.03)
    box("BED_PILLOW2", (w * 0.7, 0.34, 0.1), (cx, y + 0.26, 0.56), M["cloth"], bev=0.03)
    box("BED_HEAD", (w, 0.08, 0.62), (cx, y + 0.04, 0.31), M["woodL"])

def desk(x, y):
    w, d = 1.4, 0.7
    cx, cy = x + w / 2, y + d / 2
    box("DESK_TOP", (w, d, 0.05), (cx, cy, 0.75), M["woodL"])
    box("DESK_L", (0.05, d - 0.06, 0.73), (x + 0.03, cy, 0.365), M["wood"])
    box("DESK_R", (0.05, d - 0.06, 0.73), (x + w - 0.03, cy, 0.365), M["wood"])
    box("DESK_BACK", (w - 0.1, 0.04, 0.34), (cx, y + d - 0.03, 0.58), M["woodD"])
    box("MON_STAND", (0.2, 0.14, 0.02), (cx, cy + 0.12, 0.785), M["dark"])
    box("MON_NECK", (0.05, 0.05, 0.14), (cx, cy + 0.12, 0.87), M["dark"])
    box("MON_PANEL", (0.62, 0.03, 0.36), (cx, cy + 0.12, 1.12), M["dark"], bev=0.006)
    box("MON_SCREEN", (0.58, 0.01, 0.32), (cx, cy + 0.105, 1.12), M["screen"])
    box("KEYBOARD", (0.34, 0.13, 0.02), (cx, cy - 0.02, 0.79), M["cloth"])
    box("BOOK_A", (0.16, 0.12, 0.03), (cx - 0.42, cy + 0.08, 0.795), M["fabricL"])
    box("BOOK_B", (0.15, 0.11, 0.025), (cx - 0.42, cy + 0.08, 0.822), M["pink"])

def bookshelf(x, y):
    w, d, h = 1.4, 0.32, 2.0
    cx, cy = x + w / 2, y + d / 2
    box("SH_BODY", (w, d, h), (cx, cy, h / 2), M["wood"])
    box("SH_BACK", (w - 0.06, 0.02, h - 0.08), (cx, cy + d / 2 - 0.02, h / 2), M["woodD"])
    for i in range(4):
        z = 0.42 + i * 0.44
        box(f"SH_SHELF{i}", (w - 0.08, d - 0.04, 0.03), (cx, cy, z), M["woodL"])
        bx, k = x + 0.06, 0
        while bx < x + w - 0.14:
            bw = 0.035 + (k % 3) * 0.006
            bh = 0.19 + (k % 4) * 0.018
            box(f"BOOK_{i}_{k}", (bw, d * 0.62, bh), (bx + bw / 2, cy, z + 0.015 + bh / 2),
                [M["pink"], M["fabric"], M["fabricL"], M["warm"], M["green"]][k % 5])
            bx += bw + 0.006
            k += 1

def wardrobe(x, y):
    w, d, h = 1.1, 0.6, 2.05
    cx, cy = x + w / 2, y + d / 2
    box("WB_BODY", (w, d, h), (cx, cy, h / 2), M["trim"])
    box("WB_TOP", (w + 0.04, d + 0.03, 0.05), (cx, cy, h + 0.01), M["wall"] if "wall" in M else M["trim"])
    box("WB_D1", (w / 2 - 0.03, 0.03, h - 0.12), (cx - w / 4, cy - d / 2 - 0.01, h / 2), M["fabricL"])
    box("WB_D2", (w / 2 - 0.03, 0.03, h - 0.12), (cx + w / 4, cy - d / 2 - 0.01, h / 2), M["fabricL"])
    cyl("WB_H1", 0.012, 0.1, (cx - 0.06, cy - d / 2 - 0.03, h / 2), M["metal"], rot=(math.radians(90), 0, 0), v=10)
    cyl("WB_H2", 0.012, 0.1, (cx + 0.06, cy - d / 2 - 0.03, h / 2), M["metal"], rot=(math.radians(90), 0, 0), v=10)

def nightstand(x, y):
    w, d, h = 0.45, 0.4, 0.55
    cx, cy = x + w / 2, y + d / 2
    box("NS_BODY", (w, d, h), (cx, cy, h / 2), M["wood"])
    box("NS_TOP", (w + 0.03, d + 0.03, 0.03), (cx, cy, h + 0.015), M["woodL"])
    box("NS_D1", (w - 0.06, 0.02, 0.14), (cx, cy - d / 2 - 0.01, h * 0.68), M["woodL"])
    cyl("NS_K1", 0.012, 0.02, (cx, cy - d / 2 - 0.03, h * 0.68), M["metal"], rot=(math.radians(90), 0, 0), v=8)

def sofa(x, y):
    w, d = 1.9, 0.85
    cx, cy = x + w / 2, y + d / 2
    box("SOFA_BASE", (w, d, 0.32), (cx, cy, 0.16), M["fabric"], bev=0.02)
    box("SOFA_SEAT_L", (w * 0.46, d - 0.2, 0.14), (cx - w * 0.12, cy + 0.02, 0.37), M["fabricL"], bev=0.03)
    box("SOFA_SEAT_R", (w * 0.46, d - 0.2, 0.14), (cx + w * 0.12, cy + 0.02, 0.37), M["fabricL"], bev=0.03)
    box("SOFA_BACK", (w, 0.16, 0.44), (cx, y + 0.08, 0.54), M["fabric"], bev=0.02)
    box("SOFA_ARM_L", (0.14, d - 0.04, 0.3), (x + 0.07, cy, 0.47), M["fabric"], bev=0.02)
    box("SOFA_ARM_R", (0.14, d - 0.04, 0.3), (x + w - 0.07, cy, 0.47), M["fabric"], bev=0.02)

def table_round(x, y):
    cx, cy = x, y
    cyl("TBL_TOP", 0.55, 0.05, (cx, cy, 0.72), M["woodL"], v=32)
    cyl("TBL_PED", 0.06, 0.68, (cx, cy, 0.36), M["wood"], v=16)
    cyl("TBL_FOOT", 0.26, 0.04, (cx, cy, 0.02), M["wood"], v=24)

def rug(x, y):
    box("RUG_A", (2.4, 1.8, 0.02), (x, y, 0.01), M["rug"], C_DETAIL)
    box("RUG_B", (2.1, 1.5, 0.022), (x, y, 0.014), M["rugIn"], C_DETAIL)
    box("RUG_C", (1.4, 0.9, 0.024), (x, y, 0.017), M["rug"], C_DETAIL)

def floor_lamp(x, y):
    cyl("LAMP_BASE", 0.16, 0.04, (x, y, 0.02), M["dark"], v=24)
    cyl("LAMP_POLE", 0.02, 1.45, (x, y, 0.74), M["dark"], v=10)
    cyl("LAMP_SHADE", 0.2, 0.26, (x, y, 1.55), M["warm"], v=28)
    ld = bpy.data.lights.new("LampLight", 'POINT')
    ld.energy = 30
    ld.color = (1.0, 0.84, 0.62)
    lo = bpy.data.objects.new("LampLight", ld)
    lo.location = (x, y, 1.45)
    C_DETAIL.objects.link(lo)

def plant(x, y, s=1.0):
    cyl("POT", 0.17 * s, 0.24 * s, (x, y, 0.12 * s), M["pot"], v=20)
    cyl("SOIL", 0.15 * s, 0.02, (x, y, 0.24 * s), M["woodD"], v=20)
    cyl("STEM", 0.02 * s, 0.34 * s, (x, y, 0.42 * s), M["green2"], v=8)
    for i, (r, dz, ang) in enumerate([(0.23, 0.6, 0), (0.17, 0.52, 2.0), (0.16, 0.5, 4.0)]):
        sph(f"LEAF{i}", r * s, (x + math.cos(ang) * 0.12 * s, y + math.sin(ang) * 0.12 * s, dz * s),
            M["green"] if i % 2 == 0 else M["green2"], scale=(1, 1, 0.8))

def tv_stand(x, y):
    w, d, h = 1.6, 0.45, 0.5
    cx, cy = x + w / 2, y + d / 2
    box("TVS_BODY", (w, d, h), (cx, cy, h / 2), M["dark"])
    box("TVS_TOP", (w + 0.04, d + 0.03, 0.04), (cx, cy, h + 0.02), M["woodD"])
    box("TV_FOOT", (0.4, 0.18, 0.03), (cx, cy, h + 0.05), M["dark"])
    box("TV_NECK", (0.06, 0.06, 0.16), (cx, cy, h + 0.14), M["dark"])
    box("TV_PANEL", (1.0, 0.05, 0.56), (cx, cy, h + 0.5), M["dark"], bev=0.008)
    box("TV_SCREEN", (0.94, 0.02, 0.5), (cx, cy - 0.035, h + 0.5), M["screen"])

def fishtank(x, y):
    w, d = 1.2, 0.5
    cx, cy = x + w / 2, y + d / 2
    box("TANK_STAND", (w, d, 0.45), (cx, cy, 0.225), M["wood"])
    box("TANK_GLASS", (w, d, 0.42), (cx, cy, 0.66), M["glass"])
    box("TANK_WATER", (w - 0.06, d - 0.06, 0.3), (cx, cy, 0.61), M["water"])
    sph("TANK_ROCK", 0.07, (cx + 0.24, cy, 0.5), M["woodD"], scale=(1.2, 1, 0.7))

def food_bowl(x, y):
    cyl("BOWL", 0.16, 0.12, (x, y, 0.06), M["fabric"], v=24)
    cyl("BOWL_IN", 0.13, 0.03, (x, y, 0.11), M["woodL"], v=24)
    for i in range(4):
        a = i * math.pi / 2
        sph(f"FOOD{i}", 0.028, (x + math.cos(a) * 0.06, y + math.sin(a) * 0.06, 0.12), M["pot"])

def painting(x, y, z=1.7):
    box("PAINT_FRAME", (0.9, 0.05, 0.65), (x, y, z), M["woodD"], C_DETAIL)
    box("PAINT_CANVAS", (0.82, 0.02, 0.57), (x, y + 0.035, z), M["fabric"], C_DETAIL)
    box("PAINT_MOTIF", (0.5, 0.01, 0.18), (x, y + 0.05, z + 0.06), M["warm"], C_DETAIL)

# ---------- 摆位（8×8 的房间） ----------
bed(1.0, 5.6)                       # 左后角
nightstand(2.72, 6.6)               # 床头旁
wardrobe(6.2, 6.9)                  # 右后角，靠北墙
bookshelf(0.5, 3.4)                 # 西墙
desk(3.2, 7.0)                      # 北墙下，窗边
plant(0.5, 1.4)                     # 西南角
floor_lamp(4.55, 6.6)               # 房间中间偏后
rug(3.4, 3.4)                       # 地毯
sofa(4.4, 1.2)                      # 南侧，面向房间
table_round(3.9, 3.3)               # 地毯中间
tv_stand(1.2, 0.9)                  # 西南角，电视朝北
fishtank(6.0, 1.0)                  # 东南角
food_bowl(5.2, 2.2)                 # 食盆
painting(3.6, 0.07, 1.75)           # 南墙挂画

# ---------- 灯光 + 相机 ----------
world = bpy.data.worlds.get("World") or bpy.data.worlds.new("World")
sc.world = world
world.use_nodes = True
bg = next((n for n in world.node_tree.nodes if n.type == 'BACKGROUND'), None)
if bg:
    bg.inputs[0].default_value = (0.55, 0.62, 0.72, 1)   # 窗外天光
    bg.inputs[1].default_value = 0.9

sun_d = bpy.data.lights.new("Sun", 'SUN')
sun_d.energy = 3.0
sun_d.angle = math.radians(6)
sun = bpy.data.objects.new("Sun", sun_d)
sun.rotation_euler = (math.radians(52), math.radians(4), math.radians(35))
C_DETAIL.objects.link(sun)

cam_d = bpy.data.cameras.new("Cam")
cam_d.lens = 32
cam = bpy.data.objects.new("Cam", cam_d)
C_DETAIL.objects.link(cam)
cam.location = (11.5, -6.0, 6.5)
tgt = Vector((4.0, 3.6, 0.9))
cam.rotation_euler = (tgt - cam.location).to_track_quat('-Z', 'Y').to_euler()
sc.camera = cam

sc.render.engine = 'BLENDER_EEVEE_NEXT'
sc.render.resolution_x, sc.render.resolution_y = 1400, 900
sc.eevee.taa_render_samples = 48
sc.render.filepath = os.path.join(OUT, "render", "room_metric.png")
os.makedirs(os.path.dirname(sc.render.filepath), exist_ok=True)
bpy.ops.render.render(write_still=True)

bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "dafeiyu_house.blend"))
glb = os.path.join(OUT, "dafeiyu_house.glb")
bpy.ops.export_scene.gltf(filepath=glb, export_format='GLB', use_selection=False)

meshes = [o for o in sc.objects if o.type == 'MESH']
print("METRIC " + json.dumps({
    "meshes": len(meshes),
    "verts": sum(len(o.data.vertices) for o in meshes),
    "glb_mb": round(os.path.getsize(glb) / 1048576, 2),
    "png": os.path.getsize(sc.render.filepath),
}, ensure_ascii=False))
