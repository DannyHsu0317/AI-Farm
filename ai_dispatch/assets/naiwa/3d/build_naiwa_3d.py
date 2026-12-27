#!/usr/bin/env python3
"""
Blender 4.2+ procedural modeling script for the Naiwa base 3D mascot (Phase 1).

Strictly follows docs/mascot/README.md, base-front.webp, and three-view.webp:
  - Seamless head-body pear shape (no neck), rounded slightly-tapered crown
  - Soft matte milk-yellow body (#F5C518) with cream-white lower belly (#FFF3D6)
  - Dark-green glossy round eyes (#2E7D32) looking straight ahead + small flat closed mouth
  - Short arms curving down to cradle the lower belly (no T-pose), 4 olive-green fingers/hand (#7A7A3A)
  - Very short tapered legs and flat splayed 3-toed olive-green frog feet (#7A7A3A)
  - Exact 13-bone armature: Root/Pelvis/Belly/Spine/Head/Arm.L/R/Hand.L/R/Leg.L/R/Foot.L/R
  - NO outfits, NO expression system, NO tongue, NO long legs, NO looking sideways

Usage:
  blender --background --python build_naiwa_3d.py -- [--samples 48] [--extra-out <dir>] [--res 1024]
"""
import os
import sys
import math
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler
from mathutils.kdtree import KDTree

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
NAIWA_DIR = os.path.dirname(SCRIPT_DIR)
MASCOT_OUT_DIR = os.path.join(NAIWA_DIR, "mascot")
BLEND_PATH = os.path.join(SCRIPT_DIR, "naiwa_mascot.blend")

ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
SAMPLES = 48
RES = 1024
EXTRA_OUT_DIR = None
i = 0
while i < len(ARGV):
    if ARGV[i] == "--samples" and i + 1 < len(ARGV):
        SAMPLES = int(ARGV[i + 1])
        i += 2
    elif ARGV[i] == "--res" and i + 1 < len(ARGV):
        RES = int(ARGV[i + 1])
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
# Color helpers (calibrated so rendered midtones match README.md sRGB hex!)
# ---------------------------------------------------------------------------
HEX_YELLOW = "#F5C518"
HEX_BELLY = "#FFF2D4"
HEX_EYE_GREEN = "#40AF4B"
HEX_EYE_RIM = "#216327"
HEX_EYE_INNER = "#5ED166"
HEX_OLIVE = "#747634"
HEX_PUPIL = "#0A0C0B"
HEX_MOUTH = "#24190F"


def srgb_to_lin(c):
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def hex_rgba(h, a=1.0):
    h = h.lstrip("#")
    return (
        srgb_to_lin(int(h[0:2], 16) / 255.0),
        srgb_to_lin(int(h[2:4], 16) / 255.0),
        srgb_to_lin(int(h[4:6], 16) / 255.0),
        a,
    )


def smoothstep(edge0, edge1, x):
    if abs(edge1 - edge0) < 1e-8:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


# ---------------------------------------------------------------------------
# Coordinate System & Pear Body Profile (single source of truth)
# Character faces -Y; Up is +Z; Viewer-Right (+X) = character Left (.L)
# Total height: Z = 0.00 (soles) .. Z = 1.80 (crown)
# ---------------------------------------------------------------------------
BODY_Z_MIN = 0.37
BODY_Z_MAX = 1.80


def body_profile(z):
    """
    Returns (rx, ry_front, ry_back, yc) at world height z.
    Crafted to match base-front.webp (round-domed pear silhouette, plump lower belly)
    and three-view.webp (soft frog snout, graceful back arc, no flat shelf or cone).
    """
    t = max(0.0, min(1.0, (z - BODY_Z_MIN) / (BODY_Z_MAX - BODY_Z_MIN)))

    # Broad plush rounded bottom cap (no sharp V-cone at crotch!)
    bot = 1.0
    if t < 0.24:
        u = t / 0.24
        bot = math.sqrt(max(0.0, 1.0 - (1.0 - u) ** 2.15))

    # Full soft dome crown cap matching base-front.webp (round forehead, never pointy!)
    top = 1.0
    if t > 0.85:
        u = (t - 0.85) / 0.15
        top = math.sqrt(max(0.0, 1.0 - u ** 2.75))

    # Smooth continuous pear taper from wide plump lower belly (t~0.28) to round head (t~0.85)
    belly_x = math.exp(-((t - 0.27) / 0.32) ** 2)
    belly_f = math.exp(-((t - 0.29) / 0.30) ** 2)
    belly_b = math.exp(-((t - 0.25) / 0.32) ** 2)
    # Upper torso slope smoothly bridging belly into neckless head
    chest = math.exp(-((t - 0.56) / 0.26) ** 2)
    # Rounded plump head around eye level (t~0.85 -> z~1.58)
    head = math.exp(-((t - 0.85) / 0.19) ** 2)
    # Cute rounded forward frog snout at mouth level (z~1.495 -> t~0.785)
    snout = math.exp(-((t - 0.785) / 0.062) ** 2)
    # Subtle soft curve under chin
    chin_dip = math.exp(-((t - 0.70) / 0.058) ** 2)

    rx = (0.140 + 0.308 * belly_x + 0.052 * chest + 0.118 * head) * bot * top
    ry_f = (0.125 + 0.315 * belly_f + 0.048 * chest + 0.106 * head + 0.048 * snout - 0.012 * chin_dip) * bot * top
    ry_b = (0.125 + 0.258 * belly_b + 0.058 * chest + 0.104 * head) * bot * top
    # Very gentle S-curve balance (full front belly + smooth rounded back)
    yc = -0.022 * belly_f + 0.022 * belly_b + 0.012 * head
    return rx, ry_f, ry_b, yc


