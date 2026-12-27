#!/usr/bin/env python3
"""
Opens ai_dispatch/assets/naiwa/3d/naiwa_mascot.blend, adds 6 procedural 3D facial
expressions (derp / blink / happy / sleepy / surprised / smug) to the rigged model,
saves the updated .blend, renders transparent frames for:
  - 6 expressions (derp, blink, happy, sleepy, surprised, smug)
  - 3 rig-animated clips (wave, jump, blink)
and saves PNG frames into --out-dir for fast WebP packing (total mascot dir < 2 MB).
"""
import os
import sys
import math
import bpy
import bmesh
from mathutils import Vector, Matrix

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
BLEND_PATH = os.path.join(SCRIPT_DIR, "naiwa_mascot.blend")

ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT_DIR = os.path.join(SCRIPT_DIR, "_expr_tmp")
SAMPLES = 24
i = 0
while i < len(ARGV):
    if ARGV[i] == "--out-dir" and i + 1 < len(ARGV):
        OUT_DIR = ARGV[i + 1]
        i += 2
    elif ARGV[i] == "--samples" and i + 1 < len(ARGV):
        SAMPLES = int(ARGV[i + 1])
        i += 2
    else:
        i += 1

os.makedirs(OUT_DIR, exist_ok=True)


def srgb_to_lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgba(h, a=1.0):
    h = h.lstrip("#")
    return (
        srgb_to_lin(int(h[0:2], 16) / 255.0),
        srgb_to_lin(int(h[2:4], 16) / 255.0),
        srgb_to_lin(int(h[4:6], 16) / 255.0),
        a,
    )


def make_mat(name, color_hex, roughness=0.55, sss=0.0):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = hex_rgba(color_hex)
    bsdf.inputs["Roughness"].default_value = roughness
    if sss > 0 and "Subsurface Weight" in bsdf.inputs:
        bsdf.inputs["Subsurface Weight"].default_value = sss
        if "Subsurface Scale" in bsdf.inputs:
            bsdf.inputs["Subsurface Scale"].default_value = 0.04
    return mat


def body_profile(z):
    BODY_Z_MIN, BODY_Z_MAX = 0.25, 1.68
    t = max(0.0, min(1.0, (z - BODY_Z_MIN) / (BODY_Z_MAX - BODY_Z_MIN)))
    if t < 0.06:
        u = t / 0.06
        s = math.sin(u * math.pi * 0.5)
        return 0.36 * (0.28 + 0.72 * s), 0.33 * (0.28 + 0.72 * s), 0.31 * (0.28 + 0.72 * s), -0.02 * s
    belly = math.exp(-((t - 0.30) / 0.28) ** 2)
    head = math.exp(-((t - 0.77) / 0.24) ** 2)
    top_taper = max(0.04, 1.0 - min(1.0, (t - 0.77) / 0.23) ** 2.15) ** 0.48 if t > 0.77 else 1.0
    rx = (0.22 + 0.25 * belly + 0.085 * head) * top_taper
    ry_f = (0.20 + 0.27 * belly + 0.082 * head) * top_taper
    ry_b = (0.20 + 0.21 * belly + 0.080 * head) * top_taper
    yc = -0.025 * belly + 0.008 * math.sin(t * math.pi)
    return rx, ry_f, ry_b, yc


def surface_pt(z, theta, offset=0.0):
    rx, ry_f, ry_b, yc = body_profile(z)
    ry = ry_f if math.cos(theta) >= 0 else ry_b
    return Vector(((rx + offset) * math.sin(theta), yc - (ry + offset) * math.cos(theta), z))


def get_or_make_col(name):
    if name in bpy.data.collections:
        col = bpy.data.collections[name]
        for obj in list(col.objects):
            bpy.data.objects.remove(obj, do_unlink=True)
        return col
    col = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(col)
    return col


def link_only(obj, col):
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)


