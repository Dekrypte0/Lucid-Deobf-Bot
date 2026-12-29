"""
Generates roblox_api.luau for the offline sandbox (envlog.luau) from two
public sources:

  * Roblox's API dump (MaximumADHD/Roblox-Client-Tracker Full-API-Dump.json):
    enums, class hierarchy, member kinds, property value types, class tags
    (NotCreatable / Service), member tags (ReadOnly / NotScriptable),
    method return types and event parameter names.
  * rbx-dom's reflection database (rojo-rbx/rbx-dom database.msgpack): the
    default value of every property of every creatable class, as Studio's
    Instance.new produces it, and each property's script access
    (ReadWrite / Read / None).

Both are read strictly as data. The output keeps the original `enums` and
`classes` strings (older runtimes only read those) and adds:

  creatable   classes Instance.new accepts
  services    service classes (game:GetService)
  readonly    "Class:Prop,Prop;..." properties scripts may read but not assign
  defaults    "Class\\31Prop\\30code\\31Prop\\30code...\\29Class..." default values
              (see DEFAULT CODES below), only script-visible properties
  returns     "Class:Method=Type,...;" method return types
  evparams    "Class:Event=a/b,...;" event parameter names

DEFAULT CODES (decoded by envlog.luau, CHAIN.apiDefault):
  B1 / B0          bool
  N<num>           number (float32 values are stored already rounded)
  S<str>           string / Content
  E<Enum>.<value>  EnumItem
  2<x>,<y>         Vector2
  3<x>,<y>,<z>     Vector3
  u<s>,<o>         UDim
  U<xs>,<xo>,<ys>,<yo>  UDim2
  C<r>,<g>,<b>     Color3 (0..1)
  F<12 numbers>    CFrame (position, then the rotation matrix row by row)
  R<min>,<max>     NumberRange
  K<number>        BrickColor

Usage:
  python gen_roblox.py                      # download both sources
  python gen_roblox.py DUMP.json DB.msgpack # local copies
"""
import json
import os
import re
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DUMP_URL = "https://raw.githubusercontent.com/MaximumADHD/Roblox-Client-Tracker/roblox/Full-API-Dump.json"
DB_URL = "https://raw.githubusercontent.com/rojo-rbx/rbx-dom/master/rbx_reflection_database/database.msgpack"
OUTPUTS = [os.path.join(HERE, "roblox_api.luau"),
           os.path.join(HERE, "compat", "luraph_v15_1", "runtime", "roblox_api.luau")]

NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
# engine bookkeeping that scripts cannot observe or that has no faithful offline value
SKIP_TYPES = {"UniqueId", "BinaryString", "Attributes", "SecurityCapabilities", "Tags", "SharedString",
              "NetAssetRef", "MaterialColors", "AssetContentMap", "Ref", "OptionalCFrame",
              "NumberSequence", "ColorSequence", "Font", "PhysicalProperties", "Faces", "Axes", "Ray",
              "Rect", "Vector3int16", "Vector2int16", "Region3", "Region3int16", "SmoothGrid"}

SEP_CLASS, SEP_PROP, SEP_KV = "\x1d", "\x1f", "\x1e"


def load(path_or_url, binary=False):
    if os.path.exists(path_or_url):
        with open(path_or_url, "rb") as f:
            return f.read()
    with urllib.request.urlopen(path_or_url) as r:
        return r.read()


def num(x):
    if isinstance(x, bool):
        x = int(x)
    if isinstance(x, int) or float(x).is_integer() and abs(x) < 2 ** 53:
        return str(int(x))
    return repr(float(x))


def encode(value, enum_name):
    """(typed rbx-dom value, property enum type) -> default code, or None."""
    if not isinstance(value, dict) or len(value) != 1:
        return None
    t, v = next(iter(value.items()))
    if t in SKIP_TYPES:
        return None
    if t == "Bool":
        return "B1" if v else "B0"
    if t in ("Float32", "Float64", "Int32", "Int64"):
        if isinstance(v, float) and (v != v or v in (float("inf"), float("-inf"))):
            return None
        return "N" + num(v)
    if t in ("String", "Content", "ContentId"):
        if isinstance(v, dict):
            v = v.get("Uri") or v.get("uri") or ""
            if not isinstance(v, str):
                return None
        if not isinstance(v, str):
            return None
        return "S" + v
    if t == "Enum":
        if not enum_name or not isinstance(v, int):
            return None
        return "E%s.%d" % (enum_name, v)
    if t == "Vector2":
        return "2" + ",".join(num(c) for c in v)
    if t == "Vector3":
        return "3" + ",".join(num(c) for c in v)
    if t == "UDim":
        return "u%s,%s" % (num(v[0]), num(v[1]))
    if t == "UDim2":
        return "U%s,%s,%s,%s" % (num(v[0][0]), num(v[0][1]), num(v[1][0]), num(v[1][1]))
    if t == "Color3":
        return "C" + ",".join(num(c) for c in v)
    if t == "Color3uint8":
        return "C" + ",".join(num(c / 255) for c in v)
    if t == "CFrame":
        pos = v.get("position") if isinstance(v, dict) else None
        rot = v.get("orientation") if isinstance(v, dict) else None
        if pos is None or rot is None:
            return None
        return "F" + ",".join(num(c) for c in list(pos) + [x for row in rot for x in row])
    if t == "NumberRange":
        return "R%s,%s" % (num(v[0]), num(v[1]))
    if t == "BrickColor":
        return "K" + num(v)
    return None