def body_surface_point(z, theta, offset=0.0):
    """
    theta = 0 is pure front (-Y).
    theta = +pi/2 is +X (viewer's right, character's left).
    theta = +-pi is pure back (+Y).
    """
    rx, ry_f, ry_b, yc = body_profile(z)
    sx = math.sin(theta)
    cf = math.cos(theta)
    # Smooth blend between front and back depth radii
    w_f = 0.5 + 0.5 * cf
    ry = ry_b + (ry_f - ry_b) * (w_f ** 1.15)
    # Subtle cheek/snout fullness in front
    x = (rx + offset) * sx
    y = yc - (ry + offset) * cf
    return Vector((x, y, z))


# ---------------------------------------------------------------------------
# Scene & Helper Utilities
# ---------------------------------------------------------------------------
def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_collection(name):
    col = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(col)
    return col


def link_to_col(obj, col):
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)


def set_smooth(obj):
    if obj.type != "MESH" or not obj.data:
        return
    n = len(obj.data.polygons)
    if n > 0:
        obj.data.polygons.foreach_set("use_smooth", [True] * n)
    obj.data.update()


def catmull_rom(pts, samples_per_seg=8):
    """Evaluates a smooth Catmull-Rom spline through 3D points [(Vector, radius), ...]."""
    if len(pts) < 2:
        return pts
    out = []
    n = len(pts)
    for i in range(n - 1):
        p0 = pts[max(0, i - 1)]
        p1 = pts[i]
        p2 = pts[i + 1]
        p3 = pts[min(n - 1, i + 2)]
        steps = samples_per_seg if i < n - 2 else samples_per_seg + 1
        for s in range(steps):
            t = s / samples_per_seg
            t2 = t * t
            t3 = t2 * t
            pos = 0.5 * (
                (2.0 * p1[0])
                + (-p0[0] + p2[0]) * t
                + (2.0 * p0[0] - 5.0 * p1[0] + 4.0 * p2[0] - p3[0]) * t2
                + (-p0[0] + 3.0 * p1[0] - 3.0 * p2[0] + p3[0]) * t3
            )
            rad = 0.5 * (
                (2.0 * p1[1])
                + (-p0[1] + p2[1]) * t
                + (2.0 * p0[1] - 5.0 * p1[1] + 4.0 * p2[1] - p3[1]) * t2
                + (-p0[1] + 3.0 * p1[1] - 3.0 * p2[1] + p3[1]) * t3
            )
            if isinstance(rad, tuple):
                out.append((pos, (max(0.004, rad[0]), max(0.004, rad[1]))))
            else:
                out.append((pos, max(0.004, rad)))
    return out


def make_tube_bmesh(ctrl_pts, segs=20, samples_per_seg=6, cap_ends=True):
    """
    Creates a smooth closed watertight tube mesh object along ctrl_pts.
    Each ctrl_pt is (Vector, float_radius) or (Vector, (rx, ry)) for elliptical cross-section.
    """
    # Normalize radii to tuples (r_lat, r_vert)
    norm_pts = []
    for p, r in ctrl_pts:
        if isinstance(r, (tuple, list)):
            norm_pts.append((Vector(p), (float(r[0]), float(r[1]))))
        else:
            norm_pts.append((Vector(p), (float(r), float(r))))

    # Catmull-rom per component
    sampled = []
    n = len(norm_pts)
    for i in range(n - 1):
        p0, r0 = norm_pts[max(0, i - 1)]
        p1, r1 = norm_pts[i]
        p2, r2 = norm_pts[i + 1]
        p3, r3 = norm_pts[min(n - 1, i + 2)]
        steps = samples_per_seg if i < n - 2 else samples_per_seg + 1
        for s in range(steps):
            t = s / samples_per_seg
            t2, t3 = t * t, t * t * t
            pos = 0.5 * (
                (2 * p1)
                + (-p0 + p2) * t
                + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
                + (-p0 + 3 * p1 - 3 * p2 + p3) * t3
            )
            ra = max(0.003, 0.5 * (2 * r1[0] + (-r0[0] + r2[0]) * t + (2 * r0[0] - 5 * r1[0] + 4 * r2[0] - r3[0]) * t2 + (-r0[0] + 3 * r1[0] - 3 * r2[0] + r3[0]) * t3))
            rb = max(0.003, 0.5 * (2 * r1[1] + (-r0[1] + r2[1]) * t + (2 * r0[1] - 5 * r1[1] + 4 * r2[1] - r3[1]) * t2 + (-r0[1] + 3 * r1[1] - 3 * r2[1] + r3[1]) * t3))
            sampled.append((pos, ra, rb))

    bm = bmesh.new()
    rings = []
    prev_n = None
    for idx, (pos, ra, rb) in enumerate(sampled):
        if idx == 0:
            tan = (sampled[1][0] - pos).normalized()
        elif idx == len(sampled) - 1:
            tan = (pos - sampled[-2][0]).normalized()
        else:
            tan = (sampled[idx + 1][0] - sampled[idx - 1][0]).normalized()
        if tan.length < 1e-6:
            tan = Vector((0, 0, 1))

        if prev_n is None:
            ref = Vector((0, 0, 1)) if abs(tan.z) < 0.92 else Vector((0, 1, 0))
            n_vec = (ref - tan * ref.dot(tan)).normalized()
        else:
            n_vec = prev_n - tan * prev_n.dot(tan)
            if n_vec.length < 1e-6:
                ref = Vector((0, 0, 1)) if abs(tan.z) < 0.92 else Vector((0, 1, 0))
                n_vec = (ref - tan * ref.dot(tan)).normalized()
            else:
                n_vec.normalize()
        prev_n = n_vec
        b_vec = tan.cross(n_vec).normalized()

        ring = []
        for si in range(segs):
            ang = 2.0 * math.pi * si / segs
            offset = n_vec * (math.cos(ang) * rb) + b_vec * (math.sin(ang) * ra)
            ring.append(bm.verts.new(pos + offset))
        rings.append(ring)

    for ri in range(len(rings) - 1):
        r0, r1 = rings[ri], rings[ri + 1]
        for si in range(segs):
            sn = (si + 1) % segs
            bm.faces.new((r0[si], r0[sn], r1[sn], r1[si]))

    if cap_ends and len(rings) >= 2:
        # Rounded dome caps for organic look
        c0 = bm.verts.new(sampled[0][0] - (sampled[1][0] - sampled[0][0]).normalized() * min(sampled[0][1], sampled[0][2]) * 0.55)
        for si in range(segs):
            sn = (si + 1) % segs
            bm.faces.new((rings[0][sn], rings[0][si], c0))
        c1 = bm.verts.new(sampled[-1][0] + (sampled[-1][0] - sampled[-2][0]).normalized() * min(sampled[-1][1], sampled[-1][2]) * 0.55)
        for si in range(segs):
            sn = (si + 1) % segs
            bm.faces.new((rings[-1][si], rings[-1][sn], c1))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def make_obj_from_bm(bm, name, col):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    link_to_col(obj, col)
    set_smooth(obj)
    return obj


