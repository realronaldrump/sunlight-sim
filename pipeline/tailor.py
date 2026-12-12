"""Generate editable, separately cut ski garments and pack one skin for the web.
Run via npm run data:skier. Measurements are in the game's metre-scale bind pose.
"""

import bpy
from mathutils import Vector
from math import pi, cos, sin, exp
from pathlib import Path
import gzip
import json

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/characters"
src = json.loads((RAW / "anchors.json").read_text())
bones = src["bones"]
ids = {b["name"]: i for i, b in enumerate(bones)}
anchors = {b["name"]: Vector(b["position"]) for b in bones}
widths = dict(
    position=3,
    normal=3,
    color=3,
    uv=2,
    skinWeight=4,
    skinIndex=4,
    jacket=1,
    roughness=1,
    skin=1,
)
out = dict(src, index=[], **{k: [] for k in widths})
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.name = "Sunlight | Alpine kit"
scene.unit_settings.system = "METRIC"
parts = bpy.data.collections.new("Tailored shell and ski pants")
scene.collection.children.link(parts)
arm = bpy.data.armatures.new("Sunlight skeleton")
rig = bpy.data.objects.new("Ski rig", arm)
scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
rig.select_set(True)
bpy.ops.object.mode_set(mode="EDIT")


def xyz(v):
    return Vector((v[0], -v[2], v[1]))


for b in bones:
    bone = arm.edit_bones.new(b["name"])
    bone.head = xyz(b["position"])
    child = next((c for c in bones if c["parent"] == b["name"]), None)
    bone.tail = xyz(child["position"]) if child else bone.head + Vector((0, 0, 0.035))
    if b["parent"] in arm.edit_bones:
        bone.parent = arm.edit_bones[b["parent"]]
bpy.ops.object.mode_set(mode="OBJECT")
rig.select_set(False)
rig.hide_set(True)
swatches = {}


def piece(name, positions, faces, coords, bindings, tint):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([xyz(v) for v in positions], [], faces)
    mesh.update()
    mesh.polygons.foreach_set("use_smooth", [True] * len(faces))
    layer = mesh.uv_layers.new()
    for loop in mesh.loops:
        u, v = coords[loop.vertex_index]
        layer.data[loop.index].uv = (u, 1 - v)
    obj = bpy.data.objects.new(name, mesh)
    parts.objects.link(obj)
    if tint not in swatches:
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = (*tint, 1)
        mat.roughness = 0.81
        swatches[tint] = mat
    mesh.materials.append(swatches[tint])
    groups = {}
    for i, binding in enumerate(bindings):
        for joint, weight in binding.items():
            if weight <= 0:
                continue
            if joint not in groups:
                groups[joint] = obj.vertex_groups.new(name=joint)
            groups[joint].add([i], weight, "REPLACE")
    obj.modifiers.new("Articulation", "ARMATURE").object = rig
    return mesh


def smooth(t):
    t = min(1, max(0, t))
    return t * t * (3 - 2 * t)


def blend(a, b, k):
    t = smooth(k)
    return {a: 1 - t, b: t}


# Remove the unseen body and unused split vertices. Keep the original face UV islands.
remap = {}
face_sets = {True: [], False: []}
for i in src["index"]:
    if i not in remap:
        remap[i] = len(remap)
        for key, n in widths.items():
            data = src[key][i * n : i * n + n]
            if key == "uv" and not src["skin"][i]:
                data = [0.001, 0.001]
            out[key].extend(data)
    out["index"].append(remap[i])
for i in range(0, len(out["index"]), 3):
    tri = out["index"][i : i + 3]
    face_sets[any(out["skin"][v] for v in tri)].append(tri)
for face, tris in face_sets.items():
    order = dict.fromkeys(v for tri in tris for v in tri)
    lookup = {v: i for i, v in enumerate(order)}
    bind = [
        {
            bones[out["skinIndex"][v * 4 + j]]["name"]: out["skinWeight"][v * 4 + j]
            for j in range(4)
            if out["skinWeight"][v * 4 + j] > 0
        }
        for v in order
    ]
    piece(
        "Face" if face else "Gloves and neck liner",
        [out["position"][3 * i : 3 * i + 3] for i in order],
        [tuple(lookup[j] for j in t) for t in tris],
        [out["uv"][2 * i : 2 * i + 2] for i in order],
        bind,
        (0.56, 0.31, 0.19) if face else (0.02, 0.023, 0.028),
    )


