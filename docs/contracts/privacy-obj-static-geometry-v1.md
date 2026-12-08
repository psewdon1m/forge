# Verified OBJ geometry from Metadata Cleaner

This profile accepts self-contained UTF-8 Wavefront OBJ polygon geometry in Safe and Uncompromising. Cleaner writes a new GLB and uses the existing verified static GLB artifact profile. Verified Saver requires an artifact policy allowing GLB. Nested ZIP rebuilds use the same adapter and allocate a neutral GLB member name.

- Positions use finite binary32 values. The writer retains their numeric coordinates without inferring units or rotating axes. GLB uses glTF conventions. OBJ has no intrinsic unit in this profile.
- Face corners support position indices and optional independent UV and normal indices. All corners of a face must have the same attribute layout. Positive and negative references must resolve to existing rows. Face corners with a different UV or normal remain separate. Supported 2D UVs convert to the glTF vertical origin. Authored normals are normalized and smoothing is accepted when those normals define the face. Faces without authored normals require smoothing off.
- Simple planar polygons use deterministic triangulation with the input winding. Convex faces use a fan and concave faces use ear clipping. Near-degenerate, self-intersecting and nonplanar faces stop verification. Contiguous object and group boundaries remain as neutral mesh segments. Source names, comments, unused coordinates and source bytes are excluded. The output uses one neutral matte material.
- Standalone OBJ with material or texture dependencies stops verification. The parser also stops on includes, render commands, continued statements, points, lines, curves and unsupported vertex extensions. Its budgets cover input bytes, row length, vertex records, face corners, mesh segments, geometry work and binary output.
- The independent GLB verifier reopens the new artifact, verifies structural bounds and canonical geometry hashes, and rejects foreign bytes. Verified Saver also checks the receipt and exact bytes before publication. A failed OBJ blocks the batch signal. The public table describes losses and uses neutral labels.

## Materials inside a verified ZIP

The ZIP adapter resolves `mtllib`, `usemtl` and `map_Kd` against validated members of the same archive level. Relative references may move between folders within that level. Resolution uses exact case and supports double-quoted names with spaces. Absolute and remote paths, encoded paths, parent escapes and references to another nested container stop verification. Archive entry checks govern all resolved resources, including encryption, size limits and restrictions on links. The reader consumes bytes from the ZIP snapshot.

An accepted material uses an opaque diffuse color, with an optional diffuse texture. Supported material properties include RGB `Kd`, opaque `d` or `Tr`, `illum 1` or `illum 2` without nonzero ambient, specular or emissive values, and `map_Kd` with optional explicit clamp. The adapter uses a matte, nonmetallic glTF material and preserves the selected diffuse factors and decoded texture pixels. Appearance can vary with renderer and lighting. Other material effects, shading options, image profiles or transparent textures stop verification. Eligible PNG and JPEG textures are rebuilt as opaque PNG. The per-scene pixel limit applies together with a ZIP-wide budget for these OBJ textures.

Used libraries and diffuse textures are folded into verified GLB children. Shared textures are deduplicated inside each GLB, and the consumed archive members have no separate publication. Other independently supported members keep their usual verified outputs. An unbound library or failed dependency makes Safe partial and blocks Uncompromising. Partial Safe results remain private and suppress publication. Comments, paths, material names, unused definitions and original texture metadata remain outside the new GLB and public Data.

[Wavefront OBJ appendix](https://paulbourke.org/dataformats/obj/obj_spec.pdf) · [Khronos glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)

[Alias/Wavefront MTL documentation](https://github.com/Alhadis/language-wavefront/blob/master/docs/mtl-spec.rst)