def parent_to_bone(obj, rig, bone_name):
    bpy.context.view_layer.update()
    mw = obj.matrix_world.copy()
    obj.parent = rig
    obj.parent_type = "BONE"
    obj.parent_bone = bone_name
    bone = rig.pose.bones[bone_name]
    obj.matrix_parent_inverse = (rig.matrix_world @ bone.matrix @ Matrix.Translation((0, bone.length, 0))).inverted()
    obj.matrix_world = mw


def set_smooth(obj):
    n = len(obj.data.polygons)
    if n > 0:
        obj.data.polygons.foreach_set("use_smooth", [True] * n)
    obj.data.update()


def add_arc(name, col, mat, pts, rad=0.014, segs=12):
    bm = bmesh.new()
    rings = []
    n = len(pts)
    for idx, pt in enumerate(pts):
        tan = (pts[min(n - 1, idx + 1)] - pts[max(0, idx - 1)]).normalized()
        up = Vector((0, 0, 1)) if abs(tan.z) < 0.92 else Vector((0, -1, 0))
        side = tan.cross(up).normalized()
        binorm = side.cross(tan).normalized()
        rv = []
        r = rad * (0.72 + 0.28 * math.sin(math.pi * idx / max(1, n - 1)))
        for s in range(segs):
            a = (s / segs) * 2.0 * math.pi
            rv.append(bm.verts.new(pt + side * math.cos(a) * r + binorm * math.sin(a) * r))
        rings.append(rv)
    for idx in range(n - 1):
        for s in range(segs):
            sn = (s + 1) % segs
            bm.faces.new((rings[idx][s], rings[idx][sn], rings[idx + 1][sn], rings[idx + 1][s]))
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    link_only(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    return obj


def add_lid(name, col, mat, side, z_bot, z_top, offset=0.036):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=1.0, location=(0, 0, 0))
    obj = bpy.context.active_object
    obj.name = name
    theta = side * math.radians(25)
    z_mid = 0.5 * (z_bot + z_top)
    surf = surface_pt(z_mid, theta, offset=offset - 0.008)
    normal = Vector((math.sin(theta) * 0.72, -math.cos(theta), 0.10)).normalized()
    obj.location = surf + normal * 0.014
    obj.scale = (0.092, 0.056, max(0.025, (z_top - z_bot) * 0.52))
    obj.rotation_euler = normal.to_track_quat("-Y", "Z").to_euler()
    link_only(obj, col)
    obj.data.materials.append(mat)
    set_smooth(obj)
    return obj


def rotate_bone_world(rig, bone_name, axis_vec, deg):
    pb = rig.pose.bones[bone_name]
    pb.rotation_mode = "QUATERNION"
    q_world = Matrix.Rotation(math.radians(deg), 4, Vector(axis_vec).normalized()).to_quaternion()
    b_rot = (rig.matrix_world.to_3x3() @ pb.bone.matrix_local.to_3x3()).to_quaternion()
    pb.rotation_quaternion = b_rot.inverted() @ q_world @ b_rot @ pb.rotation_quaternion


def reset_pose(rig):
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0, 0, 0)
        pb.location = (0, 0, 0)
        pb.scale = (1, 1, 1)
    bpy.context.view_layer.update()


def set_vis(objs, visible):
    for o in objs:
        o.hide_render = not visible
        o.hide_viewport = not visible


