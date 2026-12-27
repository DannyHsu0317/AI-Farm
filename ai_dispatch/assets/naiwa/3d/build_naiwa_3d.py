#!/usr/bin/env python3
"""
Blender 4.2+ Python script: procedural 3D modeling, rigging, 7 open-front outfits,
Cycles CPU transparent rendering (front + side + 12 UI icons) for the Naiwa mascot.

Usage:
  blender --background --python build_naiwa_3d.py -- [--samples 36] [--mode all]
"""
import os
import sys
import math
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
NAIWA_DIR = os.path.dirname(SCRIPT_DIR)
MASCOT_OUT_DIR = os.path.join(NAIWA_DIR, "mascot")
BLEND_PATH = os.path.join(SCRIPT_DIR, "naiwa_mascot.blend")

# Parse args after "--"
ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
SAMPLES = 36
MODE = "all"
EXTRA_OUT_DIR = None
i = 0
while i < len(ARGV):
    if ARGV[i] == "--samples" and i + 1 < len(ARGV):
        SAMPLES = int(ARGV[i + 1])
        i += 2
    elif ARGV[i] == "--mode" and i + 1 < len(ARGV):
        MODE = ARGV[i + 1]
        i += 2
    elif ARGV[i] == "--extra-out" and i + 1 < len(ARGV):
        EXTRA_OUT_DIR = ARGV[i + 1]
        i += 2
    else:
        i += 1

os.makedirs(MASCOT_OUT_DIR, exist_ok=True)
if EXTRA_OUT_DIR:
    os.makedirs(EXTRA_OUT_DIR, exist_ok=True)


# ---------------------------------------------------------------------------
# Color helpers (sRGB -> Linear for Blender Principled BSDF)
# ---------------------------------------------------------------------------
def srgb_to_lin(c):
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def hex_rgba(h, a=1.0):
    h = h.lstrip("#")
    r = srgb_to_lin(int(h[0:2], 16) / 255.0)
    g = srgb_to_lin(int(h[2:4], 16) / 255.0)
    b = srgb_to_lin(int(h[4:6], 16) / 255.0)
    return (r, g, b, a)


# ---------------------------------------------------------------------------
# Pear Body Mathematical Profile (single source of truth for body/belly/outfits!)
# Front faces -Y; Up is +Z; Right is +X; Left is -X (viewer perspective)
# ---------------------------------------------------------------------------
BODY_Z_MIN = 0.25
BODY_Z_MAX = 1.68


def body_profile(z):
    """Returns (rx, ry_front, ry_back, y_center) at height z. Plush rounded pear dome matching hero.png."""
    t = max(0.0, min(1.0, (z - BODY_Z_MIN) / (BODY_Z_MAX - BODY_Z_MIN)))
    if t < 0.06:
        u = t / 0.06
        s = math.sin(u * math.pi * 0.5)
        rx = 0.36 * (0.28 + 0.72 * s)
        ry_f = 0.33 * (0.28 + 0.72 * s)
        ry_b = 0.31 * (0.28 + 0.72 * s)
        yc = -0.02 * s
    else:
        # Wide plump pear belly around t=0.31 + smooth chubby round dome head (not pointy!)
        belly = math.exp(-((t - 0.30) / 0.28) ** 2)
        head = math.exp(-((t - 0.77) / 0.24) ** 2)
        top_taper = 1.0
        if t > 0.77:
            u = min(1.0, (t - 0.77) / 0.23)
            # Rounder spherical cap exponent 0.44 instead of sharp cone
            top_taper = max(0.04, 1.0 - u ** 2.15) ** 0.48
        rx = (0.22 + 0.25 * belly + 0.085 * head) * top_taper
        ry_f = (0.20 + 0.27 * belly + 0.082 * head) * top_taper
        ry_b = (0.20 + 0.21 * belly + 0.080 * head) * top_taper
        yc = -0.025 * belly + 0.008 * math.sin(t * math.pi)
    return rx, ry_f, ry_b, yc


def body_surface_point(z, theta, offset=0.0):
    """
    theta = 0 is pure front (-Y).
    theta = +pi/2 is +X (viewer's right).
    theta = -pi/2 is -X (viewer's left).
    theta = +-pi is pure back (+Y).
    """
    rx, ry_f, ry_b, yc = body_profile(z)
    sx = math.sin(theta)
    cf = math.cos(theta)  # +1 at front (-Y), -1 at back (+Y)
    ry = ry_f if cf >= 0 else ry_b
    x = (rx + offset) * sx
    y = yc - (ry + offset) * cf
    return Vector((x, y, z))


# ---------------------------------------------------------------------------
# Scene & Material Helpers
# ---------------------------------------------------------------------------
def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_collection(name, parent=None):
    col = bpy.data.collections.new(name)
    if parent is None:
        bpy.context.scene.collection.children.link(col)
    else:
        parent.children.link(col)
    return col


def link_to_col(obj, col):
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)


def set_smooth(obj):
    if obj.type != "MESH" or not obj.data:
        return
    mesh = obj.data
    n = len(mesh.polygons)
    if n > 0:
        mesh.polygons.foreach_set("use_smooth", [True] * n)
    mesh.update()


def add_subsurf(obj, levels=1, render_levels=2):
    mod = obj.modifiers.new("Subsurf", "SUBSURF")
    mod.levels = levels
    mod.render_levels = render_levels
    return mod


def add_solidify(obj, thickness=0.022, offset=1.0):
    mod = obj.modifiers.new("Solidify", "SOLIDIFY")
    mod.thickness = thickness
    mod.offset = offset
    mod.use_even_offset = True
    return mod