def make_ellipsoid(name, center, radii, rot_euler=(0.0, 0.0, 0.0), segs=24, rings=16, col=None):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    rx, ry, rz = radii
    rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    scale = Matrix.Diagonal((rx, ry, rz, 1.0))
    trans = Matrix.Translation(Vector(center))
    bmesh.ops.transform(bm, matrix=trans @ rot @ scale, verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return make_obj_from_bm(bm, name, col)


# ---------------------------------------------------------------------------
# Component Geometry Builders (pre-remesh proxies)
# ---------------------------------------------------------------------------
def build_torso_proxy(col):
    bm = bmesh.new()
    segs = 64
    rings = 56
    ring_verts = []
    for ri in range(rings + 1):
        t = ri / rings
        # Smooth cosine spacing for extra resolution at crown & bottom
        u = 0.5 - 0.5 * math.cos(t * math.pi)
        z = BODY_Z_MIN + (BODY_Z_MAX - BODY_Z_MIN) * u
        if ri == 0:
            v = bm.verts.new((0.0, 0.004, BODY_Z_MIN))
            ring_verts.append([v])
        elif ri == rings:
            v = bm.verts.new((0.0, 0.006, BODY_Z_MAX))
            ring_verts.append([v])
        else:
            row = []
            for si in range(segs):
                theta = 2.0 * math.pi * si / segs
                p = body_surface_point(z, theta, offset=0.0)
                # Subtle round cheek fullness on front-left/right near snout
                if 1.44 < z < 1.56 and math.cos(theta) > 0.35:
                    cheek = math.exp(-((z - 1.505) / 0.048) ** 2) * (math.sin(abs(theta) * 1.4) ** 2)
                    p.y -= 0.010 * cheek
                row.append(bm.verts.new(p))
            ring_verts.append(row)

    # Bottom fan
    vbot = ring_verts[0][0]
    for si in range(segs):
        sn = (si + 1) % segs
        bm.faces.new((vbot, ring_verts[1][sn], ring_verts[1][si]))
    # Body quads
    for ri in range(1, rings - 1):
        r0, r1 = ring_verts[ri], ring_verts[ri + 1]
        for si in range(segs):
            sn = (si + 1) % segs
            bm.faces.new((r0[si], r0[sn], r1[sn], r1[si]))
    # Top fan
    vtop = ring_verts[rings][0]
    rlast = ring_verts[rings - 1]
    for si in range(segs):
        sn = (si + 1) % segs
        bm.faces.new((rlast[si], rlast[sn], vtop))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return make_obj_from_bm(bm, "Proxy_Torso", col)


def build_arm_and_hand_proxies(side, col):
    """
    side = +1 for viewer-right (character's Left .L), -1 for viewer-left (character's Right .R).
    Short chubby arm emerging cleanly from upper-mid side, bending softly downward and
    forward around the lower cream belly with 4 well-separated olive-green fingers cradling it.
    """
    s = side
    tag = "L" if side > 0 else "R"

    # Build palm & fingers cleanly separated outside belly (extra_off >= 0.046 -> ZERO spikes!)
    arm_pts = [
        (Vector((s * 0.220, 0.020, 1.255)), (0.138, 0.138)),  # deep inside torso
        (Vector((s * 0.348, 0.016, 1.150)), (0.118, 0.120)),  # smooth sloping shoulder
        (Vector((s * 0.468, -0.005, 0.990)), (0.102, 0.104)), # upper arm curving neatly down
        (Vector((s * 0.512, -0.045, 0.850)), (0.094, 0.096)), # snug soft elbow
        (Vector((s * 0.458, -0.180, 0.750)), (0.078, 0.080)), # forearm curving forward
        (Vector((s * 0.376, -0.326, 0.692)), (0.062, 0.055)), # wrist approaching belly edge
        (Vector((s * 0.328, -0.398, 0.672)), (0.056, 0.044)), # wrist/palm base
    ]
    arm_obj = make_obj_from_bm(make_tube_bmesh(arm_pts, segs=22, samples_per_seg=6), f"Proxy_Arm_{tag}", col)

    # Flattened plump palm cradling the belly with clear non-welding offset
    palm_center = Vector((s * 0.304, -0.428, 0.666))
    palm_obj = make_ellipsoid(
        f"Proxy_Palm_{tag}",
        center=palm_center,
        radii=(0.064, 0.032, 0.058),
        rot_euler=(math.radians(12), math.radians(-s * 10), math.radians(s * 38)),
        segs=22, rings=14, col=col,
    )

    # 4 smooth plump rounded fingers with generous spacing & belly clearance (ZERO voxel bridging!)
    def finger_pt_on_belly(z, x_abs, extra_off):
        rx, ry_f, _, yc = body_profile(z)
        ratio = max(0.0, min(0.96, x_abs / max(rx, 1e-4)))
        cf = math.sqrt(max(0.02, 1.0 - ratio * ratio))
        y = yc - (ry_f + extra_off) * cf
        return Vector((s * x_abs, y, z))

    thumb_pts = [
        (finger_pt_on_belly(0.714, 0.288, 0.046), 0.022),
        (finger_pt_on_belly(0.752, 0.252, 0.048), 0.021),
        (finger_pt_on_belly(0.780, 0.218, 0.050), 0.018),
    ]
    f1_pts = [
        (finger_pt_on_belly(0.692, 0.270, 0.047), 0.021),
        (finger_pt_on_belly(0.694, 0.216, 0.049), 0.020),
        (finger_pt_on_belly(0.696, 0.166, 0.050), 0.018),
    ]
    f2_pts = [
        (finger_pt_on_belly(0.646, 0.266, 0.047), 0.021),
        (finger_pt_on_belly(0.644, 0.208, 0.049), 0.020),
        (finger_pt_on_belly(0.642, 0.154, 0.050), 0.018),
    ]
    f3_pts = [
        (finger_pt_on_belly(0.600, 0.256, 0.048), 0.020),
        (finger_pt_on_belly(0.594, 0.210, 0.050), 0.019),
        (finger_pt_on_belly(0.588, 0.168, 0.052), 0.017),
    ]

    fingers = []
    for fi, fpts in enumerate((thumb_pts, f1_pts, f2_pts, f3_pts)):
        fobj = make_obj_from_bm(make_tube_bmesh(fpts, segs=16, samples_per_seg=5), f"Proxy_Finger_{tag}_{fi}", col)
        fingers.append(fobj)

    return [arm_obj, palm_obj] + fingers


def build_leg_and_foot_proxies(side, col):
    """
    side = +1 for viewer-right (.L), -1 for viewer-left (.R).
    Very short chunky tapered legs + flat splayed 3-toed webbed frog feet planted on Z=0.00.
    """
    s = side
    tag = "L" if side > 0 else "R"

    leg_pts = [
        (Vector((s * 0.215, 0.015, 0.560)), (0.148, 0.145)),  # wide & deep inside pelvis for seamless blend
        (Vector((s * 0.228, 0.010, 0.395)), (0.118, 0.118)),  # plush upper thigh
        (Vector((s * 0.246, 0.002, 0.245)), (0.088, 0.088)),  # mid thigh taper
        (Vector((s * 0.264, -0.008, 0.125)), (0.064, 0.064)), # lower shin
        (Vector((s * 0.275, -0.016, 0.052)), (0.056, 0.054)), # ankle
    ]
    leg_obj = make_obj_from_bm(make_tube_bmesh(leg_pts, segs=22, samples_per_seg=5), f"Proxy_Leg_{tag}", col)

    # Foot splayed outward ~26 deg matching base-front.webp and three-view.webp
    foot_angle = s * math.radians(26.0)
    ankle_xy = Vector((s * 0.275, -0.016, 0.0))
    fwd = Vector((math.sin(foot_angle), -math.cos(foot_angle), 0.0))
    lat = Vector((math.cos(foot_angle), math.sin(foot_angle), 0.0))

    # Flat sole wedge / heel pad + rounded arch
    heel_obj = make_ellipsoid(
        f"Proxy_Heel_{tag}",
        center=ankle_xy - fwd * 0.020 + Vector((0, 0, 0.036)),
        radii=(0.086, 0.118, 0.042),
        rot_euler=(0.0, 0.0, -foot_angle),
        segs=22, rings=14, col=col,
    )

    # Broad flat webbed midfoot fan
    midfoot_obj = make_ellipsoid(
        f"Proxy_Midfoot_{tag}",
        center=ankle_xy + fwd * 0.085 + Vector((0, 0, 0.028)),
        radii=(0.112, 0.128, 0.032),
        rot_euler=(0.0, 0.0, -foot_angle),
        segs=22, rings=14, col=col,
    )

    # 3 distinct flat rounded webbed toes splayed forward
    toes = []
    toe_specs = [
        (-s * 0.068, 0.215, 0.027, -s * math.radians(16)),  # inner toe
        (0.0,        0.242, 0.029,  0.0),                   # center toe
        (s * 0.068,  0.205, 0.026,  s * math.radians(18)),  # outer toe
    ]
    for ti, (lat_off, fwd_len, rad, toe_yaw) in enumerate(toe_specs):
        ang = foot_angle + toe_yaw
        tdir = Vector((math.sin(ang), -math.cos(ang), 0.0))
        base = ankle_xy + fwd * 0.065 + lat * (lat_off * 0.72) + Vector((0, 0, 0.030))
        mid = base + tdir * (fwd_len * 0.48) - Vector((0, 0, 0.004))
        tip = base + tdir * (fwd_len * 0.85) - Vector((0, 0, 0.006))
        tpts = [
            (base, (rad * 1.15, rad * 0.90)),
            (mid,  (rad * 1.05, rad * 0.82)),
            (tip,  (rad * 0.98, rad * 0.76)),
        ]
        toes.append(make_obj_from_bm(make_tube_bmesh(tpts, segs=16, samples_per_seg=4), f"Proxy_Toe_{tag}_{ti}", col))

    # Clamp feet strictly so soles sit flat on Z = 0.00
    for fobj in [heel_obj, midfoot_obj] + toes:
        for v in fobj.data.vertices:
            if v.co.z < 0.0:
                v.co.z = 0.0
        fobj.data.update()

    return [leg_obj, heel_obj, midfoot_obj] + toes


# ---------------------------------------------------------------------------
# KDTree helpers for component-aware coloring and rigging AFTER Voxel Remesh
# ---------------------------------------------------------------------------
def build_kdtree(objs):
    verts = []
    for obj in objs:
        mw = obj.matrix_world
        for v in obj.data.vertices:
            verts.append(mw @ v.co)
    kd = KDTree(len(verts))
    for i, co in enumerate(verts):
        kd.insert(co, i)
    kd.balance()
    return kd


def min_dist(kd, co):
    return kd.find(co)[2]


# ---------------------------------------------------------------------------
# Fuse into one seamless organic Naiwa_Body + apply exact vertex colors
# ---------------------------------------------------------------------------
def build_fused_body(col):
    temp_col = make_collection("_TempProxies")
    torso = build_torso_proxy(temp_col)
    arm_l = build_arm_and_hand_proxies(+1, temp_col)
    arm_r = build_arm_and_hand_proxies(-1, temp_col)
    leg_l = build_leg_and_foot_proxies(+1, temp_col)
    leg_r = build_leg_and_foot_proxies(-1, temp_col)

    # Build KDTrees from exact pre-remesh components (so belly never bleeds onto hands!)
    kd_torso = build_kdtree([torso])
    kd_arms_l = build_kdtree(arm_l)
    kd_arms_r = build_kdtree(arm_r)
    kd_hands_l = build_kdtree(arm_l[1:])  # palm + 4 fingers
    kd_hands_r = build_kdtree(arm_r[1:])
    kd_legs_l = build_kdtree(leg_l)
    kd_legs_r = build_kdtree(leg_r)
    kd_feet_l = build_kdtree(leg_l[1:])   # heel + midfoot + 3 toes
    kd_feet_r = build_kdtree(leg_r[1:])

    all_proxies = [torso] + arm_l + arm_r + leg_l + leg_r

    # Duplicate into single object for Voxel Remesh
    bpy.ops.object.select_all(action="DESELECT")
    for obj in all_proxies:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = torso
    bpy.ops.object.join()
    body = bpy.context.active_object
    body.name = "Naiwa_Body"
    link_to_col(body, col)
    bpy.data.collections.remove(temp_col)

    # Voxel Remesh fuses shoulders, arms, legs, feet seamlessly while preserving smooth plump fingers!
    rem = body.modifiers.new("Remesh", "REMESH")
    rem.mode = "VOXEL"
    rem.voxel_size = 0.0050
    rem.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=rem.name)

    # Gentle organic smoothing so shoulders/hips melt cleanly while fingers stay plump & spike-free!
    sm = body.modifiers.new("Smooth", "SMOOTH")
    sm.factor = 0.48
    sm.iterations = 7
    bpy.ops.object.modifier_apply(modifier=sm.name)

    # Gently flatten sole vertices so feet sit squarely on Z = 0.00
    for v in body.data.vertices:
        if v.co.z < 0.002:
            v.co.z = 0.0
    body.data.update()

    # Keep mesh smooth & clean for crisp belly oval edge
    dec = body.modifiers.new("Decimate", "DECIMATE")
    dec.ratio = 0.50
    bpy.ops.object.modifier_apply(modifier=dec.name)
    set_smooth(body)

    # Compute exact per-vertex final color (milk-yellow + cream belly + olive hands/feet)
    mesh = body.data
    col_attr = mesh.color_attributes.new(name="Col_Skin", type="BYTE_COLOR", domain="POINT")
    c_yel = hex_rgba(HEX_YELLOW)
    c_bel = hex_rgba(HEX_BELLY)
    c_oli = hex_rgba(HEX_OLIVE)

    # Cache component ownership for exact armature weighting too
    vert_meta = []
    for vi, v in enumerate(mesh.vertices):
        co = v.co
        d_torso = min_dist(kd_torso, co)
        d_arm_l = min_dist(kd_arms_l, co)
        d_arm_r = min_dist(kd_arms_r, co)
        d_hand_l = min_dist(kd_hands_l, co)
        d_hand_r = min_dist(kd_hands_r, co)
        d_leg_l = min_dist(kd_legs_l, co)
        d_leg_r = min_dist(kd_legs_r, co)
        d_foot_l = min_dist(kd_feet_l, co)
        d_foot_r = min_dist(kd_feet_r, co)

        d_arm_min = min(d_arm_l, d_arm_r)
        d_leg_min = min(d_leg_l, d_leg_r)
        is_arm = (d_arm_min + 0.003) < d_torso and d_arm_min <= d_leg_min
        is_leg = (d_leg_min + 0.003) < d_torso and d_leg_min < d_arm_min

        # 1) Cream belly oval — strictly on TORSO front lower half, ZERO bleed onto arms/hands!
        w_belly = 0.0
        if not is_arm and not is_leg and co.y < -0.02:
            # Slightly narrower oval matching base-front.webp proportions
            rx_b, _, _, _ = body_profile(max(0.55, min(1.22, co.z)))
            nz = (co.z - 0.875) / 0.340
            # Slight pear egg widening toward bottom of belly
            egg_w = 1.0 - 0.14 * nz
            nx = co.x / (0.375 * egg_w)
            ell = math.sqrt(nx * nx + nz * nz)
            # Soft feather edge ~0.06
            w_belly = 1.0 - smoothstep(0.935, 1.005, ell)
            # Never creep onto the back or sides past ~72 deg
            w_front = smoothstep(-0.08, -0.22, co.y)
            w_belly *= w_front

        # 2) Olive-green hands & feet smooth organic gradient
        w_olive = 0.0
        if is_arm:
            d_hand = d_hand_l if d_arm_l <= d_arm_r else d_hand_r
            # Smooth transition across wrist (distance from palm/fingers 0.085 -> 0.015)
            w_olive = 1.0 - smoothstep(0.016, 0.095, d_hand)
        elif is_leg:
            d_foot = d_foot_l if d_leg_l <= d_leg_r else d_foot_r
            # Smooth gradient from ankle down onto flat foot & toes
            w_by_dist = 1.0 - smoothstep(0.012, 0.078, d_foot)
            w_by_z = 1.0 - smoothstep(0.032, 0.125, co.z)
            w_olive = max(w_by_dist * 0.85, w_by_z)

        # Blend: Yellow -> Belly -> Olive
        r = c_yel[0] * (1.0 - w_belly) + c_bel[0] * w_belly
        g = c_yel[1] * (1.0 - w_belly) + c_bel[1] * w_belly
        b = c_yel[2] * (1.0 - w_belly) + c_bel[2] * w_belly

        r = r * (1.0 - w_olive) + c_oli[0] * w_olive
        g = g * (1.0 - w_olive) + c_oli[1] * w_olive
        b = b * (1.0 - w_olive) + c_oli[2] * w_olive

        col_attr.data[vi].color = (r, g, b, 1.0)
        vert_meta.append((is_arm, is_leg, d_arm_l <= d_arm_r, d_leg_l <= d_leg_r, d_hand_l, d_hand_r, d_foot_l, d_foot_r, w_belly))

    # Material reading Col_Skin directly
    mat = bpy.data.materials.new("Mat_Naiwa_Skin")
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    attr = nt.nodes.new("ShaderNodeAttribute")
    attr.attribute_name = "Col_Skin"
    nt.links.new(attr.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.56
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.30
    if "Subsurface Weight" in bsdf.inputs:
        bsdf.inputs["Subsurface Weight"].default_value = 0.09
        if "Subsurface Scale" in bsdf.inputs:
            bsdf.inputs["Subsurface Scale"].default_value = 0.030
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.02
        bsdf.inputs["Coat Roughness"].default_value = 0.30

    body.data.materials.append(mat)
    print(f"[INFO] Naiwa_Body built: {len(mesh.vertices)} verts, {len(mesh.polygons)} faces")
    return body, vert_meta


# ---------------------------------------------------------------------------
# Eyes & Closed Flat Small Mouth (NO tongue, NO expression system)
# ---------------------------------------------------------------------------
def build_eyes_and_mouth(col):
    # Eye materials
    mat_iris = bpy.data.materials.new("Mat_Eye_Iris")
    mat_iris.use_nodes = True
    nt = mat_iris.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    # In eye local space, front looks along -Y; radial distance = sqrt(X^2 + Z^2)
    mx = nt.nodes.new("ShaderNodeMath"); mx.operation = "MULTIPLY"
    mz = nt.nodes.new("ShaderNodeMath"); mz.operation = "MULTIPLY"
    add = nt.nodes.new("ShaderNodeMath"); add.operation = "ADD"
    sq = nt.nodes.new("ShaderNodeMath"); sq.operation = "SQRT"
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = 0.015
    mr.inputs["From Max"].default_value = 0.062
    mr.clamp = True
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = hex_rgba(HEX_EYE_INNER)
    e1 = ramp.color_ramp.elements.new(0.62)
    e1.color = hex_rgba(HEX_EYE_GREEN)
    ramp.color_ramp.elements[2].position = 0.96
    ramp.color_ramp.elements[2].color = hex_rgba(HEX_EYE_RIM)
    nt.links.new(tc.outputs["Object"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["X"], mx.inputs[0]); nt.links.new(sep.outputs["X"], mx.inputs[1])
    nt.links.new(sep.outputs["Z"], mz.inputs[0]); nt.links.new(sep.outputs["Z"], mz.inputs[1])
    nt.links.new(mx.outputs["Value"], add.inputs[0]); nt.links.new(mz.outputs["Value"], add.inputs[1])
    nt.links.new(add.outputs["Value"], sq.inputs[0])
    nt.links.new(sq.outputs["Value"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.16
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.45
        bsdf.inputs["Coat Roughness"].default_value = 0.08

    mat_pupil = bpy.data.materials.new("Mat_Eye_Pupil")
    mat_pupil.use_nodes = True
    pb = mat_pupil.node_tree.nodes.get("Principled BSDF")
    pb.inputs["Base Color"].default_value = hex_rgba(HEX_PUPIL)
    pb.inputs["Roughness"].default_value = 0.03
    if "Coat Weight" in pb.inputs:
        pb.inputs["Coat Weight"].default_value = 1.0
        pb.inputs["Coat Roughness"].default_value = 0.02

    mat_catch = bpy.data.materials.new("Mat_Eye_Catchlight")
    mat_catch.use_nodes = True
    cb = mat_catch.node_tree.nodes.get("Principled BSDF")
    cb.inputs["Base Color"].default_value = (1.0, 1.0, 1.0, 1.0)
    cb.inputs["Roughness"].default_value = 0.05
    cb.inputs["Emission Color"].default_value = (1.0, 1.0, 1.0, 1.0)
    cb.inputs["Emission Strength"].default_value = 1.6

    mat_rim = bpy.data.materials.new("Mat_Eye_SocketRim")
    mat_rim.use_nodes = True
    rb = mat_rim.node_tree.nodes.get("Principled BSDF")
    rb.inputs["Base Color"].default_value = hex_rgba("#D6A60E")
    rb.inputs["Roughness"].default_value = 0.56

    mat_mouth = bpy.data.materials.new("Mat_Mouth_Line")
    mat_mouth.use_nodes = True
    mb = mat_mouth.node_tree.nodes.get("Principled BSDF")
    mb.inputs["Base Color"].default_value = hex_rgba(HEX_MOUTH)
    mb.inputs["Roughness"].default_value = 0.65

    eye_objs = []
    eye_z = 1.608
    for side in (-1, 1):
        tag = "R" if side < 0 else "L"
        theta = side * math.radians(29.0)
        surf = body_surface_point(eye_z, theta, offset=-0.022)
        # Eye looks straight forward (-Y) with gentle outward frog tilt
        yaw = side * math.radians(13.0)
        pitch = math.radians(2.0)
        eye_rot = Euler((pitch, 0.0, yaw), "XYZ").to_matrix().to_4x4()

        # Subtle darker soft lid ring hugging eyeball
        bm_rim = bmesh.new()
        bmesh.ops.create_uvsphere(bm_rim, u_segments=28, v_segments=16, radius=1.0)
        bmesh.ops.transform(bm_rim, matrix=Matrix.Diagonal((0.070, 0.042, 0.072, 1.0)), verts=bm_rim.verts)
        rim_obj = make_obj_from_bm(bm_rim, f"Eye_Rim_{tag}", col)
        rim_obj.location = surf + Vector((0, 0.008, 0))
        rim_obj.rotation_euler = (pitch, 0.0, yaw)
        rim_obj.data.materials.append(mat_rim)
        eye_objs.append(rim_obj)

        # Rich green iris dome (#40AF4B -> #2E7D32)
        bm_i = bmesh.new()
        bmesh.ops.create_uvsphere(bm_i, u_segments=32, v_segments=20, radius=1.0)
        bmesh.ops.transform(bm_i, matrix=Matrix.Diagonal((0.066, 0.044, 0.068, 1.0)), verts=bm_i.verts)
        iris_obj = make_obj_from_bm(bm_i, f"Eye_Iris_{tag}", col)
        iris_obj.location = surf
        iris_obj.rotation_euler = (pitch, 0.0, yaw)
        iris_obj.data.materials.append(mat_iris)
        eye_objs.append(iris_obj)

        # Large round black pupil centered in iris, looking straight ahead
        pupil_off = eye_rot @ Vector((0.0, -0.036, 0.0))
        bm_p = bmesh.new()
        bmesh.ops.create_uvsphere(bm_p, u_segments=24, v_segments=16, radius=1.0)
        bmesh.ops.transform(bm_p, matrix=Matrix.Diagonal((0.034, 0.018, 0.038, 1.0)), verts=bm_p.verts)
        pupil_obj = make_obj_from_bm(bm_p, f"Eye_Pupil_{tag}", col)
        pupil_obj.location = surf + pupil_off
        pupil_obj.rotation_euler = (pitch, 0.0, yaw)
        pupil_obj.data.materials.append(mat_pupil)
        eye_objs.append(pupil_obj)

        # Tiny crisp white specular catchlight (not an oversized glare blob!)
        cl_off = eye_rot @ Vector((-0.013, -0.050, 0.018))
        bm_c = bmesh.new()
        bmesh.ops.create_uvsphere(bm_c, u_segments=12, v_segments=8, radius=0.0055)
        catch_obj = make_obj_from_bm(bm_c, f"Eye_Catch_{tag}", col)
        catch_obj.location = surf + cl_off
        catch_obj.data.materials.append(mat_catch)
        eye_objs.append(catch_obj)

    # Small flat closed mouth line hugging the front snout (NO tongue, NO cavity!)
    mouth_pts = []
    n_pts = 15
    for k in range(n_pts):
        u = (k / (n_pts - 1)) * 2.0 - 1.0  # -1..+1
        x = u * 0.088
        # Gentle micro-smile upward curve at corners
        z = 1.495 + 0.008 * (u * u)
        rx_m, ry_f_m, _, yc_m = body_profile(z)
        ratio = max(0.0, min(0.95, abs(x) / max(rx_m, 1e-4)))
        cf = math.sqrt(max(0.02, 1.0 - ratio * ratio))
        # Hug just outside snout skin
        y = yc_m - (ry_f_m + 0.003) * cf
        rad = 0.0052 * (1.0 - 0.55 * (u * u))
        mouth_pts.append((Vector((x, y, z)), (rad, rad * 0.72)))

    mouth_obj = make_obj_from_bm(make_tube_bmesh(mouth_pts, segs=12, samples_per_seg=2), "Mouth_Line", col)
    mouth_obj.data.materials.append(mat_mouth)

    return eye_objs + [mouth_obj]


# ---------------------------------------------------------------------------
# Exact 13-Bone Armature (matching docs/mascot/README.md)
# Root/Pelvis/Belly/Spine/Head/Arm.LR/Hand.LR/Leg.LR/Foot.LR
# ---------------------------------------------------------------------------
def build_armature(col, body, vert_meta, head_attachments):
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
        if parent is not None:
            b.parent = parent
            b.use_connect = connect
        return b

    b_root = add_bone("Root", (0.0, 0.0, 0.0), (0.0, 0.0, 0.20))
    b_pelvis = add_bone("Pelvis", (0.0, 0.0, 0.36), (0.0, 0.0, 0.56), b_root)
    b_belly = add_bone("Belly", (0.0, -0.05, 0.62), (0.0, -0.34, 0.86), b_pelvis)
    b_spine = add_bone("Spine", (0.0, 0.0, 0.56), (0.0, 0.0, 1.24), b_pelvis, connect=True)
    b_head = add_bone("Head", (0.0, 0.0, 1.24), (0.0, 0.0, 1.78), b_spine, connect=True)

    for side in (-1, 1):
        s = side
        tag = "L" if side > 0 else "R"
        b_arm = add_bone(f"Arm.{tag}", (s * 0.34, 0.015, 1.11), (s * 0.388, -0.318, 0.688), b_spine)
        add_bone(f"Hand.{tag}", (s * 0.388, -0.318, 0.688), (s * 0.18, -0.43, 0.65), b_arm, connect=True)
        b_leg = add_bone(f"Leg.{tag}", (s * 0.225, 0.010, 0.40), (s * 0.275, -0.016, 0.055), b_pelvis)
        add_bone(f"Foot.{tag}", (s * 0.275, -0.016, 0.055), (s * 0.37, -0.22, 0.02), b_leg, connect=True)

    bpy.ops.object.mode_set(mode="OBJECT")

    # Component-aware clean vertex weights
    bone_names = [b.name for b in arm_data.bones]
    vgroups = {bn: body.vertex_groups.new(name=bn) for bn in bone_names}

    for vi, v in enumerate(body.data.vertices):
        co = v.co
        is_arm, is_leg, is_left_arm, is_left_leg, d_hl, d_hr, d_fl, d_fr, w_belly = vert_meta[vi]
        if is_arm:
            tag = "L" if is_left_arm else "R"
            d_hand = d_hl if is_left_arm else d_hr
            wh = 1.0 - smoothstep(0.015, 0.095, d_hand)
            if wh > 0.01:
                vgroups[f"Hand.{tag}"].add([vi], wh, "REPLACE")
            if 1.0 - wh > 0.01:
                vgroups[f"Arm.{tag}"].add([vi], 1.0 - wh, "REPLACE")
        elif is_leg:
            tag = "L" if is_left_leg else "R"
            d_foot = d_fl if is_left_leg else d_fr
            wf = 1.0 - smoothstep(0.015, 0.080, d_foot)
            if wf > 0.01:
                vgroups[f"Foot.{tag}"].add([vi], wf, "REPLACE")
            if 1.0 - wf > 0.01:
                vgroups[f"Leg.{tag}"].add([vi], 1.0 - wf, "REPLACE")
        else:
            # Torso: Pelvis -> Belly -> Spine -> Head
            if co.z >= 1.24:
                wh = smoothstep(1.18, 1.38, co.z)
                vgroups["Head"].add([vi], wh, "REPLACE")
                if 1.0 - wh > 0.01:
                    vgroups["Spine"].add([vi], 1.0 - wh, "REPLACE")
            elif w_belly > 0.05:
                vgroups["Belly"].add([vi], w_belly * 0.85, "REPLACE")
                vgroups["Spine"].add([vi], 1.0 - w_belly * 0.85, "REPLACE")
            elif co.z < 0.56:
                ws = smoothstep(0.38, 0.62, co.z)
                vgroups["Spine"].add([vi], ws, "REPLACE")
                if 1.0 - ws > 0.01:
                    vgroups["Pelvis"].add([vi], 1.0 - ws, "REPLACE")
            else:
                vgroups["Spine"].add([vi], 1.0, "REPLACE")

    body.parent = rig
    mod = body.modifiers.new("Armature", "ARMATURE")
    mod.object = rig

    # Parent eyes & mouth solidly to Head bone
    for obj in head_attachments:
        mw = obj.matrix_world.copy()
        obj.parent = rig
        obj.parent_type = "BONE"
        obj.parent_bone = "Head"
        obj.matrix_world = mw

    print(f"[INFO] Armature Naiwa_Rig built: {len(bone_names)} bones -> {bone_names}")
    return rig


# ---------------------------------------------------------------------------
# Studio Lighting & Cameras
# ---------------------------------------------------------------------------
def setup_studio(scene, col):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = SAMPLES
    scene.cycles.use_denoising = True
    try:
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_x = RES
    scene.render.resolution_y = RES
    scene.render.resolution_percentage = 100

    # Standard view transform calibrated to cheerful milk-yellow #F5C518 & warm cream #FFF3D6 (zero blowout!)
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.04
    scene.view_settings.gamma = 1.0

    # Soft studio ambient world
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (1.0, 0.985, 0.955, 1.0)
    bg.inputs["Strength"].default_value = 0.36

    def add_area(name, loc, target, energy, size, color):
        ld = bpy.data.lights.new(name, type="AREA")
        ld.energy = energy
        ld.size = size
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        link_to_col(lo, col)
        lo.location = Vector(loc)
        direction = Vector(target) - lo.location
        lo.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        return lo

    target = (0.0, -0.05, 0.92)
    # Calibrated 3-point soft studio lighting (no white clipping on belly!)
    add_area("KeyLight", (-2.6, -3.8, 2.7), target, 98.0, 2.8, (1.0, 0.98, 0.94))
    add_area("FillLight", (3.2, -2.6, 1.4), target, 58.0, 3.6, (0.98, 0.99, 1.0))
    add_area("SideFillLight", (3.8, 0.8, 1.8), target, 46.0, 3.2, (1.0, 0.99, 0.96))
    add_area("RimLight", (0.8, 3.0, 2.8), target, 72.0, 2.4, (1.0, 0.96, 0.88))

    def add_cam(name, loc, look_at, lens=85.0):
        cd = bpy.data.cameras.new(name)
        cd.lens = lens
        cd.sensor_width = 36.0
        co = bpy.data.objects.new(name, cd)
        link_to_col(co, col)
        co.location = Vector(loc)
        direction = Vector(look_at) - co.location
        co.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        return co

    cam_front = add_cam("Cam_Front", (0.0, -5.2, 0.90), (0.0, 0.0, 0.90), lens=85.0)
    # Side camera from +X looking toward -X shows character facing LEFT (matching three-view.webp!)
    cam_side = add_cam("Cam_Side", (5.2, 0.0, 0.90), (0.0, 0.0, 0.90), lens=85.0)
    scene.camera = cam_front
    return cam_front, cam_side


def render_cam(scene, cam, out_path):
    scene.camera = cam
    scene.render.filepath = out_path
    bpy.ops.render.render(write_still=True)
    print(f"[RENDERED] {out_path}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main():
    clear_scene()
    scene = bpy.context.scene
    col_base = make_collection("Naiwa_Base")
    col_rig = make_collection("Naiwa_Rig")
    col_studio = make_collection("Studio")

    body, vert_meta = build_fused_body(col_base)
    head_attachments = build_eyes_and_mouth(col_base)
    build_armature(col_rig, body, vert_meta, head_attachments)
    cam_front, cam_side = setup_studio(scene, col_studio)

    # Save compressed .blend file (remove any .blend1 backup if created)
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH, compress=True)
    b1 = BLEND_PATH + "1"
    if os.path.exists(b1):
        os.remove(b1)
    print(f"[SAVED] {BLEND_PATH} ({os.path.getsize(BLEND_PATH)} B)")

    out_dir = EXTRA_OUT_DIR if EXTRA_OUT_DIR else os.path.join(SCRIPT_DIR, "_renders")
    os.makedirs(out_dir, exist_ok=True)
    render_cam(scene, cam_front, os.path.join(out_dir, "mascot-v2-base-front.png"))
    render_cam(scene, cam_side, os.path.join(out_dir, "mascot-v2-base-side.png"))


if __name__ == "__main__":
    main()
