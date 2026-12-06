"""Santa and the elf, modelled in Blender from code, exported as GLB for the site.

    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
        --python art/build_figures.py -- <out-dir> [--preview <png-dir>]

Bodies are skin-modifier skeletons under subdivision (one smooth piece from boots to collar),
fur is subdivided and pushed out with procedural noise, and hats, moustaches and brows are
tapered NURBS curves. Material names (coat, fur, skin, ...) are what the site's renderer keys on.
"""

import math
import os
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else "site/assets")
PREVIEW = os.path.abspath(argv[argv.index("--preview") + 1]) if "--preview" in argv else None
os.makedirs(OUT, exist_ok=True)


# ---------------------------------------------------------------------------------------------
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, color, rough=0.6, sheen=0.0, coat=0.0, metal=0.0):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes.get("Principled BSDF")
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if "Sheen Weight" in b.inputs:
        b.inputs["Sheen Weight"].default_value = sheen
    if "Coat Weight" in b.inputs:
        b.inputs["Coat Weight"].default_value = coat
    return m


def srgb(h):
    """'#a3201c' -> linear RGB."""
    h = h.lstrip("#")
    c = [int(h[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


def link(obj, mat=None, parent=None):
    bpy.context.collection.objects.link(obj) if obj.name not in bpy.context.collection.objects else None
    if mat:
        obj.data.materials.clear()
        obj.data.materials.append(mat)
    if parent:
        obj.parent = parent
    for p in getattr(obj.data, "polygons", []):
        p.use_smooth = True
    return obj


def subsurf(obj, levels=2):
    m = obj.modifiers.new("subsurf", "SUBSURF")
    m.levels = levels
    m.render_levels = levels
    return m


def displace(obj, strength, size, kind="CLOUDS", name="tex"):
    t = bpy.data.textures.new(f"{obj.name}-{name}", type=kind)
    if kind == "CLOUDS":
        t.noise_scale = size
        t.noise_depth = 2
    else:
        t.noise_scale = size
        t.distance_metric = "DISTANCE"
    m = obj.modifiers.new("displace", "DISPLACE")
    m.texture = t
    m.strength = strength
    m.mid_level = 0.5
    return m


def skin_body(name, verts, edges, radii, mat, levels=2):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, edges, [])
    obj = bpy.data.objects.new(name, me)
    link(obj, mat)
    mod = obj.modifiers.new("skin", "SKIN")
    mod.use_smooth_shade = True
    sv = me.skin_vertices[0].data
    for i, r in enumerate(radii):
        sv[i].radius = r if isinstance(r, tuple) else (r, r)
    sv[0].use_root = True
    subsurf(obj, levels)
    return obj


def sphere(name, loc, scale, mat, seg=48, rings=32):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=rings, location=loc)
    o = bpy.context.active_object
    o.name = name
    o.scale = scale
    link(o, mat)
    return o


def torus(name, loc, major, minor, mat, rot=(0, 0, 0), scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=64, minor_segments=20, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    o.scale = scale
    link(o, mat)
    return o


def box(name, loc, size, mat, bevel=0.02, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    o.scale = (size[0] / 2, size[1] / 2, size[2] / 2)
    bpy.ops.object.transform_apply(scale=True)
    b = o.modifiers.new("bevel", "BEVEL")
    b.width = bevel
    b.segments = 3
    link(o, mat)
    for p in o.data.polygons:
        p.use_smooth = False
    return o


def tube(name, pts, radii, depth, mat, order=3, res=24):
    """Tapered NURBS tube through pts; radii scale the bevel at each point."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = depth
    cu.bevel_resolution = 6
    cu.resolution_u = res
    cu.use_fill_caps = True
    sp = cu.splines.new("NURBS")
    sp.points.add(len(pts) - 1)
    for p, xyz, r in zip(sp.points, pts, radii):
        p.co = (*xyz, 1)
        p.radius = r
    sp.order_u = min(order, len(pts))
    sp.use_endpoint_u = True
    o = bpy.data.objects.new(name, cu)
    bpy.context.collection.objects.link(o)
    cu.materials.append(mat)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.convert(target="MESH")
    o = bpy.context.active_object
    for p in o.data.polygons:
        p.use_smooth = True
    o.select_set(False)
    return o


def wrap(obj, target, offset):
    """Hug the target's surface (belts and trims sit on the coat, not in the air)."""
    m = obj.modifiers.new("wrap", "SHRINKWRAP")
    m.target = target
    m.wrap_method = "NEAREST_SURFACEPOINT"
    m.wrap_mode = "OUTSIDE_SURFACE"
    m.offset = offset
    return m


def keep_verts(obj, keep):
    """Delete vertices where keep(co) is False (in object space, before modifiers)."""
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    gone = [v for v in bm.verts if not keep(v.co)]
    bmesh.ops.delete(bm, geom=gone, context="VERTS")
    bm.to_mesh(obj.data)
    bm.free()


def join(name, objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
    # apply every modifier so the export is exactly what we see
    for o in objs:
        bpy.context.view_layer.objects.active = o
        for m in list(o.modifiers):
            bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    o = bpy.context.active_object
    o.name = name
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    return o


# ---------------------------------------------------------------------------------------------
def palette():
    return {
        "coat": material("coat", srgb("#a3171a"), rough=0.62, sheen=0.8),
        "fur": material("fur", srgb("#f4f0e8"), rough=0.95, sheen=0.6),
        "skin": material("skin", srgb("#eab89d"), rough=0.5, sheen=0.2),
        "cheek": material("cheek", srgb("#e0907e"), rough=0.5),
        "nose": material("nose", srgb("#d97a6c"), rough=0.4),
        "eye": material("eye", srgb("#120e0c"), rough=0.08, coat=1.0),
        "leather": material("leather", srgb("#1a1310"), rough=0.32, coat=0.6),
        "brass": material("brass", srgb("#d4ad63"), rough=0.25, metal=1.0),
        "mitten": material("mitten", srgb("#21452f"), rough=0.75, sheen=0.7),
        "book": material("book", srgb("#1f4430"), rough=0.4, coat=0.4),
        "paper": material("paper", srgb("#f1e8d4"), rough=0.9),
        "tunic": material("tunic", srgb("#2c6a49"), rough=0.68, sheen=0.7),
        "hat": material("hat", srgb("#a3171a"), rough=0.62, sheen=0.8),
        "stripe": material("stripe", srgb("#a3171a"), rough=0.6, sheen=0.6),
    }


def build_santa(M):
    parts = []
    # one-piece body: pelvis, belly, chest, collar, arms reaching forward to hold the ledger, legs
    V = [
        (0, 0, 0.62),  # 0 pelvis
        (0, 0.02, 1.15),  # 1 belly
        (0, 0, 1.72),  # 2 chest
        (0, 0, 2.18),  # 3 neck
        (0.78, 0, 1.98),  # 4 shoulder L
        (1.12, 0.34, 1.5),  # 5 elbow L
        (0.66, 0.92, 1.22),  # 6 wrist L
        (-0.78, 0, 1.98),  # 7 shoulder R
        (-1.12, 0.34, 1.5),  # 8 elbow R
        (-0.66, 0.92, 1.22),  # 9 wrist R
        (0.46, 0.02, 0.36),  # 10 hip L
        (0.5, 0.06, 0.12),  # 11 knee L
        (-0.46, 0.02, 0.36),  # 12 hip R
        (-0.5, 0.06, 0.12),  # 13 knee R
    ]
    E = [(0, 1), (1, 2), (2, 3), (2, 4), (4, 5), (5, 6), (2, 7), (7, 8), (8, 9), (0, 10), (10, 11), (0, 12), (12, 13)]
    R = [(0.95, 0.86), (1.18, 1.08), (0.98, 0.86), (0.36, 0.34), 0.36, 0.3, 0.24, 0.36, 0.3, 0.24, 0.42, 0.36, 0.42, 0.36]
    body = skin_body("coat", V, E, R, M["coat"], levels=2)
    parts.append(body)

    # fur: hem, cuffs, collar, a placket down the front; subdivided then fluffed
    def fluffy(o, s=0.03, size=0.07, lv=2):
        subsurf(o, lv)
        displace(o, s, size)
        return o

    parts.append(fluffy(torus("hem", (0, 0.02, 0.42), 0.94, 0.16, M["fur"], scale=(1, 0.93, 1))))
    for x in (0.7, -0.7):
        parts.append(fluffy(torus(f"cuff{x}", (x, 0.86, 1.25), 0.25, 0.1, M["fur"], rot=(math.radians(68), 0, math.radians(32 if x > 0 else -32)))))
    parts.append(fluffy(torus("collar", (0, 0.02, 2.2), 0.46, 0.15, M["fur"], rot=(math.radians(8), 0, 0))))
    plk = tube("placket", [(0, 0.9, 0.5), (0, 1.1, 0.95), (0, 1.0, 1.5), (0, 0.7, 1.95)], [1, 1, 1, 0.9], 0.1, M["fur"])
    wrap(plk, body, 0.06)
    parts.append(fluffy(plk, 0.025, 0.06, 1))

    # belt and buckle
    belt = torus("belt", (0, 0.02, 1.06), 1.4, 0.1, M["leather"], scale=(1, 1, 0.9))
    wrap(belt, body, 0.05)
    parts.append(belt)
    for name, loc, size in [
        ("bk-top", (0, 1.1, 1.18), (0.4, 0.05, 0.06)),
        ("bk-bot", (0, 1.1, 0.94), (0.4, 0.05, 0.06)),
        ("bk-l", (0.17, 1.1, 1.06), (0.06, 0.05, 0.3)),
        ("bk-r", (-0.17, 1.1, 1.06), (0.06, 0.05, 0.3)),
    ]:
        parts.append(box(name, loc, size, M["brass"], 0.015))

    # boots peeking out under the hem
    for x in (0.5, -0.5):
        boot = skin_body(f"boot{x}", [(x, 0.0, 0.12), (x, 0.32, 0.1)], [(0, 1)], [0.3, 0.24], M["leather"])
        parts.append(boot)

    # mittens and the ledger they hold
    for x in (0.5, -0.5):
        m = sphere(f"mitt{x}", (x, 1.12, 1.16), (0.22, 0.26, 0.2), M["mitten"], 32, 24)
        subsurf(m, 1)
        parts.append(m)
    tilt = (math.radians(-28), 0, 0)
    parts.append(box("cover", (0, 1.3, 1.06), (0.96, 0.66, 0.06), M["book"], 0.02, rot=tilt))
    parts.append(box("pages", (0, 1.31, 1.1), (0.9, 0.6, 0.07), M["paper"], 0.01, rot=tilt))
    parts.append(box("spine", (0, 1.3, 1.06), (0.05, 0.66, 0.1), M["book"], 0.01, rot=tilt))
    parts.append(box("clasp", (0.48, 1.33, 1.09), (0.05, 0.1, 0.09), M["brass"], 0.01, rot=tilt))

    # head
    head_c = Vector((0, 0.08, 2.72))
    head = sphere("head", head_c, (0.6, 0.57, 0.62), M["skin"], 64, 48)
    subsurf(head, 1)
    parts.append(head)
    for x in (0.3, -0.3):
        parts.append(sphere(f"cheek{x}", (x, 0.55, 2.66), (0.16, 0.1, 0.13), M["cheek"]))
    parts.append(sphere("nose", (0, 0.62, 2.69), (0.14, 0.13, 0.13), M["nose"]))
    # eyes: smiling arcs of dark bead under heavy white brows
    for x in (0.2, -0.2):
        parts.append(sphere(f"eye{x}", (x, 0.61, 2.83), (0.065, 0.05, 0.075), M["eye"], 32, 16))
        brow = tube(f"brow{x}", [(x * 0.45, 0.57, 2.98), (x * 1.0, 0.56, 3.04), (x * 1.6, 0.46, 2.96)], [0.7, 1, 0.5], 0.07, M["fur"])
        parts.append(fluffy(brow, 0.02, 0.04, 1))
    # spectacles
    for x in (0.2, -0.2):
        parts.append(torus(f"lens{x}", (x, 0.67, 2.83), 0.13, 0.014, M["brass"], rot=(math.radians(90), 0, 0)))
    parts.append(tube("bridge", [(0.08, 0.69, 2.85), (0, 0.71, 2.87), (-0.08, 0.69, 2.85)], [1, 1, 1], 0.012, M["brass"]))

    # beard: the front-lower part of a big ellipsoid, falling to a soft point, curled with noise
    beard = sphere("beard", (0, 0.24, 2.6), (0.66, 0.52, 0.78), M["fur"], 64, 48)
    keep_verts(beard, lambda c: c.y > -0.35 and c.z < 0.08)
    subsurf(beard, 2)
    displace(beard, 0.09, 0.09)
    displace(beard, 0.03, 0.03, name="fine")
    parts.append(beard)
    # moustache: two swept, tapering curls
    for s in (1, -1):
        mo = tube(f"moustache{s}", [(0.02 * s, 0.66, 2.6), (0.22 * s, 0.66, 2.54), (0.42 * s, 0.56, 2.58), (0.54 * s, 0.42, 2.7)], [1, 0.9, 0.6, 0.25], 0.1, M["fur"])
        parts.append(fluffy(mo, 0.025, 0.05, 1))

    # hat: a velvet cone that flops over to one side, fur band, pompom
    hat = tube(
        "hat",
        [(0, 0.02, 3.08), (0, -0.02, 3.5), (-0.1, -0.1, 3.86), (-0.5, -0.06, 3.98), (-0.82, 0.04, 3.7), (-0.9, 0.08, 3.5)],
        [1.0, 0.82, 0.55, 0.32, 0.16, 0.08],
        0.6,
        M["coat"],
        order=4,
    )
    parts.append(hat)
    parts.append(fluffy(torus("band", (0, 0.04, 3.1), 0.6, 0.16, M["fur"], rot=(math.radians(-8), 0, 0)), 0.04, 0.07))
    pom = sphere("pom", (-0.92, 0.1, 3.44), (0.19, 0.19, 0.19), M["fur"], 32, 24)
    subsurf(pom, 2)
    displace(pom, 0.06, 0.05)
    parts.append(pom)
    return join("santa", parts)


def build_elf(M):
    parts = []
    V = [(0, 0, 0.42), (0, 0.02, 0.72), (0, 0, 0.98), (0.3, 0, 0.92), (0.42, 0.16, 0.66), (-0.3, 0, 0.92), (-0.42, 0.16, 0.66), (0.15, 0, 0.3), (0.16, 0.02, 0.08), (-0.15, 0, 0.3), (-0.16, 0.02, 0.08)]
    E = [(0, 1), (1, 2), (2, 3), (3, 4), (2, 5), (5, 6), (0, 7), (7, 8), (0, 9), (9, 10)]
    R = [(0.4, 0.36), (0.44, 0.4), (0.32, 0.3), 0.12, 0.1, 0.12, 0.1, 0.12, 0.1, 0.12, 0.1]
    parts.append(skin_body("tunic", V, E, R, M["tunic"]))
    # pointed collar
    for i in range(8):
        a = i / 8 * math.tau
        petal = sphere(f"petal{i}", (math.sin(a) * 0.27, math.cos(a) * 0.27, 0.99), (0.13, 0.13, 0.045), M["stripe"], 24, 12)
        petal.rotation_euler = (-math.cos(a) * 0.5, math.sin(a) * 0.5, -a)
        parts.append(petal)
    parts.append(torus("belt", (0, 0.02, 0.58), 0.41, 0.045, M["leather"], scale=(1, 0.93, 1)))
    parts.append(box("buckle", (0, 0.42, 0.58), (0.12, 0.04, 0.1), M["brass"], 0.01))
    # curled shoes
    for s in (1, -1):
        parts.append(tube(f"shoe{s}", [(0.16 * s, -0.02, 0.06), (0.17 * s, 0.16, 0.05), (0.18 * s, 0.32, 0.12), (0.16 * s, 0.3, 0.22)], [1, 0.85, 0.45, 0.2], 0.1, M["leather"]))
    for s in (1, -1):
        parts.append(sphere(f"hand{s}", (0.42 * s, 0.2, 0.6), (0.09, 0.09, 0.09), M["skin"], 24, 16))
    # head, ears, face
    hc = (0, 0.02, 1.27)
    head = sphere("head", hc, (0.31, 0.3, 0.31), M["skin"], 48, 32)
    subsurf(head, 1)
    parts.append(head)
    for s in (1, -1):
        parts.append(tube(f"ear{s}", [(0.27 * s, 0, 1.28), (0.42 * s, -0.03, 1.38), (0.58 * s, -0.08, 1.56)], [1, 0.6, 0.08], 0.09, M["skin"]))
        parts.append(sphere(f"eye{s}", (0.1 * s, 0.28, 1.32), (0.04, 0.03, 0.05), M["eye"], 24, 16))
        parts.append(sphere(f"cheek{s}", (0.17 * s, 0.24, 1.22), (0.07, 0.04, 0.05), M["cheek"], 24, 16))
    parts.append(sphere("nose", (0, 0.31, 1.26), (0.05, 0.05, 0.05), M["nose"], 24, 16))
    parts.append(tube("smile", [(0.075, 0.3, 1.175), (0.0, 0.325, 1.15), (-0.075, 0.3, 1.175)], [0.6, 1, 0.6], 0.016, M["eye"]))
    # long floppy hat with a bell
    hat = tube("hat", [(0, 0, 1.44), (0.02, -0.04, 1.8), (0.14, -0.1, 2.12), (0.42, -0.06, 2.18), (0.56, 0.04, 1.96)], [1, 0.75, 0.42, 0.18, 0.06], 0.32, M["hat"], order=4)
    parts.append(hat)
    band = torus("band", (0, 0.01, 1.45), 0.31, 0.07, M["fur"], rot=(math.radians(-6), 0, 0))
    subsurf(band, 1)
    displace(band, 0.025, 0.04)
    parts.append(band)
    parts.append(sphere("bell", (0.57, 0.05, 1.9), (0.08, 0.08, 0.08), M["brass"], 24, 16))
    return join("elf", parts)


def export(obj, path, max_tris):
    # the figures are small on screen: collapse to a triangle budget so the page stays fast
    tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    if tris > max_tris:
        dec = obj.modifiers.new("budget", "DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = max_tris / tris
        dec.use_collapse_triangulate = True
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=7,
    )


def preview(obj, path, dist=8.0, height=2.0):
    scene = bpy.context.scene
    for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            scene.render.engine = eng
            break
        except TypeError:
            continue
    scene.render.resolution_x = 900
    scene.render.resolution_y = 1100
    scene.render.film_transparent = False
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.02, 0.03, 0.07, 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.6
    scene.world = world
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    bpy.context.collection.objects.link(cam)
    cam.location = (dist * 0.35, dist, height + 0.6)
    target = Vector((0, 0, height))
    cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.lens = 50
    scene.camera = cam
    for loc, e, col in [((-4, 5, 7), 900, (1, 0.86, 0.7)), ((5, -4, 5), 600, (0.7, 0.8, 1)), ((3, 6, 1), 200, (1, 1, 1))]:
        ld = bpy.data.lights.new("l", "AREA")
        ld.energy = e
        ld.size = 4
        ld.color = col
        lo = bpy.data.objects.new("l", ld)
        lo.location = loc
        lo.rotation_euler = (Vector((0, 0, height)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        bpy.context.collection.objects.link(lo)
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------------------------------------
reset()
M = palette()
santa = build_santa(M)
export(santa, os.path.join(OUT, "santa.glb"), 70_000)
if PREVIEW:
    preview(santa, os.path.join(PREVIEW, "santa.png"), dist=8.5, height=2.0)

reset()
M = palette()
elf = build_elf(M)
export(elf, os.path.join(OUT, "elf.glb"), 22_000)
if PREVIEW:
    preview(elf, os.path.join(PREVIEW, "elf.png"), dist=4.2, height=1.0)
print("built", OUT)
