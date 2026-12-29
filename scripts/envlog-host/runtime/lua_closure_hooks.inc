// Snapshots share Lua upvalue cells, but never follow later hooks on the target.
// The original closure/proto stays intact, including any suspended invocations.
int lua_envloghook(lua_State* L, int idx, int replacement)
{
    idx = lua_absindex(L, idx);
    replacement = replacement ? lua_absindex(L, replacement) : 0;
    if (!isLfunction(index2addr(L, idx)))
        return 0;
    Closure* target = clvalue(index2addr(L, idx));
    Closure* next = nullptr;
    if (replacement && lua_isfunction(L, replacement))
    {
        next = clvalue(index2addr(L, replacement));
        unsigned depth = 0;
        for (Closure* at = next; at; at = at->envlogRedirect)
        {
            if (at == target)
                luaG_runerror(L, "hook would create a function cycle");
            if (++depth > 200)
                luaG_runerror(L, "function hook chain is too deep");
        }
    }
    lua_clonefunction(L, idx);
    if (replacement)
    {
        target->envlogRedirect = next;
        if (next)
            luaC_objbarrier(L, target, next);
    }
    return 1;
}
