"""Host-only closure dispatch; leaves bytecode, upvalues and VM limits intact."""
import os


def patch_lua_hooks(src):
    def edit(relative, before, after, count=1):
        path = os.path.join(src, relative)
        with open(path, encoding="utf-8") as stream:
            text = stream.read()
        if text.count(after) == count:
            return
        if after in text or text.count(before) != count:
            raise RuntimeError("Lua closure hook anchor changed: " + relative)
        with open(path, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(text.replace(before, after))

    edit("VM/src/lobject.h", "    struct LuaTable* env;\n\n    union",
         "    struct LuaTable* env;\n    struct Closure* envlogRedirect; // host-only, traced by GC\n\n    union")
    edit("VM/src/lfunc.cpp", "    c->env = e;\n",
         "    c->env = e;\n    c->envlogRedirect = nullptr;\n", count=2)
    edit("VM/src/lgc.cpp", "static void traverseclosure(global_State* g, Closure* cl)\n{\n",
         "static void traverseclosure(global_State* g, Closure* cl)\n{\n"
         "    if (cl->envlogRedirect)\n        markobject(g, cl->envlogRedirect);\n")
    edit("VM/src/lapi.cpp", "luaF_newLclosure(L, cl->nupvalues, L->gt, cl->l.p);",
         "luaF_newLclosure(L, cl->nupvalues, cl->env, cl->l.p);\n    newcl->envlogRedirect = cl->envlogRedirect;")
    edit("VM/include/lua.h", "LUA_API void lua_clonefunction(lua_State* L, int idx);",
         "LUA_API void lua_clonefunction(lua_State* L, int idx);\n"
         "LUA_API int lua_envloghook(lua_State* L, int idx, int replacement);")

    # Resolve only at entry: restoring or rehooking a suspended function cannot
    # replace the closure/proto that its existing call frame is executing.
    edit("VM/src/lvmexecute.cpp", "LUAU_FASTFLAGVARIABLE(LuauCIProto)",
         "static Closure* envlog_resolvehook(lua_State* L, StkId func)\n{\n"
         "    Closure* cl = clvalue(func);\n"
         "    while (cl->envlogRedirect)\n        cl = cl->envlogRedirect;\n"
         "    setclvalue(L, func, cl);\n    return cl;\n}\n\n"
         "LUAU_FASTFLAGVARIABLE(LuauCIProto)")
    edit("VM/src/lvmexecute.cpp", "Closure* ccl = clvalue(ra);\n                L->ci->savedpc = pc;",
         "Closure* ccl = envlog_resolvehook(L, ra);\n                L->ci->savedpc = pc;", count=2)
    edit("VM/src/lvmexecute.cpp", "Closure* ccl = clvalue(func);",
         "Closure* ccl = envlog_resolvehook(L, func);")
    edit("VM/src/lvmexecute.cpp", "if (ccl->isC || ccl->l.p->funid != funid)",
         "if (ccl->envlogRedirect || ccl->isC || ccl->l.p->funid != funid)")

    path = os.path.join(src, "VM/src/lapi.cpp")
    with open(path, encoding="utf-8") as stream:
        text = stream.read()
    marker = "\n// ENVLOG LUA CLOSURE HOOK API\n"
    text = text.split(marker)[0]
    with open(os.path.join(os.path.dirname(__file__), "runtime", "lua_closure_hooks.inc"), encoding="utf-8") as stream:
        text += marker + stream.read()
    with open(path, "w", encoding="utf-8", newline="\n") as stream:
        stream.write(text)