def add_bevel(obj, width=0.008, segments=2):
    mod = obj.modifiers.new("Bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(38)
    return mod


def make_mat(name, color_hex, roughness=0.55, metallic=0.0, sss=0.0,
             coat=0.0, coat_rough=0.12, emission_hex=None, emission_str=0.0,
             transmission=0.0, alpha=1.0):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = hex_rgba(color_hex, alpha)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.45
    if sss > 0 and "Subsurface Weight" in bsdf.inputs:
        bsdf.inputs["Subsurface Weight"].default_value = sss
        if "Subsurface Scale" in bsdf.inputs:
            bsdf.inputs["Subsurface Scale"].default_value = 0.04
    if coat > 0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough
    if emission_hex and emission_str > 0:
        bsdf.inputs["Emission Color"].default_value = hex_rgba(emission_hex, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_str
    if transmission > 0 and "Transmission Weight" in bsdf.inputs:
        bsdf.inputs["Transmission Weight"].default_value = transmission
    if alpha < 1.0 and "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = alpha
    return mat


def make_limb_gradient_mat(name, yellow_hex="#F8C832", olive_hex="#646822",
                           coord_axis="X", start=0.22, end=0.52):
    """Smooth organic yellow -> olive-green tip transition matching hero.png!"""
    mat = make_mat(name, yellow_hex, roughness=0.56, sss=0.10, coat=0.04)
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    abs_n = nt.nodes.new("ShaderNodeMath")
    abs_n.operation = "ABSOLUTE"
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = start
    mr.inputs["From Max"].default_value = end
    mr.clamp = True
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = hex_rgba(yellow_hex)
    ramp.color_ramp.elements[1].position = 1.0
    ramp.color_ramp.elements[1].color = hex_rgba(olive_hex)

    nt.links.new(tex_coord.outputs["Object"], sep.inputs["Vector"])
    if coord_axis == "X":
        nt.links.new(sep.outputs["X"], abs_n.inputs[0])
        nt.links.new(abs_n.outputs["Value"], mr.inputs["Value"])
    else:
        nt.links.new(sep.outputs[coord_axis], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def make_eye_iris_mat():
    mat = make_mat("Mat_Eye_Iris", "#86C86C", roughness=0.08, coat=1.0, coat_rough=0.04)
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    grad = nt.nodes.new("ShaderNodeTexGradient")
    grad.gradient_type = "SPHERICAL"
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Location"].default_value = (0.0, 0.0, 0.0)
    mapping.inputs["Scale"].default_value = (1.0, 1.0, 1.0)
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = hex_rgba("#4E8840")
    e1 = ramp.color_ramp.elements.new(0.42)
    e1.color = hex_rgba("#76BC60")
    ramp.color_ramp.elements[2].position = 0.90
    ramp.color_ramp.elements[2].color = hex_rgba("#A8DF8C")
    nt.links.new(tc.outputs["Object"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], grad.inputs["Vector"])
    nt.links.new(grad.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def build_materials():
    return {
        "yellow": make_mat("Mat_Naiwa_Yellow", "#F8C32A", roughness=0.58, sss=0.10, coat=0.04),
        "belly": make_mat("Mat_Naiwa_Belly", "#FCEAB2", roughness=0.64, sss=0.08, coat=0.02),
        "olive": make_mat("Mat_Naiwa_Olive", "#626620", roughness=0.58, sss=0.06, coat=0.04),
        "arm_grad": make_limb_gradient_mat("Mat_Naiwa_Arm", "#F8C32A", "#5B601E", "X", 0.54, 0.70),
        "leg_grad": make_limb_gradient_mat("Mat_Naiwa_Leg", "#F8C32A", "#5B601E", "Z", 0.21, 0.09),
        "iris": make_eye_iris_mat(),
        "pupil": make_mat("Mat_Eye_Pupil", "#0C0E0D", roughness=0.03, coat=1.0, coat_rough=0.02),
        "catchlight": make_mat("Mat_Eye_Catchlight", "#FFFFFF", roughness=0.05, emission_hex="#FFFFFF", emission_str=1.5),
        "mouth_in": make_mat("Mat_Mouth_In", "#2A1214", roughness=0.80),
        "tongue": make_mat("Mat_Tongue", "#DF6B6B", roughness=0.52, sss=0.15),
        "tooth": make_mat("Mat_Tooth", "#FFFDF7", roughness=0.25),
        # Outfits
        "hardhat": make_mat("Mat_Hardhat_Yellow", "#F5B810", roughness=0.24, coat=0.65, coat_rough=0.12),
        "denim": make_mat("Mat_Denim_Blue", "#35588D", roughness=0.82),
        "brass": make_mat("Mat_Brass", "#E2B242", roughness=0.26, metallic=0.92),
        "wood": make_mat("Mat_Clipboard_Wood", "#9B6D43", roughness=0.62),
        "paper": make_mat("Mat_Paper", "#FAF8F2", roughness=0.85),
        "ink": make_mat("Mat_Ink", "#546072", roughness=0.70),
        "space_white": make_mat("Mat_Space_White", "#EDF1F6", roughness=0.30, coat=0.45),
        "space_silver": make_mat("Mat_Space_Silver", "#B0BCC8", roughness=0.24, metallic=0.85),
        "visor": make_mat("Mat_Space_Visor", "#8EC5F8", roughness=0.04, transmission=0.82, alpha=0.22, coat=0.85),
        "led_blue": make_mat("Mat_LED_Blue", "#2898FF", roughness=0.2, emission_hex="#2898FF", emission_str=2.2),
        "led_green": make_mat("Mat_LED_Green", "#38D678", roughness=0.2, emission_hex="#38D678", emission_str=2.0),
        "led_amber": make_mat("Mat_LED_Amber", "#FFBE30", roughness=0.2, emission_hex="#FFBE30", emission_str=1.8),
        "server_dark": make_mat("Mat_Server_Dark", "#2E3542", roughness=0.42, metallic=0.45),
        "tweed": make_mat("Mat_Detective_Tweed", "#7D6247", roughness=0.84),
        "khaki": make_mat("Mat_Detective_Khaki", "#A98964", roughness=0.78),
        "tablet_body": make_mat("Mat_Tablet_Body", "#272C36", roughness=0.30, metallic=0.6),
        "tablet_screen": make_mat("Mat_Tablet_Screen", "#64C2FF", roughness=0.12, emission_hex="#64C2FF", emission_str=1.3),
        "fire_red": make_mat("Mat_Fire_Red", "#D42E26", roughness=0.38, coat=0.35),
        "fire_helmet": make_mat("Mat_Fire_Helmet", "#DF3026", roughness=0.20, coat=0.75),
        "reflect_yellow": make_mat("Mat_Reflect_Yellow", "#F4D93A", roughness=0.32, emission_hex="#F4D93A", emission_str=0.25),
        "mega_orange": make_mat("Mat_Megaphone_Orange", "#FF8A22", roughness=0.30, coat=0.40),
        "pajama_blue": make_mat("Mat_Pajama_Blue", "#94B8DB", roughness=0.82),
        "pajama_pipe": make_mat("Mat_Pajama_Pipe", "#F2F6FC", roughness=0.78),
        "pillow_lav": make_mat("Mat_Pillow_Lavender", "#D4C2EC", roughness=0.86),
        "slipper_blue": make_mat("Mat_Slipper_Blue", "#9DB8D6", roughness=0.88),
        "suit_black": make_mat("Mat_Suit_Black", "#252830", roughness=0.60),
        "shades_dark": make_mat("Mat_Shades_Dark", "#101216", roughness=0.05, metallic=0.2, coat=1.0),
        "gold_chain": make_mat("Mat_Gold_Chain", "#F2BD2E", roughness=0.18, metallic=0.98),
        "navy_robe": make_mat("Mat_Navy_Robe", "#23305C", roughness=0.78),
        "star_gold": make_mat("Mat_Star_Gold", "#FFD84D", roughness=0.28, metallic=0.72, emission_hex="#FFD84D", emission_str=0.35),
        "cloud_white": make_mat("Mat_Cloud_White", "#EBF1FA", roughness=0.86, sss=0.25),
        "book_olive": make_mat("Mat_Book_Olive", "#6E7E48", roughness=0.65),
        "book_blue": make_mat("Mat_Book_Blue", "#4A78B8", roughness=0.65),
        "clock_rim": make_mat("Mat_Clock_Rim", "#6B563E", roughness=0.42, metallic=0.35),
    }


# ---------------------------------------------------------------------------
# Mesh Builders (Base Character)
# ---------------------------------------------------------------------------
def build_pear_body(col, mat):
    bm = bmesh.new()
    segs = 48
    rings = 30
    ring_verts = []
    for ri in range(rings + 1):
        t = ri / rings
        # Concentrate rings slightly near bottom & top dome for silky smoothness
        z = BODY_Z_MIN + (BODY_Z_MAX - BODY_Z_MIN) * (0.5 - 0.5 * math.cos(t * math.pi))
        if ri == 0:
            v = bm.verts.new((0.0, -0.005, BODY_Z_MIN))
            ring_verts.append([v])
        elif ri == rings:
            v = bm.verts.new((0.0, 0.0, BODY_Z_MAX))
            ring_verts.append([v])
        else:
            rv = []
            for si in range(segs):
                theta = (si / segs) * 2.0 * math.pi
                rv.append(bm.verts.new(body_surface_point(z, theta, offset=0.0)))
            ring_verts.append(rv)

    # Bottom fan
    bot = ring_verts[0][0]
    first = ring_verts[1]
    for si in range(segs):
        bm.faces.new((bot, first[(si + 1) % segs], first[si]))

    # Middle quads
    for ri in range(1, len(ring_verts) - 2):
        r0 = ring_verts[ri]
        r1 = ring_verts[ri + 1]
        for si in range(segs):
            sn = (si + 1) % segs
            bm.faces.new((r0[si], r0[sn], r1[sn], r1[si]))

    # Top fan
    top = ring_verts[-1][0]
    last = ring_verts[-2]
    for si in range(segs):
        bm.faces.new((last[si], last[(si + 1) % segs], top))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("Naiwa_Body")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("Naiwa_Body", mesh)
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    add_subsurf(obj, 1, 2)
    return obj


def build_belly_patch(col, mat):
    """Plump convex milk-white oval belly conforming smoothly to the pear front."""
    bm = bmesh.new()
    rows = 24
    cols = 28
    z_bot, z_top = 0.43, 1.11
    z_mid = 0.5 * (z_bot + z_top)
    z_rad = 0.5 * (z_top - z_bot)
    th_max = math.radians(49)

    grid = []
    for r in range(rows + 1):
        v = -1.0 + 2.0 * (r / rows)  # -1..1
        # Slightly pear-shaped belly (wider at bottom-middle)
        width_scale = math.sqrt(max(0.0, 1.0 - v * v)) * (1.06 - 0.14 * v)
        row_vs = []
        for c in range(cols + 1):
            u = -1.0 + 2.0 * (c / cols)
            theta = u * th_max * width_scale
            z = z_mid + v * z_rad
            # Smooth convex feather edge so belly merges gently with body
            r_norm = math.sqrt(u * u + v * v)
            bump = 0.016 * max(0.0, 1.0 - r_norm * r_norm * 0.92) + 0.005
            pt = body_surface_point(z, theta, offset=bump)
            row_vs.append(bm.verts.new(pt))
        grid.append(row_vs)

    for r in range(rows):
        for c in range(cols):
            bm.faces.new((grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("Naiwa_Belly")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("Naiwa_Belly", mesh)
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    add_subsurf(obj, 1, 2)
    return obj


def make_tube_mesh(name, points_radii, segs=16, cap_ends=True):
    """Creates a smooth organic tube along [(Vector, rx, ry), ...]."""
    bm = bmesh.new()
    rings = []
    n = len(points_radii)
    for idx, (pt, rx, ry) in enumerate(points_radii):
        if idx == 0:
            tan = (points_radii[1][0] - pt).normalized()
        elif idx == n - 1:
            tan = (pt - points_radii[idx - 1][0]).normalized()
        else:
            tan = (points_radii[idx + 1][0] - points_radii[idx - 1][0]).normalized()
        up = Vector((0, 0, 1)) if abs(tan.z) < 0.92 else Vector((0, -1, 0))
        side = tan.cross(up).normalized()
        binorm = side.cross(tan).normalized()
        rv = []
        for s in range(segs):
            a = (s / segs) * 2.0 * math.pi
            p = pt + side * (math.cos(a) * rx) + binorm * (math.sin(a) * ry)
            rv.append(bm.verts.new(p))
        rings.append(rv)

    for idx in range(n - 1):
        r0, r1 = rings[idx], rings[idx + 1]
        for s in range(segs):
            sn = (s + 1) % segs
            bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))

    if cap_ends:
        bm.faces.new(rings[0][::-1])
        bm.faces.new(rings[-1])

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    return mesh


def add_uv_sphere(name, col, mat, loc, scale=(1, 1, 1), rot=(0, 0, 0), segs=24, rings=16):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segs, ring_count=rings, radius=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    return obj


def build_arm_and_hand(side, col, mat_arm, mat_olive):
    """side: -1 (viewer left, .L) or +1 (viewer right, .R). Returns arm root obj."""
    sfx = "R" if side > 0 else "L"
    # Organic arm arching gently out & slightly forward from pear torso shoulder
    pts = [
        (Vector((side * 0.25, -0.02, 1.15)), 0.115, 0.115),
        (Vector((side * 0.36, -0.03, 1.11)), 0.105, 0.100),
        (Vector((side * 0.49, -0.05, 1.04)), 0.088, 0.085),
        (Vector((side * 0.60, -0.06, 0.99)), 0.072, 0.070),
        (Vector((side * 0.66, -0.06, 0.97)), 0.066, 0.062),
    ]
    mesh = make_tube_mesh(f"Naiwa_Arm_{sfx}", pts, segs=18)
    arm_obj = bpy.data.objects.new(f"Naiwa_Arm_{sfx}", mesh)
    link_to_col(arm_obj, col)
    arm_obj.data.materials.append(mat_arm)
    set_smooth(arm_obj)
    add_subsurf(arm_obj, 1, 2)

    # Olive webbed palm + 4 cute plump fingers
    palm_loc = Vector((side * 0.70, -0.06, 0.955))
    palm = add_uv_sphere(f"Naiwa_Palm_{sfx}", col, mat_olive, palm_loc,
                         scale=(0.068, 0.056, 0.044), rot=(0.0, side * 0.38, 0.0), segs=18, rings=12)

    finger_specs = [
        (0.55, 0.06, 0.072, 0.022),   # thumb
        (0.18, -0.01, 0.086, 0.023),  # index
        (-0.22, -0.03, 0.088, 0.023), # middle
        (-0.62, -0.02, 0.074, 0.021), # pinky
    ]
    fingers = [palm]
    for fi, (ang_z, ang_y, flen, frad) in enumerate(finger_specs):
        p0 = palm_loc + Vector((side * 0.035, -0.01 * fi * 0.3, -0.005))
        dir_v = Vector((side * math.cos(ang_z), -math.sin(ang_z) * 0.45 + ang_y, -0.35 + ang_z * 0.52)).normalized()
        p1 = p0 + dir_v * flen
        fmesh = make_tube_mesh(f"Naiwa_Finger_{sfx}_{fi}", [(p0, frad, frad * 0.92), (p1, frad * 0.72, frad * 0.72)], segs=12)
        fobj = bpy.data.objects.new(f"Naiwa_Finger_{sfx}_{fi}", fmesh)
        link_to_col(fobj, col)
        fobj.data.materials.append(mat_olive)
        set_smooth(fobj)
        fingers.append(fobj)

    # Join arm + palm + fingers into a single clean rigged mesh
    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    for f in fingers:
        f.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    # Preserve olive material slot on palm/fingers
    bpy.ops.object.join()
    arm_obj.name = f"Naiwa_Arm_{sfx}"
    return arm_obj


def build_leg_and_foot(side, col, mat_leg, mat_olive):
    """side: -1 (viewer left, .L) or +1 (viewer right, .R). Grounded firmly at z=0."""
    sfx = "R" if side > 0 else "L"
    pts = [
        (Vector((side * 0.21, -0.01, 0.44)), 0.145, 0.145),
        (Vector((side * 0.215, -0.01, 0.31)), 0.125, 0.125),
        (Vector((side * 0.22, -0.015, 0.19)), 0.095, 0.095),
        (Vector((side * 0.22, -0.025, 0.095)), 0.072, 0.072),
        (Vector((side * 0.22, -0.045, 0.048)), 0.068, 0.062),
    ]
    mesh = make_tube_mesh(f"Naiwa_Leg_{sfx}", pts, segs=18)
    leg_obj = bpy.data.objects.new(f"Naiwa_Leg_{sfx}", mesh)
    link_to_col(leg_obj, col)
    leg_obj.data.materials.append(mat_leg)
    set_smooth(leg_obj)
    add_subsurf(leg_obj, 1, 2)

    # Flat cute 3-toe webbed frog foot grounded at z=0
    foot_center = Vector((side * 0.225, -0.085, 0.042))
    sole = add_uv_sphere(f"Naiwa_Foot_{sfx}", col, mat_olive, foot_center,
                         scale=(0.115, 0.135, 0.045), segs=20, rings=12)
    toes = [sole]
    for ti, tx in enumerate((-0.072, 0.0, 0.072)):
        dir_x = side * (0.04 + tx * 0.9)
        p0 = foot_center + Vector((tx * 0.65, -0.03, -0.004))
        p1 = foot_center + Vector((tx * 1.18 + dir_x * 0.25, -0.145 if ti == 1 else -0.13, -0.008))
        tmesh = make_tube_mesh(f"Naiwa_Toe_{sfx}_{ti}", [(p0, 0.040, 0.032), (p1, 0.034, 0.028)], segs=12)
        tobj = bpy.data.objects.new(f"Naiwa_Toe_{sfx}_{ti}", tmesh)
        link_to_col(tobj, col)
        tobj.data.materials.append(mat_olive)
        set_smooth(tobj)
        toes.append(tobj)

    bpy.ops.object.select_all(action="DESELECT")
    leg_obj.select_set(True)
    for t in toes:
        t.select_set(True)
    bpy.context.view_layer.objects.active = leg_obj
    bpy.ops.object.join()
    leg_obj.name = f"Naiwa_Leg_{sfx}"
    return leg_obj


def build_eye(side, col, mats):
    """Expressive mint-green round eye tucked smoothly into the rounded head."""
    sfx = "R" if side > 0 else "L"
    z_eye = 1.43
    theta = side * math.radians(25)
    surf = body_surface_point(z_eye, theta, offset=-0.026)
    normal = Vector((math.sin(theta) * 0.72, -math.cos(theta), 0.10)).normalized()

    iris = add_uv_sphere(f"Naiwa_Eye_{sfx}", col, mats["iris"], surf,
                         scale=(0.082, 0.056, 0.084), segs=24, rings=16)
    iris.rotation_euler = normal.to_track_quat("-Y", "Z").to_euler()

    pupil_loc = surf + normal * 0.036 + Vector((-side * 0.006, 0.0, -0.003))
    pupil = add_uv_sphere(f"Naiwa_Pupil_{sfx}", col, mats["pupil"], pupil_loc,
                          scale=(0.044, 0.028, 0.046), segs=20, rings=14)
    pupil.rotation_euler = iris.rotation_euler

    cl1_loc = pupil_loc + normal * 0.021 + Vector((-0.015, 0.0, 0.017))
    cl1 = add_uv_sphere(f"Naiwa_Catch1_{sfx}", col, mats["catchlight"], cl1_loc,
                        scale=(0.014, 0.009, 0.015), segs=12, rings=8)
    cl2_loc = pupil_loc + normal * 0.020 + Vector((0.014, 0.0, -0.013))
    cl2 = add_uv_sphere(f"Naiwa_Catch2_{sfx}", col, mats["catchlight"], cl2_loc,
                        scale=(0.007, 0.005, 0.007), segs=10, rings=6)

    bpy.ops.object.select_all(action="DESELECT")
    iris.select_set(True)
    pupil.select_set(True)
    cl1.select_set(True)
    cl2.select_set(True)
    bpy.context.view_layer.objects.active = iris
    bpy.ops.object.join()
    iris.name = f"Naiwa_Eye_{sfx}"
    return iris


def build_mouth(col, mats):
    """Cute open smiling D-mouth with subtle upper teeth edge & coral tongue."""
    z_m = 1.305
    bm = bmesh.new()
    segs = 20
    top_vs = []
    bot_vs = []
    for i in range(segs + 1):
        u = -1.0 + 2.0 * (i / segs)
        th = u * math.radians(24)
        # Smile curve
        z_t = z_m + 0.022 * (u * u) + 0.006
        z_b = z_m - 0.072 * (1.0 - u * u * 0.92) + 0.018 * (u * u)
        top_vs.append(bm.verts.new(body_surface_point(z_t, th, offset=0.010)))
        bot_vs.append(bm.verts.new(body_surface_point(z_b, th, offset=0.009)))
    for i in range(segs):
        bm.faces.new((top_vs[i], bot_vs[i], bot_vs[i + 1], top_vs[i + 1]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("Naiwa_Mouth")
    bm.to_mesh(mesh)
    bm.free()
    mouth = bpy.data.objects.new("Naiwa_Mouth", mesh)
    link_to_col(mouth, col)
    mouth.data.materials.append(mats["mouth_in"])
    set_smooth(mouth)
    add_solidify(mouth, thickness=0.008, offset=-1.0)

    # Small cute rounded tongue inside lower mouth
    t_loc = body_surface_point(z_m - 0.044, 0.0, offset=0.012)
    tongue = add_uv_sphere("Naiwa_Tongue", col, mats["tongue"], t_loc,
                           scale=(0.056, 0.020, 0.028), segs=16, rings=10)
    # Thin upper tooth strip
    tooth_loc = body_surface_point(z_m + 0.001, 0.0, offset=0.013)
    tooth = add_uv_sphere("Naiwa_Tooth", col, mats["tooth"], tooth_loc,
                          scale=(0.068, 0.010, 0.012), segs=14, rings=8)

    bpy.ops.object.select_all(action="DESELECT")
    mouth.select_set(True)
    tongue.select_set(True)
    tooth.select_set(True)
    bpy.context.view_layer.objects.active = mouth
    bpy.ops.object.join()
    mouth.name = "Naiwa_Mouth"
    return mouth


# ---------------------------------------------------------------------------
# Armature Rigging (Root/Pelvis/Belly/Spine/Head/Shoulder/Arm/Hand/Leg/Foot)
# ---------------------------------------------------------------------------
def build_rig(col, base_objs):
    arm_data = bpy.data.armatures.new("Naiwa_Rig")
    rig = bpy.data.objects.new("Naiwa_Rig", arm_data)
    link_to_col(rig, col)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm_data.edit_bones

    def add_bone(name, head, tail, parent=None, connect=False):
        b = eb.new(name)
        b.head = Vector(head)
        b.tail = Vector(tail)
        if parent:
            b.parent = eb[parent]
            b.use_connect = connect
        return b

    add_bone("Root", (0, 0, 0.0), (0, 0, 0.18))
    add_bone("Pelvis", (0, 0, 0.30), (0, 0, 0.62), "Root")
    add_bone("Belly", (0, -0.22, 0.76), (0, -0.44, 0.76), "Pelvis")
    add_bone("Spine", (0, 0, 0.62), (0, 0, 1.18), "Pelvis", connect=True)
    add_bone("Head", (0, 0, 1.18), (0, 0, 1.66), "Spine", connect=True)

    for side, sfx in ((-1, "L"), (1, "R")):
        add_bone(f"Shoulder.{sfx}", (side * 0.12, 0, 1.14), (side * 0.30, -0.02, 1.14), "Spine")
        add_bone(f"Arm.{sfx}", (side * 0.30, -0.02, 1.14), (side * 0.62, -0.06, 0.99), f"Shoulder.{sfx}", connect=True)
        add_bone(f"Hand.{sfx}", (side * 0.62, -0.06, 0.99), (side * 0.78, -0.07, 0.94), f"Arm.{sfx}", connect=True)
        add_bone(f"Leg.{sfx}", (side * 0.21, -0.01, 0.44), (side * 0.22, -0.02, 0.09), "Pelvis")
        add_bone(f"Foot.{sfx}", (side * 0.22, -0.02, 0.09), (side * 0.225, -0.18, 0.04), f"Leg.{sfx}", connect=True)

    bpy.ops.object.mode_set(mode="OBJECT")

    # Bind body smoothly to Pelvis / Spine / Head / Belly
    body = base_objs["body"]
    body.parent = rig
    mod = body.modifiers.new("Armature", "ARMATURE")
    mod.object = rig
    for bname in ("Pelvis", "Spine", "Head", "Belly"):
        body.vertex_groups.new(name=bname)
    for v in body.data.vertices:
        z, y = v.co.z, v.co.y
        if z < 0.68:
            w_p = 1.0 - max(0.0, (z - 0.50) / 0.18)
            w_s = 1.0 - w_p
            w_h = 0.0
        elif z < 1.15:
            w_p = 0.0
            w_h = 0.0
            w_s = 1.0
        else:
            u = min(1.0, (z - 1.15) / 0.24)
            w_p = 0.0
            w_s = 1.0 - u
            w_h = u
        # Subtle belly control influence on front belly bulge
        w_b = 0.0
        if 0.46 < z < 1.06 and y < -0.18:
            bz = 1.0 - abs(z - 0.76) / 0.30
            w_b = max(0.0, bz * 0.65)
            w_s *= (1.0 - w_b * 0.6)
            w_p *= (1.0 - w_b * 0.6)
        tot = w_p + w_s + w_h + w_b + 1e-6
        if w_p > 0: body.vertex_groups["Pelvis"].add([v.index], w_p / tot, "REPLACE")
        if w_s > 0: body.vertex_groups["Spine"].add([v.index], w_s / tot, "REPLACE")
        if w_h > 0: body.vertex_groups["Head"].add([v.index], w_h / tot, "REPLACE")
        if w_b > 0: body.vertex_groups["Belly"].add([v.index], w_b / tot, "REPLACE")

    # Bind Belly patch strictly to Belly bone
    belly = base_objs["belly"]
    belly.parent = rig
    bmod = belly.modifiers.new("Armature", "ARMATURE")
    bmod.object = rig
    vg = belly.vertex_groups.new(name="Belly")
    vg.add([v.index for v in belly.data.vertices], 1.0, "REPLACE")

    # Bind Eyes & Mouth rigidly to Head bone
    for key in ("eye_l", "eye_r", "mouth"):
        parent_to_bone(base_objs[key], rig, "Head")

    # Bind Arms cleanly to Shoulder / Arm / Hand bones
    for side, sfx in ((-1, "L"), (1, "R")):
        arm = base_objs[f"arm_{sfx.lower()}"]
        arm.parent = rig
        amod = arm.modifiers.new("Armature", "ARMATURE")
        amod.object = rig
        for bn in (f"Arm.{sfx}", f"Hand.{sfx}"):
            arm.vertex_groups.new(name=bn)
        for v in arm.data.vertices:
            ax = abs(v.co.x)
            if ax > 0.63:
                arm.vertex_groups[f"Hand.{sfx}"].add([v.index], 1.0, "REPLACE")
            elif ax > 0.56:
                u = (ax - 0.56) / 0.07
                arm.vertex_groups[f"Arm.{sfx}"].add([v.index], 1.0 - u, "REPLACE")
                arm.vertex_groups[f"Hand.{sfx}"].add([v.index], u, "REPLACE")
            else:
                arm.vertex_groups[f"Arm.{sfx}"].add([v.index], 1.0, "REPLACE")

        leg = base_objs[f"leg_{sfx.lower()}"]
        leg.parent = rig
        lmod = leg.modifiers.new("Armature", "ARMATURE")
        lmod.object = rig
        for bn in (f"Leg.{sfx}", f"Foot.{sfx}"):
            leg.vertex_groups.new(name=bn)
        for v in leg.data.vertices:
            if v.co.z < 0.08:
                leg.vertex_groups[f"Foot.{sfx}"].add([v.index], 1.0, "REPLACE")
            elif v.co.z < 0.14:
                u = (0.14 - v.co.z) / 0.06
                leg.vertex_groups[f"Leg.{sfx}"].add([v.index], 1.0 - u, "REPLACE")
                leg.vertex_groups[f"Foot.{sfx}"].add([v.index], u, "REPLACE")
            else:
                leg.vertex_groups[f"Leg.{sfx}"].add([v.index], 1.0, "REPLACE")

    return rig


def parent_to_bone(obj, rig, bone_name):
    """Parents an object in world-space cleanly to a rig pose bone."""
    bpy.context.view_layer.update()
    mw = obj.matrix_world.copy()
    obj.parent = rig
    obj.parent_type = "BONE"
    obj.parent_bone = bone_name
    bone = rig.pose.bones[bone_name]
    obj.matrix_parent_inverse = (rig.matrix_world @ bone.matrix @ Matrix.Translation((0, bone.length, 0))).inverted()
    obj.matrix_world = mw


def bind_garment_to_rig(obj, rig, bones_map):
    """Weights garment vertices smoothly to Spine/Pelvis/Head/Belly etc."""
    obj.parent = rig
    mod = obj.modifiers.new("Armature", "ARMATURE")
    mod.object = rig
    if isinstance(bones_map, str):
        vg = obj.vertex_groups.new(name=bones_map)
        vg.add([v.index for v in obj.data.vertices], 1.0, "REPLACE")
    else:
        for bn in bones_map:
            obj.vertex_groups.new(name=bn)
        for v in obj.data.vertices:
            z = v.co.z
            if z < 0.65:
                obj.vertex_groups["Pelvis"].add([v.index], 1.0, "REPLACE")
            elif z < 1.15:
                obj.vertex_groups["Spine"].add([v.index], 1.0, "REPLACE")
            else:
                obj.vertex_groups["Head"].add([v.index], 1.0, "REPLACE")


# ---------------------------------------------------------------------------
# Named Rig Pose Presets (verifies bone deformation!)
# ---------------------------------------------------------------------------
def reset_pose(rig):
    bpy.context.view_layer.update()
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0.0, 0.0, 0.0)
        pb.location = (0.0, 0.0, 0.0)
        pb.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()


def set_bone_rot(rig, bone_name, rx=0, ry=0, rz=0):
    pb = rig.pose.bones[bone_name]
    pb.rotation_mode = "XYZ"
    pb.rotation_euler = (math.radians(rx), math.radians(ry), math.radians(rz))


def rotate_bone_world(rig, bone_name, axis_vec, deg):
    """Applies a clean rotation around a world-space axis to a pose bone."""
    pb = rig.pose.bones[bone_name]
    pb.rotation_mode = "QUATERNION"
    q_world = Matrix.Rotation(math.radians(deg), 4, Vector(axis_vec).normalized()).to_quaternion()
    # Convert world delta into bone-local space via bone rest orientation
    b_rot = (rig.matrix_world.to_3x3() @ pb.bone.matrix_local.to_3x3()).to_quaternion()
    pb.rotation_quaternion = b_rot.inverted() @ q_world @ b_rot @ pb.rotation_quaternion


def apply_pose(rig, preset):
    """Poses driven cleanly in world-space axes (Y=raise/lower arms, X=pitch legs/head, Z=yaw head)."""
    reset_pose(rig)
    if preset == "wave":
        # Cheerful double-arm raise like hero.png!
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), 48)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), -48)
        rotate_bone_world(rig, "Head", (1, 0, 0), -4)
    elif preset == "home":
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), -20)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), -30)
        rotate_bone_world(rig, "Head", (0, 0, 1), -3)
    elif preset == "cloud":
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), 42)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), 18)
    elif preset == "screen":
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), 22)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), -18)
        rotate_bone_world(rig, "Head", (0, 0, 1), 4)
    elif preset == "alerts":
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), 46)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), -34)
        rotate_bone_world(rig, "Head", (1, 0, 0), -3)
    elif preset == "settings":
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), -24)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), 22)
        rotate_bone_world(rig, "Head", (0, 0, 1), 4)
    elif preset == "celebrate":
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), 50)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), 22)
        rotate_bone_world(rig, "Head", (1, 0, 0), -4)
    elif preset == "night":
        rig.pose.bones["Pelvis"].location = (0.0, 0.0, 0.07)
        rotate_bone_world(rig, "Leg.L", (1, 0, 0), 68)
        rotate_bone_world(rig, "Leg.R", (1, 0, 0), 68)
        rotate_bone_world(rig, "Foot.L", (1, 0, 0), -25)
        rotate_bone_world(rig, "Foot.R", (1, 0, 0), -25)
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), -26)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), 26)
        rotate_bone_world(rig, "Head", (1, 0, 0), 6)
    elif preset == "rig_demo":
        rotate_bone_world(rig, "Head", (0, 0, 1), 18)
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), 55)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), -25)
        rotate_bone_world(rig, "Leg.L", (1, 0, 0), 28)
        rig.pose.bones["Belly"].scale = (1.16, 1.16, 1.10)
    bpy.context.view_layer.update()


