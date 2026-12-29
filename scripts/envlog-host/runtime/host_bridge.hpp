// Envlog embedding boundaries, with host-only Lua closure dispatch support.
// VM limits and guest counters remain unchanged. Emulated host APIs use an
// independent implementation thread, while the guest sees one native C frame.
#pragma once

static char envlog_hostparents_key;

// Durable diagnostic output without filling stdout with synthetic padding.
// Kept outside the guest environment with the other embedding helpers.
static int envlog_flush(lua_State* L)
{
    fflush(stdout);
    return 0;
}

static void envlog_pushhostparents(lua_State* L)
{
    lua_rawgetp(L, LUA_REGISTRYINDEX, &envlog_hostparents_key);
    if (!lua_isnil(L, -1))
        return;
    lua_pop(L, 1);
    lua_newtable(L);
    lua_newtable(L);
    lua_pushstring(L, "kv");
    lua_setfield(L, -2, "__mode");
    lua_setmetatable(L, -2);
    lua_pushvalue(L, -1);
    lua_rawsetp(L, LUA_REGISTRYINDEX, &envlog_hostparents_key);
}

// Scheduler bookkeeping refers to the suspended guest rather than an API's
// implementation coroutine. Weak links do not retain abandoned continuations.
static int envlog_thread(lua_State* L)
{
    envlog_pushhostparents(L);
    const int parents = lua_gettop(L);
    lua_pushthread(L);
    while (true)
    {
        lua_pushvalue(L, -1);
        lua_rawget(L, parents);
        if (lua_isnil(L, -1))
        {
            lua_pop(L, 1);
            return 1;
        }
        lua_remove(L, -2);
    }
}

// Internal budget escapes must respect every suspended caller's C boundary.
// An implementation coroutine alone looks yieldable even when its guest is
// inside __index, __newindex, or a non-yieldable standard-library callback.
static int envlog_isyieldable(lua_State* L)
{
    envlog_pushhostparents(L);
    const int parents = lua_gettop(L);
    lua_pushthread(L);
    bool yieldable = true;
    while (true)
    {
        if (!lua_isyieldable(lua_tothread(L, -1)))
        {
            yieldable = false;
            break;
        }
        lua_pushvalue(L, -1);
        lua_rawget(L, parents);
        if (lua_isnil(L, -1))
            break;
        lua_remove(L, -2);
    }
    lua_pushboolean(L, yieldable);
    return 1;
}

// Private implementation locations must not become the guest API's location.
// Errors from guest callbacks and arbitrary error objects pass through intact.
static void envlog_rethrowhosterror(lua_State* L, lua_State* host)
{
    if (lua_type(host, -1) != LUA_TSTRING) return;
    lua_pushvalue(L, lua_upvalueindex(1));
    lua_Debug ar = {};
    lua_getinfo(L, -1, "s", &ar);
    lua_pop(L, 1);
    const char* source = ar.short_src;
    size_t size = 0;
    const char* error = lua_tolstring(host, -1, &size);
    const size_t prefix = source ? strlen(source) : 0;
    if (!prefix || size <= prefix + 3 || memcmp(error, source, prefix) || error[prefix] != ':') return;
    // A guest can raise any string, including one resembling our source path.
    // Only attribute a failure whose innermost Lua frame is the implementation.
    for (int level = 0; ; ++level)
    {
        lua_Debug origin = {};
        if (!lua_getinfo(host, level, "s", &origin)) return;
        if (origin.what && strcmp(origin.what, "C") == 0) continue;
        if (!origin.short_src || strcmp(origin.short_src, source) != 0) return;
        break;
    }
    size_t at = prefix + 1;
    const size_t first = at;
    while (at < size && error[at] >= '0' && error[at] <= '9') ++at;
    if (at == first || at + 2 > size || error[at] != ':' || error[at + 1] != ' ') return;
    at += 2;
    luaL_where(L, 1);
    lua_pushlstring(L, error + at, size - at);
    lua_concat(L, 2);
    lua_error(L);
}

static int envlog_hostfinish(lua_State* L, lua_State* host, int status)
{
    if (status != LUA_OK && status != LUA_YIELD)
    {
        if (status == LUA_BREAK)
            luaL_error(L, "envlog host callback cannot break");
        envlog_rethrowhosterror(L, host);
        lua_xmove(host, L, 1);
        lua_error(L);
    }

    const int nresults = lua_gettop(host);
    luaL_checkstack(L, nresults, "too many host results");
    lua_xmove(host, L, nresults);
    return status == LUA_YIELD ? lua_yield(L, nresults) : nresults;
}

