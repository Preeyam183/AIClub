"""Preserve the per-face atlas UVs of COLMAP 4.0.1 when exporting a GLB."""

import sys
from pathlib import Path

import numpy as np

FACE_LAYOUT = np.dtype([
    ("vertex_count", "u1"), ("vertices", "<i4", (3,)),
    ("uv_count", "u1"), ("uv", "<f4", (3, 2)),
])
MAX_EXPORT_FACES = 125_000
MAX_TEXTURE_SIDE = 2048


def read_mesh(path: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    # The pinned COLMAP mesh_texturer emits this fixed binary layout. Blender's
    # PLY importer does not map these per-face lists to a loop UV attribute.
    with path.open("rb") as file:
        if (file.readline(), file.readline()) != (b"ply\n", b"format binary_little_endian 1.0\n"):
            raise ValueError("Expected a binary COLMAP PLY.")
        expected_texture = b"comment TextureFile texture.png\n"
        if file.readline(1024) != expected_texture:
            raise ValueError("The textured mesh is missing its atlas reference.")

        vertex_header = file.readline(1024).split()
        if vertex_header[:2] != [b"element", b"vertex"] or len(vertex_header) != 3:
            raise ValueError("Expected a vertex count.")
        vertex_count = int(vertex_header[2])
        for axis in (b"x", b"y", b"z"):
            if file.readline(1024) != b"property float " + axis + b"\n":
                raise ValueError("Unexpected vertex format.")

        face_header = file.readline(1024).split()
        if face_header[:2] != [b"element", b"face"] or len(face_header) != 3:
            raise ValueError("Expected a triangle count.")
        face_count = int(face_header[2])
        if not 0 < face_count <= MAX_EXPORT_FACES or not 3 <= vertex_count <= MAX_EXPORT_FACES * 3:
            raise ValueError("The mesh is empty or too complex to export.")
        for expected_line in (
            b"property list uchar int vertex_indices\n",
            b"property list uchar float texcoord\n",
            b"end_header\n",
        ):
            if file.readline(1024) != expected_line:
                raise ValueError("Expected per-triangle texture coordinates.")

        vertices = np.fromfile(file, dtype="<f4", count=vertex_count * 3).reshape(vertex_count, 3)
        triangles = np.fromfile(file, dtype=FACE_LAYOUT, count=face_count)
        if len(triangles) != face_count or file.read(1):
            raise ValueError("Unexpected size for the textured PLY.")

    if not np.all(triangles["vertex_count"] == 3) or not np.all(triangles["uv_count"] == 6):
        raise ValueError("Expected three vertices and three UVs per face.")
    faces, uvs = triangles["vertices"], triangles["uv"]
    if (np.min(faces) < 0 or np.max(faces) >= vertex_count
            or not np.isfinite(vertices).all() or not np.isfinite(uvs).all()):
        raise ValueError("Invalid vertices or texture coordinates.")

    # COLMAP uses three zero UVs for faces that receive no texture.
    corners = vertices[faces]
    area = np.linalg.norm(np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1)
    visible = np.any(uvs != 0, axis=(1, 2)) & (area > 0)
    if not np.any(visible):
        raise ValueError("No textured triangles were reconstructed.")
    used, remapped = np.unique(faces[visible], return_inverse=True)
    return vertices[used], remapped.reshape(-1, 3), uvs[visible]


def export(textured: Path, output: Path, up: tuple[float, float, float]) -> None:
    import bpy
    from mathutils import Vector

    vertices, faces, uvs = read_mesh(textured / "mesh.ply")
    # Establish a consistent up direction without asserting metric scale.
    rotation = np.asarray(Vector(up).rotation_difference(Vector((0, 0, 1))).to_matrix())
    vertices = vertices @ rotation.T
    vertices -= (vertices.min(axis=0) + vertices.max(axis=0)) / 2

    bpy.ops.wm.read_factory_settings(use_empty=True)
    mesh = bpy.data.meshes.new("Captured room")
    mesh.from_pydata(vertices.tolist(), [], faces.tolist())
    mesh.uv_layers.new(name="Room atlas").uv.foreach_set("vector", uvs.reshape(-1))
    room = bpy.data.objects.new("Captured room", mesh)
    bpy.context.collection.objects.link(room)

    atlas = bpy.data.images.load(str(textured / "texture.png"), check_existing=False)
    longest = max(atlas.size)
    if longest > MAX_TEXTURE_SIDE:
        atlas.scale(*(max(1, round(side * MAX_TEXTURE_SIDE / longest)) for side in atlas.size))

    material = bpy.data.materials.new("Captured appearance")
    material.use_nodes = True
    nodes = material.node_tree.nodes
    nodes.clear()
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = atlas
    # The texture already contains the lighting from the capture.
    emission = nodes.new("ShaderNodeEmission")
    surface = nodes.new("ShaderNodeOutputMaterial")
    material.node_tree.links.new(texture.outputs["Color"], emission.inputs["Color"])
    material.node_tree.links.new(emission.outputs["Emission"], surface.inputs["Surface"])
    mesh.materials.append(material)

    status = bpy.ops.export_scene.gltf(
        filepath=str(output), export_format="GLB", export_image_format="JPEG",
        export_jpeg_quality=88, export_yup=True, export_animations=False,
    )
    if "FINISHED" not in status:
        raise RuntimeError("Blender did not finish the GLB export.")


if __name__ == "__main__":
    mesh_dir, destination, x, y, z = sys.argv[sys.argv.index("--") + 1:]
    export(Path(mesh_dir), Path(destination), (float(x), float(y), float(z)))