def main():
    import msgpack
    dump_src = sys.argv[1] if len(sys.argv) > 1 else DUMP_URL
    db_src = sys.argv[2] if len(sys.argv) > 2 else DB_URL
    dump = json.loads(load(dump_src).decode("utf-8"))
    db = msgpack.unpackb(load(db_src), raw=False, strict_map_key=False)
    db_classes = db[1]

    enums = []
    for e in dump["Enums"]:
        items = ",".join("%s=%d" % (i["Name"], i["Value"]) for i in e["Items"])
        enums.append("%s:%s" % (e["Name"], items))

    classes, creatable, services, readonly, returns, evparams = [], [], [], [], [], []
    for c in dump["Classes"]:
        kinds = {"Function": [], "Event": [], "Property": [], "Callback": []}
        ro, rets, evs = [], [], []
        for m in c.get("Members", []):
            if not NAME_RE.match(m["Name"]):
                continue
            name = m["Name"]
            tags = m.get("Tags") or []
            if m["MemberType"] == "Property":
                vt = (m.get("ValueType") or {}).get("Name", "")
                entry = name + (":" + vt if re.match(r"^[A-Za-z0-9_]+$", vt) else "")
                if "ReadOnly" in tags:
                    ro.append(name)
                kinds["Property"].append(entry)
            else:
                kinds.setdefault(m["MemberType"], []).append(name)
            if m["MemberType"] == "Function":
                rt = (m.get("ReturnType") or {})
                rn = rt.get("Name") if isinstance(rt, dict) else None
                if isinstance(rn, str) and NAME_RE.match(rn):
                    rets.append("%s=%s" % (name, rn))
            if m["MemberType"] == "Event":
                ps = [p.get("Name", "") for p in m.get("Parameters") or []]
                if all(NAME_RE.match(p) for p in ps):
                    evs.append("%s=%s" % (name, "/".join(ps)))
        sup = c.get("Superclass", "")
        classes.append("%s<%s|%s|%s|%s" % (
            c["Name"], sup if sup != "<<<ROOT>>>" else "",
            ",".join(kinds["Function"]), ",".join(kinds["Event"]),
            ",".join(kinds["Property"] + kinds["Callback"])))
        ctags = c.get("Tags") or []
        if "Service" in ctags:
            services.append(c["Name"])
        elif "NotCreatable" not in ctags:
            creatable.append(c["Name"])
        if ro:
            readonly.append("%s:%s" % (c["Name"], ",".join(ro)))
        if rets:
            returns.append("%s:%s" % (c["Name"], ",".join(rets)))
        if evs:
            evparams.append("%s:%s" % (c["Name"], ",".join(evs)))

    # rbx-dom: per-property scriptability and enum type, then per-class defaults
    def prop_info(cls, prop):
        guard = 0
        while cls and guard < 64:
            guard += 1
            rec = db_classes.get(cls)
            if not rec:
                return None
            props = rec[3] if len(rec) > 3 else {}
            if prop in props:
                return props[prop]
            cls = rec[2] if len(rec) > 2 else None
        return None

    defaults = []
    n_values = 0
    for cname in creatable:
        rec = db_classes.get(cname)
        if not rec or len(rec) < 5 or not rec[4]:
            continue
        parts = []
        for prop, value in sorted(rec[4].items()):
            if not NAME_RE.match(prop) or prop in ("Name", "Parent", "ClassName"):
                continue
            pi = prop_info(cname, prop)
            if not pi:
                continue
            access = pi[1] if len(pi) > 1 else "None"
            if access not in ("ReadWrite", "Read"):
                continue
            dtype = pi[2] if len(pi) > 2 else None
            enum_name = dtype.get("Enum") if isinstance(dtype, dict) else None
            code = encode(value, enum_name)
            if code is None or any(ch in code for ch in (SEP_CLASS, SEP_PROP, SEP_KV)):
                continue
            parts.append(prop + SEP_KV + code)
            n_values += 1
        if parts:
            defaults.append(cname + SEP_PROP + SEP_PROP.join(parts))

    def lua_str(s):
        out = []
        for ch in s:
            o = ord(ch)
            if ch == "\\":
                out.append("\\\\")
            elif ch == '"':
                out.append('\\"')
            elif 32 <= o < 127:
                out.append(ch)
            else:
                for b in ch.encode("utf-8"):
                    out.append("\\%03d" % b)
        return '"' + "".join(out) + '"'

    text = ("-- generated by gen_roblox.py from the Roblox API dump (%s) and rbx-dom's reflection database\n"
            "return {\n" % dump.get("Version"))
    for key, val in (("enums", ";".join(enums)), ("classes", ";".join(classes)),
                     ("creatable", ",".join(creatable)), ("services", ",".join(services)),
                     ("readonly", ";".join(readonly)), ("defaults", SEP_CLASS.join(defaults)),
                     ("returns", ";".join(returns)), ("evparams", ";".join(evparams))):
        text += "\t%s = %s,\n" % (key, lua_str(val))
    text += "}\n"
    for out in OUTPUTS:
        if os.path.isdir(os.path.dirname(out)):
            with open(out, "w", encoding="ascii", newline="\n") as f:
                f.write(text)
    print("enums %d classes %d creatable %d services %d readonly %d defaults %d classes / %d values -> %d bytes"
          % (len(enums), len(classes), len(creatable), len(services), len(readonly), len(defaults),
             n_values, len(text)))


if __name__ == "__main__":
    main()
