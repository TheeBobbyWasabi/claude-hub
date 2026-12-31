"""Splits a STEP or 3MF file into one STL per part, for the 3D view. Run by hub.py through tools/cad.sh.
split3d.py <file> <folder> : prints the STL names it wrote, one per line."""
import re
import struct
import sys
from pathlib import Path

MOST = 40  # more parts than this are kept together as one
src, out = Path(sys.argv[1]), Path(sys.argv[2])


def from_step():
    from build123d import Location, export_stl, import_step
    whole, found = import_step(str(src)), []

    def walk(s, name, at):  # a part's position is relative to the group it is in
        name = (s.label or "").strip() or name
        if getattr(s, "children", ()):
            for c in s.children:
                walk(c, name, at * s.location)
        else:
            found.extend((name, x.moved(at)) for x in (s.solids() or [s]))
    walk(whole, src.stem, Location())
    box = lambda shapes: [f([getattr(getattr(x.bounding_box(), e), a) for x in shapes]) for e, f in (("min", min), ("max", max)) for a in "XYZ"]
    if any(abs(a - b) > .1 for a, b in zip(box([x for _, x in found]), box([whole]))):
        found = [(src.stem, x) for x in whole.solids()]  # positions did not add up: keep them right, lose the names
    if len(found) > MOST:
        found = [(src.stem, whole)]
    return [(n, lambda p, s=s: export_stl(s, str(p), tolerance=.05, angular_tolerance=.2)) for n, s in found]


def from_3mf():
    import lib3mf
    from lib3mf import Lib3MF
    lib = Lib3MF.Wrapper(str(Path(lib3mf.__file__).parent / "lib3mf"))
    model = lib.CreateModel()
    model.QueryReader("3mf").ReadFromFile(str(src))
    scale = {"MicroMeter": .001, "MilliMeter": 1, "CentiMeter": 10, "Inch": 25.4, "Foot": 304.8, "Meter": 1000}[
        Lib3MF.ModelUnit(model.GetUnit()).name]

    def move(t, p):
        return tuple(sum(p[r] * t.Fields[r][c] for r in range(3)) + t.Fields[3][c] for c in range(3))

    def triangles(o, steps):
        if o.IsMeshObject():
            m = model.GetMeshObjectByID(o.GetResourceID())
            pts = []
            for v in m.GetVertices():
                p = tuple(v.Coordinates)
                for t in steps:
                    p = move(t, p)
                pts.append(tuple(x * scale for x in p))
            return [[pts[i] for i in t.Indices] for t in m.GetTriangleIndices()]
        tris, c = [], model.GetComponentsObjectByID(o.GetResourceID())
        for i in range(c.GetComponentCount()):
            k = c.GetComponent(i)
            tris += triangles(k.GetObjectResource(), ([k.GetTransform()] if k.HasTransform() else []) + steps)
        return tris

    def write(tris):
        def save(p):
            with open(p, "wb") as f:
                f.write(b"\0" * 80 + struct.pack("<I", len(tris)))
                for a, b, c in tris:
                    u, v = [b[i] - a[i] for i in range(3)], [c[i] - a[i] for i in range(3)]
                    n = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
                    d = sum(x * x for x in n) ** .5 or 1
                    f.write(struct.pack("<12fH", *(x / d for x in n), *a, *b, *c, 0))
        return save
    found, items = [], model.GetBuildItems()
    while items.MoveNext():
        it = items.GetCurrent()
        o = it.GetObjectResource()
        t = triangles(o, [it.GetObjectTransform()] if it.HasObjectTransform() else [])
        if t:
            found.append((o.GetName().strip() or src.stem, t))
    if len(found) > MOST:
        found = [(src.stem, [x for _, t in found for x in t])]
    return [(n, write(t)) for n, t in found]


parts = from_3mf() if src.suffix.lower() == ".3mf" else from_step()
if not parts:
    sys.exit("no parts found")
clean = [re.sub(r"[^\w .()+-]", "_", re.sub(r"\.(stl|step|stp|3mf)$|[,:;]", "", n, flags=re.I)).strip(" .-+")[:70].lstrip("(") or "part" for n, _ in parts]
used = {}
for name, (_, save) in zip(clean, parts):
    used[name] = used.get(name, 0) + 1
    if clean.count(name) > 1:
        name = f"{name} {used[name]}"
    tmp = out / f".{name}.tmp"
    save(tmp)
    tmp.replace(out / f"{name}.stl")
    print(f"{name}.stl")