def build_expressions(rig):
    mat_y = bpy.data.materials.get("Mat_Naiwa_Yellow") or make_mat("Mat_Naiwa_Yellow", "#F8C32A", 0.58, 0.10)
    mat_line = make_mat("Mat_Expr_Line", "#3C2B10", 0.48)
    mat_mouth = bpy.data.materials.get("Mat_Mouth_In") or make_mat("Mat_Mouth_In", "#2A1214", 0.80)
    mat_blush = make_mat("Mat_Expr_Blush", "#FF8C7A", 0.65, 0.15)
    mat_tongue = bpy.data.materials.get("Mat_Tongue") or make_mat("Mat_Tongue", "#DF6B6B", 0.52, 0.15)

    col_expr = get_or_make_col("Expressions")
    expr_groups = {"blink": [], "happy": [], "sleepy": [], "surprised": [], "smug": []}

    # --- blink: full closed eyelids + soft curved eyelash lines ---
    for side, sfx in ((-1, "L"), (1, "R")):
        lid = add_lid(f"Expr_BlinkLid_{sfx}", col_expr, mat_y, side, 1.35, 1.515, offset=0.040)
        pts = [
            surface_pt(1.425 + 0.016 * (u * u), math.radians(side * 25 + u * 13), offset=0.094)
            for u in (-1.0, -0.5, 0.0, 0.5, 1.0)
        ]
        line = add_arc(f"Expr_BlinkLine_{sfx}", col_expr, mat_line, pts, rad=0.015)
        expr_groups["blink"].extend([lid, line])

    # --- happy: ^ ^ joyful smiling eye arcs + cute rosy cheeks ---
    for side, sfx in ((-1, "L"), (1, "R")):
        lid = add_lid(f"Expr_HappyLid_{sfx}", col_expr, mat_y, side, 1.35, 1.515, offset=0.040)
        pts = [
            surface_pt(1.460 - 0.040 * (u * u), math.radians(side * 25 + u * 13), offset=0.096)
            for u in (-1.0, -0.5, 0.0, 0.5, 1.0)
        ]
        arc = add_arc(f"Expr_HappyArc_{sfx}", col_expr, mat_line, pts, rad=0.016)
        bpy.ops.mesh.primitive_uv_sphere_add(segments=14, ring_count=10, radius=1.0,
                                             location=surface_pt(1.345, math.radians(side * 38), offset=0.008))
        blush = bpy.context.active_object
        blush.name = f"Expr_Blush_{sfx}"
        blush.scale = (0.044, 0.016, 0.024)
        blush.rotation_euler = (0, 0, side * -0.45)
        link_only(blush, col_expr)
        blush.data.materials.append(mat_blush)
        set_smooth(blush)
        expr_groups["happy"].extend([lid, arc, blush])

    # --- sleepy: half-drooping upper lids + tiny gentle "o" yawn mouth ---
    for side, sfx in ((-1, "L"), (1, "R")):
        lid = add_lid(f"Expr_SleepyLid_{sfx}", col_expr, mat_y, side, 1.432, 1.522, offset=0.042)
        pts = [
            surface_pt(1.432 + 0.004 * (u * u), math.radians(side * 25 + u * 12), offset=0.070)
            for u in (-1.0, -0.5, 0.0, 0.5, 1.0)
        ]
        line = add_arc(f"Expr_SleepyLine_{sfx}", col_expr, mat_line, pts, rad=0.010)
        expr_groups["sleepy"].extend([lid, line])

    # --- surprised: raised arched eyebrows + startled "O" mouth ---
    for side, sfx in ((-1, "L"), (1, "R")):
        pts = [
            surface_pt(1.565 - 0.020 * (u * u), math.radians(side * 24 + u * 11), offset=0.022)
            for u in (-1.0, -0.5, 0.0, 0.5, 1.0)
        ]
        brow = add_arc(f"Expr_SurpBrow_{sfx}", col_expr, mat_line, pts, rad=0.012)
        expr_groups["surprised"].append(brow)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=14, radius=1.0,
                                         location=surface_pt(1.29, 0.0, offset=0.014))
    om = bpy.context.active_object
    om.name = "Expr_SurpMouth"
    om.scale = (0.056, 0.032, 0.068)
    link_only(om, col_expr)
    om.data.materials.append(mat_mouth)
    set_smooth(om)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=14, ring_count=10, radius=1.0,
                                         location=surface_pt(1.258, 0.0, offset=0.034))
    ot = bpy.context.active_object
    ot.name = "Expr_SurpTongue"
    ot.scale = (0.036, 0.014, 0.022)
    link_only(ot, col_expr)
    ot.data.materials.append(mat_tongue)
    set_smooth(ot)
    expr_groups["surprised"].extend([om, ot])

    # --- smug: confident tilted half-lids + playful crooked smirk brow ---
    for side, sfx in ((-1, "L"), (1, "R")):
        lid = add_lid(f"Expr_SmugLid_{sfx}", col_expr, mat_y, side, 1.445, 1.522, offset=0.042)
        lid.rotation_euler.z += side * 0.14
        pts = [
            surface_pt(1.545 + side * 0.016 * u, math.radians(side * 24 + u * 11), offset=0.022)
            for u in (-1.0, -0.5, 0.0, 0.5, 1.0)
        ]
        brow = add_arc(f"Expr_SmugBrow_{sfx}", col_expr, mat_line, pts, rad=0.011)
        expr_groups["smug"].extend([lid, brow])

    # Parent all expression pieces rigidly to Head bone and hide by default
    for k, objs in expr_groups.items():
        for o in objs:
            parent_to_bone(o, rig, "Head")
            set_vis([o], False)
    return expr_groups