# ---------------------------------------------------------------------------
# Parametric Open-Front Garment Generator (NEVER covers the round cream belly!)
# ---------------------------------------------------------------------------
def build_open_shell_garment(name, col, mat, z_bot, z_top, open_deg=54,
                             offset=0.024, flare=0.0, thickness=0.026, collar_z=None):
    """Builds a smooth open-front jacket/coat/robe strictly around the rear & sides."""
    bm = bmesh.new()
    z_steps = 16
    th_steps = 30
    th_start = math.radians(open_deg)
    th_end = 2.0 * math.pi - math.radians(open_deg)

    grid = []
    for zi in range(z_steps + 1):
        v = zi / z_steps
        z = z_bot + (z_top - z_bot) * v
        # Gentle outward flare toward bottom hem
        extra = flare * (1.0 - v) ** 1.4
        row = []
        for ti in range(th_steps + 1):
            u = ti / th_steps
            th = th_start + (th_end - th_start) * u
            # Normalize to [-pi, pi]
            if th > math.pi:
                th -= 2.0 * math.pi
            row.append(bm.verts.new(body_surface_point(z, th, offset=offset + extra)))
        grid.append(row)

    for zi in range(z_steps):
        for ti in range(th_steps):
            bm.faces.new((grid[zi][ti], grid[zi][ti + 1], grid[zi + 1][ti + 1], grid[zi + 1][ti]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    add_solidify(obj, thickness=thickness, offset=1.0)
    add_subsurf(obj, 1, 2)
    return obj


def build_strap(name, col, mat, side, z_bot, z_top, theta_deg=44, width_deg=11, offset=0.024, thickness=0.018):
    bm = bmesh.new()
    z_steps = 12
    row_a, row_b = [], []
    for zi in range(z_steps + 1):
        z = z_bot + (z_top - z_bot) * (zi / z_steps)
        t1 = side * math.radians(theta_deg - width_deg * 0.5)
        t2 = side * math.radians(theta_deg + width_deg * 0.5)
        row_a.append(bm.verts.new(body_surface_point(z, t1, offset=offset)))
        row_b.append(bm.verts.new(body_surface_point(z, t2, offset=offset)))
    for zi in range(z_steps):
        bm.faces.new((row_a[zi], row_b[zi], row_b[zi + 1], row_a[zi + 1]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    add_solidify(obj, thickness=thickness, offset=1.0)
    return obj


def build_sleeve_cuff(name, col, mat, side, t0=0.22, t1=0.72, radius_add=0.032, thickness=0.022):
    pts = []
    for i in range(6):
        u = t0 + (t1 - t0) * (i / 5)
        x = side * (0.28 + 0.34 * u)
        y = -0.02 - 0.04 * u
        z = 1.14 - 0.15 * u
        r = 0.105 * (1.0 - 0.32 * u) + radius_add
        pts.append((Vector((x, y, z)), r, r * 0.96))
    mesh = make_tube_mesh(name, pts, segs=18, cap_ends=False)
    obj = bpy.data.objects.new(name, mesh)
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    add_solidify(obj, thickness=thickness, offset=1.0)
    return obj


def add_cylinder(name, col, mat, loc, radius=0.1, depth=0.2, rot=(0, 0, 0), verts=24):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    return obj


def add_cube(name, col, mat, loc, scale=(0.1, 0.1, 0.1), rot=(0, 0, 0), bevel=0.01):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    if bevel > 0:
        add_bevel(obj, bevel, 2)
    set_smooth(obj)
    return obj


def add_torus(name, col, mat, loc, major_r=0.25, minor_r=0.03, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_torus_add(major_segments=32, minor_segments=14,
                                     major_radius=major_r, minor_radius=minor_r,
                                     location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    return obj


def add_star(name, col, mat, loc, outer_r=0.032, inner_r=0.014, depth=0.008, rot=(0, 0, 0)):
    bm = bmesh.new()
    verts = []
    for k in range(10):
        a = k * math.pi / 5.0
        r = outer_r if k % 2 == 0 else inner_r
        verts.append(bm.verts.new((math.cos(a) * r, 0.0, math.sin(a) * r)))
    face = bm.faces.new(verts)
    bmesh.ops.recalc_face_normals(bm, faces=[face])
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    obj.rotation_euler = rot
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    add_solidify(obj, thickness=depth, offset=0.0)
    return obj


def build_hat_dome(name, col, mat, z_rim=1.54, rx=0.295, ry=0.285, height=0.21, brim=False, brim_w=0.07):
    bm = bmesh.new()
    segs = 32
    rings = 12
    rv = []
    for ri in range(rings):
        u = ri / (rings - 1)
        phi = u * math.pi * 0.5
        c, s = math.cos(phi), math.sin(phi)
        if ri == rings - 1:
            rv.append([bm.verts.new((0, 0, z_rim + height))])
        else:
            row = []
            for si in range(segs):
                th = (si / segs) * 2.0 * math.pi
                row.append(bm.verts.new((math.sin(th) * rx * c, -math.cos(th) * ry * c, z_rim + height * s)))
            rv.append(row)
    for ri in range(len(rv) - 2):
        for si in range(segs):
            sn = (si + 1) % segs
            bm.faces.new((rv[ri][si], rv[ri][sn], rv[ri + 1][sn], rv[ri + 1][si]))
    top = rv[-1][0]
    last = rv[-2]
    for si in range(segs):
        bm.faces.new((last[si], last[(si + 1) % segs], top))
    if brim:
        b_row = []
        for si in range(segs):
            th = (si / segs) * 2.0 * math.pi
            front_boost = brim_w * (1.28 if math.cos(th) > 0.2 else 0.72)
            b_row.append(bm.verts.new((math.sin(th) * (rx + front_boost * 0.72), -math.cos(th) * (ry + front_boost), z_rim - 0.008)))
        for si in range(segs):
            sn = (si + 1) % segs
            bm.faces.new((b_row[si], b_row[sn], rv[0][sn], rv[0][si]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    link_to_col(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    add_solidify(obj, thickness=0.018, offset=1.0)
    add_subsurf(obj, 1, 2)
    return obj


# ---------------------------------------------------------------------------
# 7 Complete Open-Front 3D Outfits (ALL keep Naiwa_Belly 100% uncovered!)
# ---------------------------------------------------------------------------
def build_outfit_home(col, rig, mats):
    """工装：安全帽 + 敞开牛仔背带裤（只盖腰下两侧与肩带）+ 木质清单板"""
    hat = build_hat_dome("Home_Hardhat", col, mats["hardhat"], z_rim=1.55, rx=0.295, ry=0.29, height=0.21, brim=True, brim_w=0.075)
    ridge = add_cube("Home_Hardhat_Ridge", col, mats["hardhat"], (0, 0, 1.74), scale=(0.065, 0.34, 0.075), bevel=0.025)
    parent_to_bone(hat, rig, "Head")
    parent_to_bone(ridge, rig, "Head")

    # Denim shorts/overalls strictly below/around the belly + side shoulder straps
    shorts = build_open_shell_garment("Home_Denim_Lower", col, mats["denim"], z_bot=0.31, z_top=0.63, open_deg=42, offset=0.026, thickness=0.028)
    bind_garment_to_rig(shorts, rig, "Pelvis")
    for side, sfx in ((-1, "L"), (1, "R")):
        strap = build_strap(f"Home_Strap_{sfx}", col, mats["denim"], side, 0.56, 1.18, theta_deg=53, width_deg=11, offset=0.028)
        bind_garment_to_rig(strap, rig, ["Pelvis", "Spine", "Head"])
        btn = add_uv_sphere(f"Home_Btn_{sfx}", col, mats["brass"],
                            body_surface_point(0.62, side * math.radians(52), offset=0.048),
                            scale=(0.028, 0.020, 0.028), segs=14, rings=10)
        parent_to_bone(btn, rig, "Pelvis")

    # Clipboard checklist prop in right hand (viewer +X)
    board = add_cube("Home_Clipboard", col, mats["wood"], (0.79, -0.16, 1.07), scale=(0.24, 0.022, 0.31), rot=(0.0, 0.14, -0.22), bevel=0.008)
    paper = add_cube("Home_Paper", col, mats["paper"], (0.79, -0.175, 1.065), scale=(0.20, 0.010, 0.25), rot=(0.0, 0.14, -0.22), bevel=0.002)
    clip = add_cube("Home_Clip", col, mats["space_silver"], (0.77, -0.185, 1.21), scale=(0.095, 0.022, 0.042), rot=(0.0, 0.14, -0.22), bevel=0.006)
    lines = []
    for li, lz in enumerate((1.14, 1.08, 1.02, 0.96)):
        ln = add_cube(f"Home_Line_{li}", col, mats["ink"], (0.80, -0.183, lz), scale=(0.13, 0.006, 0.014), rot=(0.0, 0.14, -0.22), bevel=0.001)
        lines.append(ln)
    for o in [board, paper, clip] + lines:
        parent_to_bone(o, rig, "Hand.R")


def build_outfit_cloud(col, rig, mats):
    """宇航服：开放式头盔环 + 透明面罩 + 侧肩白甲 + 踝环 + 悬浮迷你服务器"""
    collar = add_torus("Cloud_Collar", col, mats["space_silver"], (0, -0.01, 1.25), major_r=0.32, minor_r=0.036, rot=(0.06, 0, 0))
    halo = add_torus("Cloud_HelmetRim", col, mats["space_white"], (0, 0.02, 1.46), major_r=0.355, minor_r=0.032, rot=(math.radians(82), 0, 0))
    visor = add_uv_sphere("Cloud_Visor", col, mats["visor"], (0, -0.02, 1.45), scale=(0.335, 0.31, 0.285), segs=28, rings=18)
    parent_to_bone(collar, rig, "Spine")
    parent_to_bone(halo, rig, "Head")
    parent_to_bone(visor, rig, "Head")

    # Side-cut white astronaut suit leaving big cream belly 100% open
    vest = build_open_shell_garment("Cloud_Vest", col, mats["space_white"], z_bot=0.44, z_top=1.22, open_deg=54, offset=0.032, thickness=0.030)
    bind_garment_to_rig(vest, rig, ["Pelvis", "Spine", "Head"])
    for side, sfx in ((-1, "L"), (1, "R")):
        pad = add_uv_sphere(f"Cloud_ShoulderPad_{sfx}", col, mats["space_white"], (side * 0.34, -0.01, 1.15), scale=(0.13, 0.14, 0.12), segs=18, rings=12)
        badge = add_cube(f"Cloud_Badge_{sfx}", col, mats["led_blue" if side < 0 else "led_green"],
                         body_surface_point(0.95, side * math.radians(66), offset=0.062),
                         scale=(0.045, 0.020, 0.030), rot=(0, 0, side * 0.7), bevel=0.005)
        cuff = add_torus(f"Cloud_AnkleCuff_{sfx}", col, mats["space_white"], (side * 0.22, -0.02, 0.125), major_r=0.095, minor_r=0.026)
        parent_to_bone(pad, rig, "Spine")
        parent_to_bone(badge, rig, "Spine")
        parent_to_bone(cuff, rig, f"Leg.{sfx}")

    # Floating cute mini server rack on viewer's right (+X)
    rack = add_cube("Cloud_MiniServer", col, mats["server_dark"], (0.76, 0.04, 0.72), scale=(0.28, 0.24, 0.44), rot=(0.0, -0.06, -0.25), bevel=0.022)
    leds = []
    for li, (lz, lmat) in enumerate(((0.84, "led_green"), (0.75, "led_blue"), (0.66, "led_amber"), (0.57, "led_green"))):
        strip = add_cube(f"Cloud_SrvLED_{li}", col, mats[lmat], (0.73, -0.085, lz), scale=(0.18, 0.020, 0.028), rot=(0.0, -0.06, -0.25), bevel=0.004)
        leds.append(strip)
    # Not parented to arm so server floats calmly beside the astronaut!


def build_outfit_screen(col, rig, mats):
    """侦探：猎鹿帽 + 敞开卡其风衣 + 放大镜 + 蓝色平板屏幕"""
    hat = build_hat_dome("Screen_Deerstalker", col, mats["tweed"], z_rim=1.55, rx=0.295, ry=0.295, height=0.20, brim=True, brim_w=0.085)
    knot = add_uv_sphere("Screen_HatTie", col, mats["tweed"], (0, 0.0, 1.76), scale=(0.048, 0.048, 0.042), segs=12, rings=8)
    parent_to_bone(hat, rig, "Head")
    parent_to_bone(knot, rig, "Head")

    coat = build_open_shell_garment("Screen_TrenchCoat", col, mats["khaki"], z_bot=0.33, z_top=1.22, open_deg=54, offset=0.032, flare=0.09, thickness=0.026)
    bind_garment_to_rig(coat, rig, ["Pelvis", "Spine", "Head"])
    for side, sfx in ((-1, "L"), (1, "R")):
        slv = build_sleeve_cuff(f"Screen_Sleeve_{sfx}", col, mats["khaki"], side, 0.16, 0.66, radius_add=0.036, thickness=0.022)
        bind_garment_to_rig(slv, rig, f"Arm.{sfx}")

    # Magnifying glass in viewer left hand (-X)
    ring = add_torus("Screen_MagRing", col, mats["brass"], (-0.75, -0.18, 1.15), major_r=0.105, minor_r=0.017, rot=(math.radians(82), 0, -0.20))
    lens = add_cylinder("Screen_MagLens", col, mats["visor"], (-0.75, -0.18, 1.15), radius=0.095, depth=0.012, rot=(math.radians(82), 0, -0.20))
    handle = add_cylinder("Screen_MagHandle", col, mats["wood"], (-0.71, -0.16, 0.99), radius=0.020, depth=0.18, rot=(0.15, -0.22, 0))
    for o in (ring, lens, handle):
        parent_to_bone(o, rig, "Hand.L")

    # Dark tablet with glowing screen in viewer right hand (+X)
    tab = add_cube("Screen_Tablet", col, mats["tablet_body"], (0.79, -0.16, 1.07), scale=(0.24, 0.026, 0.18), rot=(-0.10, -0.18, -0.35), bevel=0.012)
    scr = add_cube("Screen_TabFace", col, mats["tablet_screen"], (0.78, -0.176, 1.07), scale=(0.20, 0.008, 0.14), rot=(-0.10, -0.18, -0.35), bevel=0.004)
    parent_to_bone(tab, rig, "Hand.R")
    parent_to_bone(scr, rig, "Hand.R")


def build_outfit_alerts(col, rig, mats):
    """消防：红消防头盔 + 金盾徽 + 敞开反光消防服 + 橙白小喇叭"""
    hat = build_hat_dome("Alerts_FireHelmet", col, mats["fire_helmet"], z_rim=1.55, rx=0.305, ry=0.305, height=0.22, brim=True, brim_w=0.095)
    shield = add_cube("Alerts_Shield", col, mats["brass"], (0, -0.31, 1.66), scale=(0.12, 0.028, 0.13), rot=(-0.18, 0, 0), bevel=0.015)
    parent_to_bone(hat, rig, "Head")
    parent_to_bone(shield, rig, "Head")

    coat = build_open_shell_garment("Alerts_FireCoat", col, mats["fire_red"], z_bot=0.34, z_top=1.22, open_deg=55, offset=0.032, flare=0.07, thickness=0.028)
    band = build_open_shell_garment("Alerts_ReflectBand", col, mats["reflect_yellow"], z_bot=0.45, z_top=0.52, open_deg=55, offset=0.044, flare=0.055, thickness=0.016)
    band2 = build_open_shell_garment("Alerts_ReflectBand2", col, mats["reflect_yellow"], z_bot=0.73, z_top=0.80, open_deg=55, offset=0.038, flare=0.02, thickness=0.016)
    for g in (coat, band, band2):
        bind_garment_to_rig(g, rig, ["Pelvis", "Spine", "Head"])
    for side, sfx in ((-1, "L"), (1, "R")):
        slv = build_sleeve_cuff(f"Alerts_Sleeve_{sfx}", col, mats["fire_red"], side, 0.16, 0.66, radius_add=0.038, thickness=0.022)
        bind_garment_to_rig(slv, rig, f"Arm.{sfx}")

    # Megaphone held in viewer right hand (+X)
    cone_pts = [
        (Vector((0.70, -0.17, 1.07)), 0.038, 0.038),
        (Vector((0.92, -0.22, 1.15)), 0.135, 0.135),
    ]
    cone_mesh = make_tube_mesh("Alerts_MegaCone", cone_pts, segs=24, cap_ends=False)
    cone = bpy.data.objects.new("Alerts_MegaCone", cone_mesh)
    link_to_col(cone, col)
    cone.data.materials.append(mats["mega_orange"])
    set_smooth(cone)
    add_solidify(cone, thickness=0.016, offset=1.0)
    lip = add_torus("Alerts_MegaLip", col, mats["reflect_yellow"], (0.92, -0.22, 1.15), major_r=0.138, minor_r=0.020, rot=(0.1, 1.25, -0.25))
    grip = add_cube("Alerts_MegaGrip", col, mats["fire_red"], (0.72, -0.17, 0.99), scale=(0.045, 0.045, 0.11), rot=(0.1, -0.2, 0), bevel=0.012)
    for o in (cone, lip, grip):
        parent_to_bone(o, rig, "Hand.R")


def build_outfit_settings(col, rig, mats):
    """设置：天蓝敞开睡衣开衫 + 白色滚边 + 薰衣草抱枕 + 毛绒蓝拖鞋"""
    robe = build_open_shell_garment("Settings_Pajama", col, mats["pajama_blue"], z_bot=0.40, z_top=1.22, open_deg=53, offset=0.028, flare=0.05, thickness=0.026)
    bind_garment_to_rig(robe, rig, ["Pelvis", "Spine", "Head"])
    for side, sfx in ((-1, "L"), (1, "R")):
        pipe = build_strap(f"Settings_Pipe_{sfx}", col, mats["pajama_pipe"], side, 0.40, 1.22, theta_deg=54, width_deg=5, offset=0.040, thickness=0.018)
        bind_garment_to_rig(pipe, rig, ["Pelvis", "Spine", "Head"])
        slv = build_sleeve_cuff(f"Settings_Sleeve_{sfx}", col, mats["pajama_blue"], side, 0.16, 0.68, radius_add=0.036, thickness=0.022)
        bind_garment_to_rig(slv, rig, f"Arm.{sfx}")
        slip = add_uv_sphere(f"Settings_Slipper_{sfx}", col, mats["slipper_blue"],
                             (side * 0.225, -0.09, 0.055), scale=(0.145, 0.175, 0.068), segs=22, rings=14)
        parent_to_bone(slip, rig, f"Foot.{sfx}")

    # Soft lavender pillow tucked on viewer left (-X)
    pillow = add_cube("Settings_Pillow", col, mats["pillow_lav"], (-0.54, -0.14, 0.86),
                      scale=(0.24, 0.14, 0.34), rot=(0.12, 0.18, 0.25), bevel=0.058)
    parent_to_bone(pillow, rig, "Arm.L")


def build_outfit_celebrate(col, rig, mats):
    """庆功：敞开炭黑西装 + 酷黑墨镜 + 粗金链子（胸口上方绝不遮肚子）"""
    suit = build_open_shell_garment("Celebrate_Suit", col, mats["suit_black"], z_bot=0.40, z_top=1.22, open_deg=54, offset=0.030, flare=0.035, thickness=0.026)
    bind_garment_to_rig(suit, rig, ["Pelvis", "Spine", "Head"])
    for side, sfx in ((-1, "L"), (1, "R")):
        slv = build_sleeve_cuff(f"Celebrate_Sleeve_{sfx}", col, mats["suit_black"], side, 0.15, 0.68, radius_add=0.036, thickness=0.022)
        bind_garment_to_rig(slv, rig, f"Arm.{sfx}")

    # Glossy sunglasses tucked snugly across eyes
    l_lens = add_cube("Celebrate_Shade_L", col, mats["shades_dark"], (-0.118, -0.258, 1.430), scale=(0.162, 0.028, 0.105), rot=(0.06, 0, -0.18), bevel=0.026)
    r_lens = add_cube("Celebrate_Shade_R", col, mats["shades_dark"], (0.118, -0.258, 1.430), scale=(0.162, 0.028, 0.105), rot=(0.06, 0, 0.18), bevel=0.026)
    bridge = add_cube("Celebrate_Shade_Br", col, mats["shades_dark"], (0.0, -0.278, 1.448), scale=(0.10, 0.022, 0.022), bevel=0.008)
    for o in (l_lens, r_lens, bridge):
        parent_to_bone(o, rig, "Head")

    # Chunky gold chain links draped across upper chest (above belly!)
    chain_objs = []
    for k in range(11):
        u = -1.0 + 2.0 * (k / 10.0)
        th = u * math.radians(50)
        z = 1.24 - 0.11 * (1.0 - u * u)
        pt = body_surface_point(z, th, offset=0.036)
        link = add_torus(f"Celebrate_Chain_{k}", col, mats["gold_chain"], pt,
                         major_r=0.030, minor_r=0.011,
                         rot=(math.radians(82), math.radians(15 * (1 if k % 2 == 0 else -1)), th))
        chain_objs.append(link)
    for o in chain_objs:
        parent_to_bone(o, rig, "Spine")


def build_outfit_night(col, rig, mats):
    """夜间：深蓝星星尖睡帽 + 金毛球 + 敞开星星睡袍 + 软萌云朵座椅（坐姿垂腿）"""
    # Drooping pointed nightcap
    cap_pts = [
        (Vector((0.0, 0.0, 1.56)), 0.28, 0.27),
        (Vector((0.02, 0.03, 1.72)), 0.23, 0.22),
        (Vector((0.09, 0.08, 1.85)), 0.14, 0.14),
        (Vector((0.20, 0.14, 1.88)), 0.065, 0.065),
        (Vector((0.28, 0.18, 1.81)), 0.030, 0.030),
    ]
    cap_mesh = make_tube_mesh("Night_Cap", cap_pts, segs=24, cap_ends=True)
    cap = bpy.data.objects.new("Night_Cap", cap_mesh)
    link_to_col(cap, col)
    cap.data.materials.append(mats["navy_robe"])
    set_smooth(cap)
    add_subsurf(cap, 1, 2)
    pom = add_uv_sphere("Night_Pom", col, mats["star_gold"], (0.30, 0.19, 1.78), scale=(0.062, 0.062, 0.062), segs=16, rings=10)
    cap_star = add_star("Night_CapStar", col, mats["star_gold"], (-0.02, -0.22, 1.66), outer_r=0.042, inner_r=0.019, rot=(0.15, 0, 0))
    for o in (cap, pom, cap_star):
        parent_to_bone(o, rig, "Head")

    # Open navy starry robe
    robe = build_open_shell_garment("Night_Robe", col, mats["navy_robe"], z_bot=0.35, z_top=1.22, open_deg=54, offset=0.032, flare=0.09, thickness=0.028)
    bind_garment_to_rig(robe, rig, ["Pelvis", "Spine", "Head"])
    for side, sfx in ((-1, "L"), (1, "R")):
        slv = build_sleeve_cuff(f"Night_Sleeve_{sfx}", col, mats["navy_robe"], side, 0.15, 0.68, radius_add=0.038, thickness=0.022)
        bind_garment_to_rig(slv, rig, f"Arm.{sfx}")

    # Gold 3D stars scattered on the robe shoulders/sides (never on belly!)
    star_coords = [
        (0.95, 68), (0.72, 76), (0.52, 65),
        (0.96, -68), (0.70, -78), (0.50, -64),
        (0.84, 118), (0.62, -118), (0.98, 155),
    ]
    for si, (sz, sth_deg) in enumerate(star_coords):
        th = math.radians(sth_deg)
        pt = body_surface_point(sz, th, offset=0.068)
        st = add_star(f"Night_Star_{si}", col, mats["star_gold"], pt, outer_r=0.036, inner_r=0.016, depth=0.010, rot=(0, 0, -th))
        bind_garment_to_rig(st, rig, ["Pelvis", "Spine", "Head"])

    # Fluffy sculpted 3D cloud seat underneath the sitting mascot
    puffs = [
        ((0.0, 0.04, 0.17), (0.56, 0.38, 0.23)),
        ((-0.46, 0.06, 0.18), (0.34, 0.30, 0.24)),
        ((0.46, 0.06, 0.18), (0.34, 0.30, 0.24)),
        ((-0.24, -0.10, 0.21), (0.30, 0.26, 0.22)),
        ((0.24, -0.10, 0.21), (0.30, 0.26, 0.22)),
        ((-0.58, -0.02, 0.14), (0.24, 0.22, 0.18)),
        ((0.58, -0.02, 0.14), (0.24, 0.22, 0.18)),
    ]
    for pi, (loc, sc) in enumerate(puffs):
        add_uv_sphere(f"Night_Cloud_{pi}", col, mats["cloud_white"], loc, scale=sc, segs=24, rings=16)


# ---------------------------------------------------------------------------
# Dedicated 3D Icon Props (history / mcp / library)
# ---------------------------------------------------------------------------
def build_icon_props(col, mats):
    # History clock prop (warm wood rim + cream dial + olive hands)
    clock_rim = add_torus("Icon_Clock_Rim", col, mats["clock_rim"], (0, 0, 0.90), major_r=0.42, minor_r=0.055, rot=(math.radians(90), 0, 0))
    clock_face = add_cylinder("Icon_Clock_Face", col, mats["paper"], (0, 0.02, 0.90), radius=0.39, depth=0.06, rot=(math.radians(90), 0, 0))
    hand_h = add_cube("Icon_Clock_H", col, mats["book_olive"], (0.0, -0.025, 0.99), scale=(0.045, 0.025, 0.21), bevel=0.01)
    hand_m = add_cube("Icon_Clock_M", col, mats["fire_red"], (0.11, -0.028, 0.90), scale=(0.24, 0.025, 0.036), bevel=0.01)
    pin = add_uv_sphere("Icon_Clock_Pin", col, mats["brass"], (0, -0.035, 0.90), scale=(0.055, 0.03, 0.055))

    # MCP server cube prop
    srv = add_cube("Icon_MCP_Body", col, mats["server_dark"], (0, 0, 0.90), scale=(0.72, 0.56, 0.78), rot=(0.12, 0.0, -0.35), bevel=0.06)
    l1 = add_cube("Icon_MCP_L1", col, mats["led_green"], (-0.08, -0.29, 1.07), scale=(0.44, 0.03, 0.07), rot=(0.12, 0, -0.35), bevel=0.01)
    l2 = add_cube("Icon_MCP_L2", col, mats["led_blue"], (-0.08, -0.29, 0.90), scale=(0.44, 0.03, 0.07), rot=(0.12, 0, -0.35), bevel=0.01)
    l3 = add_cube("Icon_MCP_L3", col, mats["led_amber"], (-0.08, -0.29, 0.73), scale=(0.30, 0.03, 0.07), rot=(0.12, 0, -0.35), bevel=0.01)

    # Library stacked 3D books/folder prop
    b1 = add_cube("Icon_Lib_B1", col, mats["book_olive"], (0.0, 0.0, 0.74), scale=(0.76, 0.52, 0.19), rot=(0.06, -0.04, -0.22), bevel=0.03)
    b2 = add_cube("Icon_Lib_B2", col, mats["book_blue"], (0.02, -0.02, 0.94), scale=(0.68, 0.48, 0.18), rot=(0.06, 0.05, -0.10), bevel=0.03)
    b3 = add_cube("Icon_Lib_B3", col, mats["yellow"], (-0.02, -0.01, 1.12), scale=(0.58, 0.42, 0.15), rot=(0.06, -0.03, -0.28), bevel=0.03)
    return {
        "history": [clock_rim, clock_face, hand_h, hand_m, pin],
        "mcp": [srv, l1, l2, l3],
        "library": [b1, b2, b3],
    }


# ---------------------------------------------------------------------------
# Lighting, Cameras & Cycles CPU Setup
# ---------------------------------------------------------------------------
def setup_studio(col):
    # Subtle neutral world ambient so shadows are soft warm clay, never harsh black
    world = bpy.data.worlds.new("StudioWorld")
    bpy.context.scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.72, 0.70, 0.66, 1.0)
    bg.inputs["Strength"].default_value = 0.55

    def add_area(name, loc, target, energy, color, size):
        ld = bpy.data.lights.new(name, "AREA")
        ld.energy = energy
        ld.color = color
        ld.size = size
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        direction = Vector(target) - Vector(loc)
        lo.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        link_to_col(lo, col)
        return lo

    # Warm Key Light (front-left high)
    add_area("KeyLight", (-2.6, -3.4, 3.2), (0, 0, 0.92), 175, (1.0, 0.95, 0.88), 2.4)
    # Soft Cool Fill Light (front-right mid)
    add_area("FillLight", (3.0, -2.5, 1.9), (0, 0, 0.92), 78, (0.90, 0.94, 1.0), 3.0)
    # Crisp Rim Backlight (separates silhouette sharply on dark & light UI!)
    add_area("RimLight", (1.6, 3.2, 2.8), (0, 0, 1.05), 165, (1.0, 0.97, 0.86), 2.2)
    # Gentle secondary rim left-rear
    add_area("RimLight_L", (-2.2, 2.6, 2.2), (0, 0, 0.95), 70, (0.95, 0.96, 1.0), 2.0)

    def add_cam(name, loc, target, lens=55):
        cd = bpy.data.cameras.new(name)
        cd.lens = lens
        co = bpy.data.objects.new(name, cd)
        co.location = loc
        co.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        link_to_col(co, col)
        return co

    return {
        "front": add_cam("Cam_Front", (0.0, -4.18, 1.02), (0.03, 0.0, 0.90), lens=54),
        "side": add_cam("Cam_Side", (3.22, -2.72, 1.12), (0.03, 0.0, 0.90), lens=54),
        "icon_head": add_cam("Cam_Icon_Head", (0.0, -3.55, 1.06), (0.0, 0.0, 0.96), lens=54),
        "icon_prop": add_cam("Cam_Icon_Prop", (0.20, -2.25, 1.06), (0.0, 0.0, 0.90), lens=50),
    }


def setup_render(samples):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    try:
        sc.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass
    sc.cycles.max_bounces = 6
    sc.cycles.diffuse_bounces = 3
    sc.cycles.glossy_bounces = 3
    sc.cycles.transmission_bounces = 4
    sc.cycles.transparent_max_bounces = 8

    sc.render.film_transparent = True
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    sc.render.image_settings.color_depth = "8"
    sc.render.image_settings.compression = 15

    # Standard view transform keeps warm milk-yellow vivid and faithful
    sc.view_settings.view_transform = "Standard"
    sc.view_settings.look = "None"
    sc.view_settings.exposure = -0.02


def set_col_visible(col, visible):
    col.hide_render = not visible
    col.hide_viewport = not visible


def render_view(cam, out_path, res=512):
    sc = bpy.context.scene
    sc.camera = cam
    sc.render.resolution_x = res
    sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    sc.render.filepath = out_path
    bpy.ops.render.render(write_still=True)
    print(f"[RENDERED] {out_path} ({os.path.getsize(out_path)} B)")


# ---------------------------------------------------------------------------
# Main Build & Render Flow
# ---------------------------------------------------------------------------
def main():
    clear_scene()
    mats = build_materials()

    col_base = make_collection("Naiwa_Base")
    col_studio = make_collection("Studio")
    col_props = make_collection("Icon_Props")

    # Build Base Character
    base_objs = {
        "body": build_pear_body(col_base, mats["yellow"]),
        "belly": build_belly_patch(col_base, mats["belly"]),
        "arm_l": build_arm_and_hand(-1, col_base, mats["arm_grad"], mats["olive"]),
        "arm_r": build_arm_and_hand(1, col_base, mats["arm_grad"], mats["olive"]),
        "leg_l": build_leg_and_foot(-1, col_base, mats["leg_grad"], mats["olive"]),
        "leg_r": build_leg_and_foot(1, col_base, mats["leg_grad"], mats["olive"]),
        "eye_l": build_eye(-1, col_base, mats),
        "eye_r": build_eye(1, col_base, mats),
        "mouth": build_mouth(col_base, mats),
    }

    rig = build_rig(col_base, base_objs)
    cams = setup_studio(col_studio)
    setup_render(SAMPLES)

    # Build 7 Open-Front Outfits
    outfit_builders = {
        "home": build_outfit_home,
        "cloud": build_outfit_cloud,
        "screen": build_outfit_screen,
        "alerts": build_outfit_alerts,
        "settings": build_outfit_settings,
        "celebrate": build_outfit_celebrate,
        "night": build_outfit_night,
    }
    outfit_cols = {}
    for name, fn in outfit_builders.items():
        reset_pose(rig)
        c = make_collection(f"Outfit_{name.capitalize()}")
        fn(c, rig, mats)
        set_col_visible(c, False)
        outfit_cols[name] = c

    # Build dedicated icon props
    icon_props = build_icon_props(col_props, mats)
    set_col_visible(col_props, False)

    # Reset to clean default hero/home state and save .blend source!
    reset_pose(rig)
    set_col_visible(col_base, True)
    set_col_visible(outfit_cols["home"], True)
    bpy.context.scene.camera = cams["front"]
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    print(f"[SAVED BLEND] {BLEND_PATH} ({os.path.getsize(BLEND_PATH)} B)")
    print(f"[RIG BONES] {[b.name for b in rig.data.bones]}")

    # Helper to switch active outfit
    def activate_outfit(key):
        for k, c in outfit_cols.items():
            set_col_visible(c, k == key)
        set_col_visible(col_base, True)
        set_col_visible(col_props, False)
        apply_pose(rig, key if key else "wave")

    # 1. Base turntable + rig verification (saved to EXTRA_OUT_DIR if provided)
    if MODE in ("all", "base") and EXTRA_OUT_DIR:
        for c in outfit_cols.values():
            set_col_visible(c, False)
        set_col_visible(col_base, True)
        set_col_visible(col_props, False)
        apply_pose(rig, "wave")
        render_view(cams["front"], os.path.join(EXTRA_OUT_DIR, "base_front.png"), res=512)
        render_view(cams["side"], os.path.join(EXTRA_OUT_DIR, "base_side.png"), res=512)
        apply_pose(rig, "rig_demo")
        render_view(cams["front"], os.path.join(EXTRA_OUT_DIR, "base_rig_pose.png"), res=512)

    # 2. All 7 Outfits: Front + Side (14 transparent 512x512 RGBA PNGs)
    if MODE in ("all", "outfits"):
        for name in outfit_builders.keys():
            activate_outfit(name)
            render_view(cams["front"], os.path.join(MASCOT_OUT_DIR, f"{name}.png"), res=512)
            render_view(cams["side"], os.path.join(MASCOT_OUT_DIR, f"{name}_side.png"), res=512)

    # 3. 12 Transparent 3D UI Icons replacing root white-box icons
    if MODE in ("all", "icons"):
        # hero / app_icon / compact / members
        for c in outfit_cols.values():
            set_col_visible(c, False)
        set_col_visible(col_base, True)
        set_col_visible(col_props, False)
        apply_pose(rig, "wave")
        render_view(cams["front"], os.path.join(NAIWA_DIR, "hero.png"), res=512)
        render_view(cams["icon_head"], os.path.join(NAIWA_DIR, "app_icon.png"), res=512)
        render_view(cams["icon_head"], os.path.join(NAIWA_DIR, "compact.png"), res=512)
        render_view(cams["icon_head"], os.path.join(NAIWA_DIR, "members.png"), res=256)

        # Outfit-matched sidebar & header icons
        icon_outfit_map = {
            "dashboard": "home",
            "dispatch": "cloud",
            "running": "screen",
            "review": "alerts",
            "settings": "settings",
        }
        for icon_name, outfit_key in icon_outfit_map.items():
            activate_outfit(outfit_key)
            render_view(cams["front"], os.path.join(NAIWA_DIR, f"{icon_name}.png"), res=256)

        # Dedicated 3D prop icons (history / mcp / library)
        for c in outfit_cols.values():
            set_col_visible(c, False)
        set_col_visible(col_base, False)
        set_col_visible(col_props, True)
        for pname, objs in icon_props.items():
            for other, olist in icon_props.items():
                for o in olist:
                    o.hide_render = (other != pname)
                    o.hide_viewport = (other != pname)
            render_view(cams["icon_prop"], os.path.join(NAIWA_DIR, f"{pname}.png"), res=256)

    print("[DONE] Naiwa 3D build & render complete!")


if __name__ == "__main__":
    main()