def loft(name, rows, n, uv_box, jacket, shade, rough=0.81, power=0.88, ripple=0.0):
    """Loft elliptical pattern sections. Share normals across the back UV seam."""
    verts, uv, weights, faces, colors = [], [], [], [], []
    axis = None
    for i, (c, rx, rz, binding, depth) in enumerate(rows):
        tangent = (
            rows[min(i + 1, len(rows) - 1)][0] - rows[max(0, i - 1)][0]
        ).normalized()
        if axis is None:
            axis = Vector((1, 0, 0))
        across = tangent.cross(axis).normalized()
        axis = across.cross(tangent).normalized()
        for j in range(n):
            u = j / n
            t = 2 * pi * u + (pi / 2 if tangent.y < 0 else -pi / 2)

            def shape(x):
                return (1 if x >= 0 else -1) * abs(x) ** power

            a = shape(cos(t))
            b = shape(sin(t))
            fold = (
                sin(2 * t + 0.57 * i)
                + 0.5 * sin(t * 5 - 0.43 * i)
                + 0.2 * sin(t * 9 + 0.21 * i)
            )
            v = (
                c
                + axis * (a * (rx + fold * depth))
                + across * (b * (rz + depth * fold))
            )
            v += tangent * (ripple * depth * sin(3 * t + i * 0.45))
            if name == "Storm shell":
                # Short at the fly, lower at the rear. Bring the collar up off the shoulders.
                v.y += (0.039 * max(0, b) - 0.016 * max(0, -b)) * max(0, 1 - i / 5)
            verts.append(v)
            weights.append(binding)
            colors.append(shade * (1 + min(0.09, depth * 16) * fold * 0.49))
            x, y, w, h = uv_box
            uv.append((x + u * w, y + (i / (len(rows) - 1)) * h))
            if i:
                k = (i - 1) * n
                q = (j + 1) % n
                faces.append((k + j, k + q, k + n + q, k + n + j))
    # Turned-under ends. Keep front and cuff edges rounded, close the underside.
    faces += [tuple(reversed(range(n))), tuple(range(len(verts) - n, len(verts)))]
    mesh = piece(
        name,
        verts,
        faces,
        uv,
        weights,
        (0.65, 0.072, 0.023) if jacket else (0.041, 0.059, 0.083),
    )
    mesh.calc_loop_triangles()
    local = {}
    for tri in mesh.loop_triangles:
        seam = any(v % n == n - 1 for v in tri.vertices)
        for v in tri.vertices:
            dup = seam and v % n == 0
            if (v, dup) not in local:
                local[v, dup] = len(out["jacket"])
                out["position"].extend(round(f, 5) for f in verts[v])
                no = mesh.vertices[v].normal
                out["normal"].extend(round(f, 5) for f in (no.x, no.z, -no.y))
                out["uv"].extend(
                    [round(uv[v][0] + uv_box[2] * dup, 6), round(uv[v][1], 6)]
                )
                out["skin"].append(0)
                out["jacket"].append(int(jacket))
                out["roughness"].append(rough)
                out["color"].extend(
                    round(colors[v] * x, 4)
                    for x in ((1, 1, 1) if jacket else (0.044, 0.059, 0.081))
                )
                pairs = [(ids[b], w) for b, w in weights[v].items() if w > 0]
                assert (
                    1 <= len(pairs) <= 4 and abs(sum(w for _, w in pairs) - 1) < 0.0001
                )
                pairs.extend([(0, 0.0)] * (4 - len(pairs)))
                out["skinIndex"].extend(b for b, _ in pairs)
                out["skinWeight"].extend(round(w, 6) for _, w in pairs)
            out["index"].append(local[v, dup])


def core(y):
    if y < 1.075:
        return blend("pelvis", "spine_01", (y - 0.98) / 0.095)
    if y < 1.14:
        return blend("spine_01", "spine_02", (y - 1.075) / 0.065)
    return blend("spine_02", "spine_03", (y - 1.14) / 0.085)


