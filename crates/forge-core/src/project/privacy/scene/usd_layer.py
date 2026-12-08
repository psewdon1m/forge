"""Project a single USD layer onto the static polygon data accepted by Core."""

import json
import math
import os
import sys

os.environ["PXR_WORK_THREAD_LIMIT"] = "1"
os.environ.setdefault("PATH", os.path.join(os.environ["SystemRoot"], "System32") if os.name == "nt" else os.defpath)

from pxr import Sdf, Usd, UsdGeom


class Unsupported(ValueError):
    pass


class Limit(ValueError):
    pass


def require(condition):
    if not condition:
        raise Unsupported()


PRIM_METADATA = {"assetInfo", "comment", "customData", "displayName", "documentation", "kind"}
LAYER_METADATA = {"comment", "customLayerData", "documentation", "defaultPrim", "metersPerUnit", "upAxis",
                  "startTimeCode", "endTimeCode", "timeCodesPerSecond", "framesPerSecond"}
ATTRIBUTE_FIELDS = {"typeName", "custom", "variability", "default", "interpolation", "documentation",
                    "displayGroup", "displayName", "customData", "comment"}
TYPES = Sdf.ValueTypeNames
GEOMETRY = {
    "points": (TYPES.Point3fArray,),
    "faceVertexCounts": (TYPES.IntArray,),
    "faceVertexIndices": (TYPES.IntArray,),
    "normals": (TYPES.Normal3fArray,),
    "primvars:normals": (TYPES.Normal3fArray, TYPES.Float3Array),
    "primvars:normals:indices": (TYPES.IntArray,),
    "primvars:st": (TYPES.TexCoord2fArray, TYPES.Float2Array),
    "primvars:st:indices": (TYPES.IntArray,),
    "holeIndices": (TYPES.IntArray,),
    "extent": (TYPES.Float3Array,),
    "orientation": (TYPES.Token,),
    "subdivisionScheme": (TYPES.Token,),
    "doubleSided": (TYPES.Bool,),
}
XFORM = {"xformOpOrder": (TYPES.TokenArray,), "visibility": (TYPES.Token,), "purpose": (TYPES.Token,)}
TRANSFORM_TYPES = {
    "transform": (TYPES.Matrix4d,),
    "translate": (TYPES.Double3, TYPES.Float3, TYPES.Half3),
    "scale": (TYPES.Double3, TYPES.Float3, TYPES.Half3),
    "orient": (TYPES.Quatd, TYPES.Quatf, TYPES.Quath),
    **{op: (TYPES.Double3, TYPES.Float3, TYPES.Half3)
       for op in ("rotateXYZ", "rotateXZY", "rotateYXZ", "rotateYZX", "rotateZXY", "rotateZYX")},
    **{op: (TYPES.Double, TYPES.Float, TYPES.Half) for op in ("rotateX", "rotateY", "rotateZ")},
}
INTERPOLATED = {"normals", "primvars:normals", "primvars:st"}
EXPORTER_LABELS = {"userProperties:blender:object_name", "userProperties:blender:data_name"}
MAX_NODES = 256
MAX_ARRAYS = 1_200_000


class Projection:
    def __init__(self):
        self.stage = Usd.Stage.CreateInMemory()
        self.nodes = []
        self.array_items = 0

    def copy_prim(self, source, parent, depth):
        if depth > 64 or len(self.nodes) >= MAX_NODES:
            raise Limit()
        kind = source.typeName
        keys = set(source.ListInfoKeys())
        require(source.specifier == Sdf.SpecifierDef and kind in ("Xform", "Scope", "Mesh"))
        require(keys <= PRIM_METADATA | {"specifier", "typeName", "active", "instanceable"})
        require(source.active and not source.instanceable)
        index = len(self.nodes)
        parent_path = self.nodes[parent]["prim"].GetPath() if parent is not None else Sdf.Path.absoluteRootPath
        prim = self.stage.DefinePrim(parent_path.AppendChild(f"node_{index}"), kind)
        record = {"prim": prim, "parent": parent, "ops": set()}
        self.nodes.append(record)
        for attribute in source.properties:
            name = attribute.name
            require(isinstance(attribute, Sdf.AttributeSpec))
            fields = set(attribute.ListInfoKeys())
            if name in EXPORTER_LABELS:
                require(attribute.custom and attribute.typeName == TYPES.String and fields <= ATTRIBUTE_FIELDS)
                continue
            expected = XFORM.get(name) if kind != "Scope" else None
            if name in ("visibility", "purpose"):
                expected = XFORM[name]
            if kind == "Mesh" and name in GEOMETRY:
                expected = GEOMETRY[name]
            if kind != "Scope" and name.startswith("xformOp:"):
                expected = TRANSFORM_TYPES.get(name.split(":")[1])
                record["ops"].add(name)
            require(expected and attribute.typeName in expected)
            require(fields <= ATTRIBUTE_FIELDS and "default" in fields)
            require("interpolation" not in fields or name in INTERPOLATED)
            value = attribute.default
            require(value is not None and not isinstance(value, Sdf.ValueBlock))
            if attribute.typeName.isArray:
                self.array_items += len(value)
                if self.array_items > MAX_ARRAYS:
                    raise Limit()
            result = prim.CreateAttribute(name, attribute.typeName, custom=False)
            require(result.Set(value))
            if "interpolation" in fields:
                require(result.SetMetadata("interpolation", attribute.GetInfo("interpolation")))
        for child in source.nameChildren:
            self.copy_prim(child, index, depth + 1)

    def read(self, layer):
        root = layer.pseudoRoot
        require(set(root.ListInfoKeys()) <= LAYER_METADATA and not layer.subLayerPaths)
        for field in ("metersPerUnit", "upAxis"):
            if root.HasInfo(field):
                require(self.stage.SetMetadata(field, root.GetInfo(field)))
        if layer.defaultPrim:
            require(layer.defaultPrim in layer.rootPrims)
        for prim in layer.rootPrims:
            self.copy_prim(prim, None, 1)
        return {
            "up": UsdGeom.GetStageUpAxis(self.stage),
            "scale": UsdGeom.GetStageMetersPerUnit(self.stage),
            "nodes": [read_node(**node) for node in self.nodes],
        }


