import os
base = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "engine", "src", "obfuscators")
os.makedirs(base, exist_ok=True)

modules = [
 "luraph","moonveil","wynfuscate","luarmor","zerofuscator","prometheus","hercules",
 "obscura","clyde","realobfuscator","luaobfuscator_com","f77fuscator","boronide",
 "moonsec_v2","moonsec_v3","ironbrew","ironbrew2","ironbrew3","psu","synapse_xen",
 "aztupbrew","lps","luaxen","zartha","luaguard","devtoollab","rbxluau","wearedevs",
 "luraph_v15_deobf","prometheus_v2","tr4ash_moonsec","sixzens","hutaoshusband",
 "dumpers","cleaners","decompilers",
]

kw = {
 "luraph": ["Luraph","luraph","__lph","LPH"],
 "moonveil": ["MoonVeil","moonveil","MV_"],
 "wynfuscate": ["wYnFuscate","wynfuscate"],
 "luarmor": ["Luarmor","luarmor","getgenv","script_key"],
 "zerofuscator": ["Zerofuscator","ZeroLua","zerofuscator"],
 "prometheus": ["Prometheus","prometheus","PrometheusVM"],
 "hercules": ["Hercules","hercules"],
 "obscura": ["Obscura","obscura"],
 "clyde": ["Clyde","clyde luau"],
 "realobfuscator": ["RealObfuscator","realobfuscator"],
 "luaobfuscator_com": ["LuaObfuscator","luaobfuscator.com"],
 "f77fuscator": ["77fuscator","77fuscator"],
 "boronide": ["Boronide","boronide"],
 "moonsec_v2": ["MoonSec","moonsec v2","MoonSec V2"],
 "moonsec_v3": ["MoonSec V3","moonsec v3"],
 "ironbrew": ["IronBrew","ironbrew"],
 "ironbrew2": ["IronBrew 2","ironbrew2"],
 "ironbrew3": ["IronBrew 3","ironbrew3"],
 "psu": ["PSU","Perth's Script Utilities","psu"],
 "synapse_xen": ["Synapse Xen","synapse xen","Xen"],
 "aztupbrew": ["AztupBrew","aztupbrew"],
 "lps": ["LPS","lps obf"],
 "luaxen": ["LuaXen","luaxen"],
 "zartha": ["Zartha","zartha"],
 "luaguard": ["Lua Guard","luaguard","LuaGuard"],
 "devtoollab": ["DevToolLab","devtoollab"],
 "rbxluau": ["RBXLuaObfuscator","rbxluau"],
 "wearedevs": ["WeAreDevs","wearedevs"],
 "luraph_v15_deobf": ["Luraph-Deobfuscator"],
 "prometheus_v2": ["Prometheus-DeobfuscatorV2"],
 "tr4ash_moonsec": ["moonsec-v3-deobfuscator"],
 "sixzens": ["Lua-Deobfuscator","SixZens"],
 "hutaoshusband": ["Prometheus-WeAre-Devs-Dumper"],
 "dumpers": ["getfenv","hookfunction","metamethod"],
 "cleaners": ["LuaFormat","StyLua","abacktools"],
 "decompilers": ["lunaux","medal-decompiler","Konstant","Unluau","Luau Lifter","Oracle"],
}

for m in modules:
    keys = kw.get(m, [m])
    kstr = ", ".join('"' + k.replace('"', '\\"') + '"' for k in keys)
    content = '''//! {name} deobfuscation module (static, non-executing).

pub fn detect(src: &str) -> bool {{
    let low = src.to_lowercase();
    [{keys}].iter().any(|k| low.contains(&k.to_lowercase()))
}}

pub fn deobfuscate(src: &str) -> String {{
    let mut out = src.to_string();
    while out.contains("  ") {{ out = out.replace("  ", " "); }}
    out
}}
'''.format(name=m, keys=kstr)
    with open(os.path.join(base, m + ".rs"), "w", encoding="utf-8") as f:
        f.write(content)

lines = ["//! Obfuscator/deobfuscator modules."]
for m in modules:
    lines.append("pub mod " + m + ";")
with open(os.path.join(base, "mod.rs"), "w", encoding="utf-8") as f:
    f.write("\n".join(lines) + "\n")

print("generated", len(modules))