def body(name, sections, uv, dye=True, shade=0.91, n=44):
    rows = [(Vector((0, y, z)), rx, rz, core(y), d) for y, rx, rz, z, d in sections]
    loft(name, rows, n, uv, dye, shade, power=0.86, ripple=1.8)


body(
    "Insulated seat",
    [
        (0.832, 0.123, 0.072, 0.012, 0),
        (0.858, 0.164, 0.105, 0.021, 0),
        (0.918, 0.19, 0.124, 0.011, 0.002),
        (0.99, 0.185, 0.113, 0.015, 0),
        (1.047, 0.137, 0.09, 0.013, 0),
    ],
    (0.018, 0.92, 0.23, 0.06),
    False,
    1,
    28,
)
body(
    "Storm shell",
    [
        (0.964, 0.191, 0.138, 0.008, 0),
        (0.972, 0.212, 0.152, 0.008, 0.001),
        (0.980, 0.214, 0.151, 0.008, 0.002),
        (0.987, 0.212, 0.15, 0.011, 0.003),
        (0.999, 0.221, 0.149, 0.013, 0.004),
        (1.018, 0.221, 0.15, 0.012, 0.006),
        (1.044, 0.213, 0.144, 0.014, 0.005),
        (1.065, 0.209, 0.141, 0.013, 0.004),
        (1.084, 0.213, 0.14, 0.011, 0.006),
        (1.113, 0.205, 0.138, 0.011, 0.003),
        (1.16, 0.2, 0.136, 0.012, 0.003),
        (1.214, 0.204, 0.139, 0.012, 0.002),
        (1.248, 0.21, 0.14, 0.009, 0.002),
        (1.278, 0.22, 0.141, 0.008, 0.002),
        (1.316, 0.225, 0.143, 0.004, 0.002),
        (1.35, 0.228, 0.142, 0.002, 0.003),
        (1.38, 0.23, 0.136, 0, 0.001),
        (1.415, 0.234, 0.125, -0.004, 0.002),
        (1.448, 0.212, 0.11, -0.006, 0.001),
        (1.468, 0.171, 0.097, -0.011, 0),
        (1.481, 0.128, 0.092, -0.013, 0),
        (1.484, 0.085, 0.078, -0.013, 0),
    ],
    (0.018, 0.018, 0.584, 0.39),
)
body(
    "Folded hood",
    [
        (1.284, 0.049, 0.026, 0.135, 0),
        (1.302, 0.097, 0.037, 0.136, 0.004),
        (1.331, 0.125, 0.041, 0.138, 0.006),
        (1.365, 0.142, 0.046, 0.136, 0.004),
        (1.40, 0.148, 0.044, 0.12, 0.004),
        (1.438, 0.158, 0.059, 0.108, 0.004),
        (1.456, 0.15, 0.05, 0.096, 0.003),
        (1.466, 0.119, 0.043, 0.089, 0.001),
        (1.473, 0.082, 0.027, 0.074, 0),
    ],
    (0.27, 0.92, 0.33, 0.066),
    True,
    0.78,
    30,
)