static int envlog_hostcontinue(lua_State* L, int status)
{
    // Hook replacements run on the calling guest thread. A boolean marker
    // distinguishes their continuation from an implementation-thread resume.
    if (lua_type(L, 1) == LUA_TBOOLEAN && !lua_toboolean(L, 1))
    {
        lua_remove(L, 1);
        return lua_gettop(L);
    }
    lua_State* host = lua_tothread(L, 1);
    if (!host)
        luaL_error(L, "lost envlog host continuation");
    const int nargs = lua_gettop(L) - 1;
    luaL_checkstack(host, nargs, "too many host resume arguments");
    lua_xmove(L, host, nargs);
    return envlog_hostfinish(L, host, lua_resume(host, nullptr, nargs));
}

static int envlog_hostcall(lua_State* L)
{
    const int nargs = lua_gettop(L);
    if (lua_isfunction(L, lua_upvalueindex(6)))
    {
        // Observe the actual invocation before entering its replacement. The
        // private observer never runs on the guest stack and cannot yield or
        // invoke guest values while describing them. Its budget errors retain
        // their original object identity, just like other host failures.
        if (lua_isfunction(L, lua_upvalueindex(7)))
        {
            lua_State* observer = lua_newthread(L);
            envlog_pushhostparents(L);
            lua_pushvalue(L, -2);
            lua_pushthread(L);
            lua_rawset(L, -3);
            lua_pop(L, 1);
            luaL_checkstack(observer, nargs + 2, "too many hook observer arguments");
            lua_xpush(L, observer, lua_upvalueindex(7));
            lua_xpush(L, observer, lua_upvalueindex(2));
            for (int i = 1; i <= nargs; ++i)
                lua_xpush(L, observer, i);
            const int observed = lua_pcall(observer, nargs + 1, 0, 0);
            if (observed != LUA_OK)
            {
                lua_xmove(observer, L, 1);
                lua_error(L);
            }
            lua_pop(L, 1);
        }
        lua_pushboolean(L, false);
        lua_insert(L, 1);
        lua_pushvalue(L, lua_upvalueindex(6));
        lua_insert(L, 2);
        return lua_callyieldable(L, nargs, LUA_MULTRET);
    }
    lua_CFunction fast = lua_tocfunction(L, lua_upvalueindex(4));
    if (fast)
    {
        const bool track = lua_istable(L, lua_upvalueindex(8));
        bool symbolic = false;
        // Buffer reads accept only native buffers. Their implementation has no
        // symbolic fallback, so retain the builtin's own argument validation.
        for (int i = 1; !track && i <= nargs; ++i)
        {
            // Only proxy-capable values need a private registry lookup.
            const int type = lua_type(L, i);
            if (type != LUA_TUSERDATA && type != LUA_TTABLE)
                continue;
            lua_pushvalue(L, i);
            lua_rawget(L, lua_upvalueindex(5));
            symbolic = !lua_isnil(L, -1);
            lua_pop(L, 1);
            if (symbolic)
                break;
        }
        // No extra call frame: native callbacks retain their guest caller stack.
        // Only plain C functions without upvalues may use this fast path.
        if (!symbolic)
        {
            // Forward buffer reads are useful work even when the VM emits no
            // environment statements. Track them here without creating an
            // implementation coroutine for every byte. A failed native read
            // throws before updating the private high-water table.
            const int results = fast(L);
            if (track)
            {
                const int edge = lua_tointeger(L, 2) + lua_tointeger(L, lua_upvalueindex(9));
                lua_pushvalue(L, 1);
                lua_rawget(L, lua_upvalueindex(8));
                const int previous = lua_tointeger(L, -1);
                lua_pop(L, 1);
                if (edge > previous)
                {
                    lua_pushvalue(L, 1);
                    lua_pushinteger(L, edge);
                    lua_rawset(L, lua_upvalueindex(8));
                    lua_getfield(L, lua_upvalueindex(8), "n");
                    const double progress = lua_tonumber(L, -1);
                    lua_pop(L, 1);
                    lua_pushnumber(L, progress + 1);
                    lua_setfield(L, lua_upvalueindex(8), "n");
                }
            }
            return results;
        }
    }

    const bool context = lua_toboolean(L, lua_upvalueindex(3));
    lua_State* host = lua_newthread(L);
    envlog_pushhostparents(L);
    lua_pushvalue(L, -2);
    lua_pushthread(L);
    lua_rawset(L, -3);
    lua_pop(L, 1);
    luaL_checkstack(host, nargs + 2, "too many host arguments");
    lua_xpush(L, host, lua_upvalueindex(1));
    if (context)
    {
        lua_pushthread(L);
        lua_xmove(L, host, 1);
    }
    for (int i = 1; i <= nargs; ++i)
        lua_xpush(L, host, i);
    // Keep the implementation thread below yielded values for continuation.
    lua_insert(L, 1);
    lua_settop(L, 1);
    return envlog_hostfinish(L, host, lua_resume(host, nullptr, nargs + (context ? 1 : 0)));
}