def render_png(cam, path, res=512):
    sc = bpy.context.scene
    sc.camera = cam
    sc.render.resolution_x = res
    sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)


def main():
    bpy.ops.wm.open_mainfile(filepath=BLEND_PATH)
    rig = bpy.data.objects["Naiwa_Rig"]
    cam = bpy.data.objects["Cam_Front"]
    mouth = bpy.data.objects["Naiwa_Mouth"]
    sc = bpy.context.scene
    sc.cycles.samples = SAMPLES
    sc.render.film_transparent = True
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"

    # Hide all outfits so base character cleanly showcases all 6 expressions & animated clips
    outfit_cols = [c for c in bpy.data.collections if c.name.startswith("Outfit_")]
    for c in outfit_cols:
        c.hide_render = True
        c.hide_viewport = True

    expr_groups = build_expressions(rig)

    # Save updated .blend WITH Expressions collection intact!
    bpy.data.collections["Outfit_Home"].hide_render = False
    bpy.data.collections["Outfit_Home"].hide_viewport = False
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    print(f"[UPDATED BLEND] {BLEND_PATH} ({os.path.getsize(BLEND_PATH)} B)")

    # Switch back to base character for clean expressions/anims
    bpy.data.collections["Outfit_Home"].hide_render = True
    bpy.data.collections["Outfit_Home"].hide_viewport = True

    def activate_expr(expr):
        for k, objs in expr_groups.items():
            set_vis(objs, k == expr)
        # Swap default mouth off when surprised uses O-mouth
        mouth.hide_render = (expr == "surprised")
        mouth.hide_viewport = (expr == "surprised")

    # 1. Render 6 Expression static frames (512x512 RGBA PNG -> packed to WebP)
    for expr in ("derp", "blink", "happy", "sleepy", "surprised", "smug"):
        reset_pose(rig)
        activate_expr(expr)
        if expr == "happy":
            rotate_bone_world(rig, "Arm.L", (0, 1, 0), 34)
            rotate_bone_world(rig, "Arm.R", (0, 1, 0), -34)
            rotate_bone_world(rig, "Head", (1, 0, 0), -4)
        elif expr == "sleepy":
            rotate_bone_world(rig, "Arm.L", (0, 1, 0), -18)
            rotate_bone_world(rig, "Arm.R", (0, 1, 0), 18)
            rotate_bone_world(rig, "Head", (1, 0, 0), 8)
        elif expr == "surprised":
            rotate_bone_world(rig, "Arm.L", (0, 1, 0), 46)
            rotate_bone_world(rig, "Arm.R", (0, 1, 0), -46)
            rotate_bone_world(rig, "Head", (1, 0, 0), -6)
        elif expr == "smug":
            rotate_bone_world(rig, "Arm.L", (0, 1, 0), -14)
            rotate_bone_world(rig, "Arm.R", (0, 1, 0), -28)
            rotate_bone_world(rig, "Head", (0, 0, 1), -6)
            rotate_bone_world(rig, "Head", (1, 0, 0), -3)
        else:  # derp & blink calm friendly pose
            rotate_bone_world(rig, "Arm.L", (0, 1, 0), -12)
            rotate_bone_world(rig, "Arm.R", (0, 1, 0), 12)
        bpy.context.view_layer.update()
        out = os.path.join(OUT_DIR, f"expr_{expr}.png")
        render_png(cam, out, res=512)
        print(f"[EXPR] {expr} -> {out}")

    # 2. Render 3 Rig-Animated Sequences (384x384 RGBA -> packed to transparent animated WebP)
    # 2a. anim_wave (8 frames: right arm waving happily + subtle head bob)
    wave_dir = os.path.join(OUT_DIR, "anim_wave")
    os.makedirs(wave_dir, exist_ok=True)
    for fi in range(8):
        phase = math.sin(fi / 8.0 * 2.0 * math.pi)
        reset_pose(rig)
        activate_expr("happy" if fi in (2, 3, 4, 5) else "derp")
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), -12)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), -40 + 18 * phase)
        rotate_bone_world(rig, "Head", (0, 0, 1), 4 * phase)
        bpy.context.view_layer.update()
        render_png(cam, os.path.join(wave_dir, f"f{fi:02d}.png"), res=384)
    print("[ANIM] anim_wave 8 frames done")

    # 2b. anim_jump (8 frames: anticipation squash -> leap -> happy peak -> soft landing)
    jump_dir = os.path.join(OUT_DIR, "anim_jump")
    os.makedirs(jump_dir, exist_ok=True)
    jump_keys = [
        (0.00, 1.00, -10, "derp"),
        (-0.04, 0.92, -20, "happy"),
        (0.11, 1.06, 46, "happy"),
        (0.20, 1.03, 52, "happy"),
        (0.14, 1.00, 42, "happy"),
        (0.02, 0.96, 10, "happy"),
        (-0.03, 0.93, -12, "derp"),
        (0.00, 1.00, -10, "derp"),
    ]
    for fi, (dz, sy, arm_deg, ex) in enumerate(jump_keys):
        reset_pose(rig)
        activate_expr(ex)
        rig.pose.bones["Root"].location = (0, 0, dz)
        rig.pose.bones["Pelvis"].scale = (1.0 / math.sqrt(sy), 1.0 / math.sqrt(sy), sy)
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), arm_deg)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), -arm_deg)
        bpy.context.view_layer.update()
        render_png(cam, os.path.join(jump_dir, f"f{fi:02d}.png"), res=384)
    print("[ANIM] anim_jump 8 frames done")

    # 2c. anim_blink (6 frames: derp open -> sleepy half -> blink closed -> sleepy half -> derp)
    blink_dir = os.path.join(OUT_DIR, "anim_blink")
    os.makedirs(blink_dir, exist_ok=True)
    blink_seq = ["derp", "sleepy", "blink", "blink", "sleepy", "derp"]
    for fi, ex in enumerate(blink_seq):
        reset_pose(rig)
        activate_expr(ex)
        rotate_bone_world(rig, "Arm.L", (0, 1, 0), -12)
        rotate_bone_world(rig, "Arm.R", (0, 1, 0), 12)
        bpy.context.view_layer.update()
        render_png(cam, os.path.join(blink_dir, f"f{fi:02d}.png"), res=384)
    print("[ANIM] anim_blink 6 frames done")

    print("[DONE] Expressions + animations rendered!")


if __name__ == "__main__":
    main()