for side, sign, k in [("l", -1, 0), ("r", 1, 1)]:
    upper, lower, palm = [key + "_" + side for key in ("upperarm", "lowerarm", "hand")]
    a, b, c = [anchors[key] for key in (upper, lower, palm)]

    # An articulated elbow with a gathered bellows and a separately rebound storm cuff.
    def limb(t):
        return a.lerp(b, t) if t <= 1 else b.lerp(c, t - 1)

    rows = []
    for t, r, d in [
        (-0.27, 0.032, 0),
        (-0.22, 0.064, 0),
        (-0.11, 0.082, 0.001),
        (-0.02, 0.092, 0.001),
        (0.10, 0.094, 0.002),
        (0.31, 0.089, 0.002),
        (0.48, 0.084, 0.003),
        (0.61, 0.081, 0.002),
        (0.76, 0.078, 0.004),
        (0.83, 0.075, 0.003),
        (0.91, 0.081, 0.004),
        (0.98, 0.078, 0.003),
        (1.06, 0.078, 0.003),
        (1.15, 0.074, 0.005),
        (1.23, 0.077, 0.003),
        (1.43, 0.073, 0.003),
        (1.58, 0.071, 0.004),
        (1.70, 0.066, 0.003),
        (1.76, 0.07, 0.004),
        (1.82, 0.065, 0.003),
        (1.86, 0.058, 0.001),
        (1.92, 0.058, 0),
        (1.96, 0.056, 0),
        (1.98, 0.04, 0),
    ]:
        bind = {upper: 1} if t < 0.25 else blend(upper, lower, (t - 0.78) / 0.43)
        rows.append((limb(t), r * 0.94, r, bind, d))
    loft(
        "Articulated sleeve " + side,
        rows,
        24,
        (0.018 + k * 0.302, 0.426, 0.278, 0.202),
        True,
        0.91,
        ripple=1.8,
    )
    loft(
        "Gauntlet " + side,
        [
            (limb(t), r, r, {lower: 1}, 0)
            for t, r in [
                (1.84, 0.058),
                (1.855, 0.062),
                (1.904, 0.062),
                (1.916, 0.057),
                (1.98, 0.048),
                (2.04, 0.04),
            ]
        ],
        18,
        (0.001, 0.001, 0, 0),
        False,
        0.58,
        0.54,
    )

    thigh, shin, foot = [key + "_" + side for key in ("thigh", "calf", "foot")]
    a, b, c = [anchors[key] for key in (thigh, shin, foot)]
    rows = []
    for t, r, d in [
        (-0.12, 0.077, 0),
        (0, 0.093, 0),
        (0.115, 0.101, 0.002),
        (0.24, 0.101, 0.003),
        (0.38, 0.096, 0.002),
        (0.5, 0.092, 0.004),
        (0.64, 0.088, 0.005),
        (0.76, 0.085, 0.004),
        (0.83, 0.083, 0.003),
        (0.92, 0.087, 0.004),
        (0.99, 0.088, 0.003),
        (1.074, 0.084, 0.004),
        (1.14, 0.085, 0.005),
        (1.28, 0.087, 0.003),
        (1.37, 0.087, 0.004),
        (1.45, 0.085, 0.005),
        (1.51, 0.082, 0.006),
        (1.56, 0.085, 0.004),
        (1.63, 0.083, 0.004),
        (1.67, 0.084, 0.002),
        (1.71, 0.089, 0.002),
        (1.76, 0.088, 0.001),
        (1.77, 0.071, 0),
    ]:
        bind = (
            blend("pelvis", thigh, (t + 0.15) / 0.33)
            if t < 0.18
            else blend(thigh, shin, (t - 0.79) / 0.42)
        )
        if t > 1.58:
            bind = blend(shin, foot, (t - 1.58) / 0.26)
        rows.append((limb(t), r, r * (1.18 - 0.13 * min(1, t)), bind, d))
    # Liner reaches the ankle under the shell when the shin folds over the boot.
    rows.extend(
        [
            (limb(1.82), 0.063, 0.065, blend(shin, foot, 0.85), 0.001),
            (limb(1.94), 0.048, 0.054, {foot: 1}, 0),
        ]
    )
    loft(
        "Ski pants " + side,
        rows,
        24,
        (0.018 + k * 0.302, 0.65, 0.278, 0.245),
        False,
        1.05,
        0.86,
        ripple=2.2,
    )

# Make the editable source useful on its own, including its original weights and pattern sections.
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type == "VIEW_3D":
            space = area.spaces.active
            space.overlay.show_overlays = False
            space.shading.color_type = "MATERIAL"
            space.region_3d.view_location = (0, 0, 0.93)
            space.region_3d.view_distance = 3.25
            space.region_3d.view_rotation = Vector((0.43, -1, -0.18)).to_track_quat(
                "-Z", "Y"
            )
scene["Notes"] = (
    "Garment patterns and skin. Materials in this file are fit swatches. The game adds the fabric atlas, face, equipment and personal colors."
)
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(filepath=str(RAW / "Sunlight-Kit.blend"), compress=True)
out["panels"] = [o.name for o in parts.objects]
for key, n in widths.items():
    assert len(out[key]) == n * len(out["jacket"])
payload = gzip.compress(
    json.dumps(out, separators=(",", ":"), allow_nan=False).encode(), mtime=0
)
(ROOT / "client/public/models/skier-human.json.gz").write_bytes(payload)
print(
    "Winter kit",
    len(out["jacket"]),
    "vertices",
    len(out["index"]) // 3,
    "triangles",
    len(payload),
    "bytes",
)