static int envlog_native(lua_State* L)
{
    luaL_checktype(L, 1, LUA_TFUNCTION);
    const char* name = luaL_optstring(L, 2, "envlog_hostcall");
    const bool context = lua_toboolean(L, 3);
    if (!lua_isnoneornil(L, 4))
    {
        if (!lua_iscfunction(L, 4))
            luaL_error(L, "native fast path must be a C function");
        if (lua_getupvalue(L, 4, 1))
            luaL_error(L, "native fast path must not have upvalues");
        luaL_checktype(L, 5, LUA_TTABLE);
    }
    if (!lua_isnoneornil(L, 6))
        luaL_checktype(L, 6, LUA_TFUNCTION);
    const bool progress = !lua_isnoneornil(L, 7);
    if (progress)
    {
        luaL_checktype(L, 7, LUA_TTABLE);
        if (lua_isnoneornil(L, 4))
            luaL_error(L, "buffer progress requires a native fast path");
        const int width = luaL_checkinteger(L, 8);
        if (width != 1 && width != 2 && width != 4 && width != 8)
            luaL_error(L, "invalid buffer read width");
    }
    lua_settop(L, 8);
    lua_pushvalue(L, 1);
    lua_pushstring(L, name); // retain the debug-name string with the closure
    name = lua_tostring(L, -1);
    lua_pushboolean(L, context);
    lua_pushvalue(L, 4);
    lua_pushvalue(L, 5);
    lua_pushnil(L); // optional replacement; the original implementation stays intact
    lua_pushvalue(L, 6); // private observer, called only for hooked invocations
    lua_pushvalue(L, 7); // optional weak-key buffer high-water table
    lua_pushvalue(L, 8); // fixed read width
    lua_pushcclosurek(L, envlog_hostcall, name, 9, envlog_hostcontinue);
    if (progress)
    {
        lua_pushboolean(L, true); // older hosts omit this capability result
        return 2;
    }
    return 1;
}

// Executor-created C wrappers call their Lua target on the guest thread. They
// need a real continuation, rather than a Lua trampoline labeled as native.
static int envlog_guestcontinue(lua_State* L, int status)
{
    return lua_gettop(L);
}

static int envlog_guestcall(lua_State* L)
{
    const int nargs = lua_gettop(L);
    const int target = lua_isfunction(L, lua_upvalueindex(2)) ? 2 : 1;
    lua_pushvalue(L, lua_upvalueindex(target));
    lua_insert(L, 1);
    return lua_callyieldable(L, nargs, LUA_MULTRET);
}

static int envlog_newcclosure(lua_State* L)
{
    luaL_checktype(L, 1, LUA_TFUNCTION);
    lua_pushvalue(L, 1);
    lua_pushnil(L);
    lua_pushcclosurek(L, envlog_guestcall, nullptr, 2, envlog_guestcontinue);
    return 1;
}