def authored(prim, name):
    attribute = prim.GetAttribute(name)
    return bool(attribute and attribute.HasAuthoredValueOpinion())


def channel(prim, name, interpolation, indices_name=None):
    require(not indices_name or not authored(prim, indices_name) or authored(prim, name))
    if not authored(prim, name):
        return None
    attribute = prim.GetAttribute(name)
    indices = list(prim.GetAttribute(indices_name).Get()) if indices_name and authored(prim, indices_name) else None
    return {"values": [list(value) for value in attribute.Get()], "indices": indices,
            "interpolation": attribute.GetMetadata("interpolation") or interpolation}


def mesh_data(prim):
    mesh = UsdGeom.Mesh(prim)
    require(mesh.GetSubdivisionSchemeAttr().Get() == "none" and not mesh.GetHoleIndicesAttr().Get())
    orientation = mesh.GetOrientationAttr().Get()
    require(orientation in ("rightHanded", "leftHanded"))
    positions = mesh.GetPointsAttr().Get()
    faces = mesh.GetFaceVertexCountsAttr().Get()
    corners = mesh.GetFaceVertexIndicesAttr().Get()
    require(positions and faces and corners)
    if authored(prim, "extent"):
        extent = mesh.GetExtentAttr().Get()
        require(len(extent) == 2 and all(math.isfinite(value) for point in extent for value in point))
        for point in positions:
            require(all(low <= value <= high for low, value, high in zip(extent[0], point, extent[1])))
    normals = channel(prim, "primvars:normals", "constant", "primvars:normals:indices")
    if normals is None:
        normals = channel(prim, "normals", mesh.GetNormalsInterpolation())
    return {"positions": [list(point) for point in positions], "faces": list(faces), "corners": list(corners),
            "normals": normals, "uv": channel(prim, "primvars:st", "constant", "primvars:st:indices"),
            "reverse": orientation == "leftHanded", "doubleSided": mesh.GetDoubleSidedAttr().Get()}


def read_node(prim, parent, ops):
    imageable = UsdGeom.Imageable(prim)
    require(imageable.GetVisibilityAttr().Get() == "inherited" and imageable.GetPurposeAttr().Get() == "default")
    transform = UsdGeom.Xformable(prim)
    matrix = None
    if transform:
        order = transform.GetXformOpOrderAttr().Get() or []
        ordered = transform.GetOrderedXformOps()
        reset = transform.GetResetXformStack()
        # GetOrderedXformOps may skip an invalid authored operation with a warning.
        require(len(ordered) + int(reset) == len(order))
        require({str(op.GetAttr().GetName()) for op in ordered} == ops)
        require(not reset or order[0] == "!resetXformStack!")
        require(len(set(order)) == len(order))
        if ordered:
            matrix = [value for row in transform.GetLocalTransformation() for value in row]
        if reset:
            parent = None
    return {"parent": parent, "matrix": matrix,
            "mesh": mesh_data(prim) if prim.GetTypeName() == "Mesh" else None}


try:
    # Sdf reads the one staged layer. Usd evaluates only the new anonymous layer.
    source = Sdf.Layer.FindOrOpen(sys.argv[1])
    require(source is not None)
    result = Projection().read(source)
    json.dump(result, sys.stdout, separators=(",", ":"), allow_nan=False)
except Limit:
    sys.stdout.write("null")