// Owned native wrappers retain their continuation/observer machinery. Lua
// closures use VM entry dispatch, preserving aliases and suspended invocations.
// Unmanaged C functions remain explicitly unsupported.
// (target) clones, (target, function) hooks, (target, false) restores.
static int envlog_hook(lua_State* L)
{
    luaL_checktype(L, 1, LUA_TFUNCTION);
    if (!lua_isnoneornil(L, 2) && !(lua_isboolean(L, 2) && !lua_toboolean(L, 2)))
        luaL_checktype(L, 2, LUA_TFUNCTION);
    lua_settop(L, 2); // reserve the optional argument before pushing the clone
    const lua_CFunction target = lua_tocfunction(L, 1);
    const bool guest = target == envlog_guestcall;
    if (target != envlog_hostcall && !guest)
    {
        if (lua_envloghook(L, 1, lua_isnil(L, 2) ? 0 : 2))
            return 1;
        lua_pushnil(L);
        return 1;
    }
    // A snapshot includes the prior replacement, so chained hooks can call
    // their returned original without recursively invoking the newest hook.
    const char* name = nullptr;
    if (!guest)
    {
        lua_getupvalue(L, 1, 2);
        name = lua_tostring(L, -1);
        lua_pop(L, 1);
    }
    const int upvalues = guest ? 2 : 9;
    for (int i = 1; i <= upvalues; ++i)
        if (!lua_getupvalue(L, 1, i))
            luaL_error(L, "invalid envlog bridge closure");
    lua_pushcclosurek(L, target, name, upvalues, guest ? envlog_guestcontinue : envlog_hostcontinue);
    if (!lua_isnoneornil(L, 2))
    {
        if (lua_isfunction(L, 2)) lua_pushvalue(L, 2);
        else lua_pushnil(L);
        if (!lua_setupvalue(L, 1, guest ? 2 : 6))
            luaL_error(L, "could not update envlog hook");
    }
    return 1;
}

// Keep standard setfenv validation/caller semantics without exposing mutable
// environments belonging to the runtime's own Lua implementations.
static int envlog_guestsetfenv(lua_State* L)
{
    luaL_checktype(L, 2, LUA_TTABLE);
    if (lua_isfunction(L, 1))
        lua_pushvalue(L, 1);
    else
    {
        const int level = luaL_checkinteger(L, 1);
        luaL_argcheck(L, level >= 0, 1, "level must be non-negative");
        lua_Debug ar = {};
        if (!lua_getinfo(L, level, "f", &ar))
            luaL_argerror(L, 1, "invalid level");
        if (lua_isnil(L, -1))
            luaL_error(L, "no function environment for tail call at level %d", level);
    }
    const int target = lua_gettop(L);
    if (!(lua_isnumber(L, 1) && lua_tonumber(L, 1) == 0))
    {
        lua_pushvalue(L, target);
        lua_rawget(L, lua_upvalueindex(1));
        const bool protectedFunction = !lua_isnil(L, -1);
        lua_pop(L, 1);
        lua_Debug ar = {};
        lua_getinfo(L, target - lua_gettop(L) - 1, "s", &ar);
        const char* source = lua_tostring(L, lua_upvalueindex(2));
        if (protectedFunction || (source && ar.short_src && strcmp(source, ar.short_src) == 0))
            luaL_error(L, "'setfenv' cannot change environment of given object");
    }
    lua_pushvalue(L, 2);
    lua_setsafeenv(L, -1, false);
    if (lua_isnumber(L, 1) && lua_tonumber(L, 1) == 0)
    {
        lua_pushthread(L);
        lua_insert(L, -2);
        lua_setfenv(L, -2);
        return 0;
    }
    if (lua_iscfunction(L, target) || lua_setfenv(L, target) == 0)
        luaL_error(L, "'setfenv' cannot change environment of given object");
    return 1;
}

static int envlog_makesetfenv(lua_State* L)
{
    luaL_checktype(L, 1, LUA_TTABLE);
    luaL_checktype(L, 2, LUA_TSTRING);
    lua_pushvalue(L, 1);
    lua_pushvalue(L, 2);
    lua_pushcclosure(L, envlog_guestsetfenv, "setfenv", 2);
    return 1;
}

// An independent scheduler entry, like the CLI's own root lua_resume. Guest
// coroutine.resume is untouched and retains normal inherited-depth semantics.
static int envlog_resume(lua_State* L)
{
    lua_State* guest = lua_tothread(L, 1);
    luaL_argexpected(L, guest, 1, "thread");
    if (lua_status(guest) != LUA_YIELD && lua_costatus(L, guest) != LUA_COSUS)
    {
        lua_pushboolean(L, false);
        lua_pushstring(L, "cannot resume inactive envlog runner");
        return 2;
    }
    const int nargs = lua_gettop(L) - 1;
    luaL_checkstack(guest, nargs, "too many resume arguments");
    for (int i = 0; i < nargs; ++i)
        lua_xpush(L, guest, i + 2);
    const int status = lua_resume(guest, nullptr, nargs);
    const bool ok = status == LUA_OK || status == LUA_YIELD;
    const int nresults = ok ? lua_gettop(guest) : 1;
    luaL_checkstack(L, nresults + 1, "too many resume results");
    lua_pushboolean(L, ok);
    lua_xmove(guest, L, nresults);
    return nresults + 1;
}
