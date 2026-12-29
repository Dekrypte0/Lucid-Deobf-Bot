#include "lua.h"
#include "lualib.h"
#include "lobject.h"
#include "lstate.h"
#include "lgc.h"
#include "ldebug.h"

#include <cstdio>
#include <cstring>

static char envlog_hostparents_key;

static int envlog_guestsetfenv(lua_State* L);
static int envlog_guestcall(lua_State* L);
static int envlog_guestcontinue(lua_State* L, int status);
static int envlog_hostcall(lua_State* L);
static int envlog_hostcontinue(lua_State* L, int status);
int lua_envloghook(lua_State* L, int targetIdx, int hookIdx);

static int envlog_makesetfenv(lua_State* L)
{
    luaL_checktype(L, 1, LUA_TTABLE);
    luaL_checktype(L, 2, LUA_TSTRING);
    lua_pushvalue(L, 1);
    lua_pushvalue(L, 2);
    lua_pushcclosurek(L, envlog_guestsetfenv, "setfenv", 2, nullptr);
    return 1;
}

static int envlog_guestcontinue(lua_State* L, int status)
{
    (void)status;
    return lua_gettop(L);
}

static int envlog_guestsetfenv(lua_State* L)
{
    luaL_checktype(L, 2, LUA_TTABLE);

    if (lua_type(L, 1) == LUA_TFUNCTION)
    {
        lua_pushvalue(L, 1);
    }
    else
    {
        int level = luaL_checkinteger(L, 1);
        if (level < 0)
            luaL_argerrorL(L, 1, "level must be non-negative");

        lua_Debug ar{};
        if (lua_getinfo(L, level, "f", &ar) == 0)
            luaL_argerrorL(L, 1, "invalid level");

        if (lua_isnil(L, -1))
            luaL_errorL(L, "no function environment for tail call at level %d", level);
    }

    int targetIdx = lua_gettop(L);
    bool isLevelZero = lua_isnumber(L, 1) && lua_tonumber(L, 1) == 0.0;

    if (!isLevelZero)
    {
        lua_pushvalue(L, targetIdx);
        lua_rawget(L, lua_upvalueindex(1));
        int protectedType = lua_type(L, -1);
        lua_pop(L, 1);

        lua_Debug ar{};
        lua_getinfo(L, targetIdx - lua_gettop(L) - 1, "s", &ar);
        const char* hostSource = lua_tostring(L, lua_upvalueindex(2));

        if (protectedType != LUA_TNIL || (hostSource && ar.source && strcmp(hostSource, ar.source) == 0))
            luaL_errorL(L, "'setfenv' cannot change environment of given object");
    }

    lua_pushvalue(L, 2);
    lua_setsafeenv(L, -1, 0);

    if (!isLevelZero)
    {
        if (!lua_iscfunction(L, targetIdx) && lua_setfenv(L, targetIdx) != 0)
            return 1;
        luaL_errorL(L, "'setfenv' cannot change environment of given object");
    }

    lua_pushthread(L);
    lua_insert(L, -2);
    lua_setfenv(L, -2);
    return 0;
}

static int envlog_newcclosure(lua_State* L)
{
    luaL_checktype(L, 1, LUA_TFUNCTION);
    lua_pushvalue(L, 1);
    lua_pushnil(L);
    lua_pushcclosurek(L, envlog_guestcall, nullptr, 2, envlog_guestcontinue);
    return 1;
}

static int envlog_guestcall(lua_State* L)
{
    int nargs = lua_gettop(L);
    int calleeUpval = (lua_type(L, lua_upvalueindex(2)) == LUA_TFUNCTION)
        ? lua_upvalueindex(2)
        : lua_upvalueindex(1);

    lua_pushvalue(L, calleeUpval);
    lua_insert(L, 1);
    return lua_callyieldable(L, nargs, LUA_MULTRET);
}

static int envlog_flush(lua_State* L)
{
    (void)L;
    fflush(stdout);
    return 0;
}

static int envlog_native(lua_State* L)
{
    luaL_checktype(L, 1, LUA_TFUNCTION);
    const char* name = luaL_optlstring(L, 2, "envlog_hostcall", nullptr);
    bool passThread = lua_toboolean(L, 3) != 0;

    if (!lua_isnoneornil(L, 4))
    {
        if (!lua_iscfunction(L, 4))
            luaL_errorL(L, "native fast path must be a C function");
        if (lua_getupvalue(L, 4, 1) != nullptr)
            luaL_errorL(L, "native fast path must not have upvalues");
        luaL_checktype(L, 5, LUA_TTABLE);
    }

    if (!lua_isnoneornil(L, 6))
        luaL_checktype(L, 6, LUA_TFUNCTION);

    bool hasBufProgress = !lua_isnoneornil(L, 7);
    if (hasBufProgress)
    {
        luaL_checktype(L, 7, LUA_TTABLE);
        if (lua_isnoneornil(L, 4))
            luaL_errorL(L, "buffer progress requires a native fast path");

        int width = luaL_checkinteger(L, 8);
        if (width != 1 && width != 2 && width != 4 && width != 8)
            luaL_errorL(L, "invalid buffer read width");
    }

    lua_settop(L, 8);
    lua_pushvalue(L, 1);
    lua_pushstring(L, name);
    const char* internedName = lua_tostring(L, -1);
    lua_pushboolean(L, passThread);
    lua_pushvalue(L, 4);
    lua_pushvalue(L, 5);
    lua_pushnil(L);
    lua_pushvalue(L, 6);
    lua_pushvalue(L, 7);
    lua_pushvalue(L, 8);

    lua_pushcclosurek(L, envlog_hostcall, internedName, 9, envlog_hostcontinue);

    if (hasBufProgress)
    {
        lua_pushboolean(L, 1);
        return 2;
    }
    return 1;
}

static int envlog_hook(lua_State* L)
{
    luaL_checktype(L, 1, LUA_TFUNCTION);
    if (!lua_isnoneornil(L, 2) && !(lua_type(L, 2) == LUA_TBOOLEAN && !lua_toboolean(L, 2)))
        luaL_checktype(L, 2, LUA_TFUNCTION);

    lua_settop(L, 2);

    lua_CFunction cfn = lua_tocfunction(L, 1);
    if (cfn != envlog_guestcall && cfn != envlog_hostcall)
    {
        int hookArg = lua_isnil(L, 2) ? 0 : 2;
        if (lua_envloghook(L, 1, hookArg) == 0)
            lua_pushnil(L);
        return 1;
    }

    int nupvals = 2;
    const char* debugName = nullptr;
    if (cfn == envlog_hostcall)
    {
        nupvals = 9;
        lua_getupvalue(L, 1, 2);
        debugName = lua_tostring(L, -1);
        lua_pop(L, 1);
    }

    for (int i = 1; i <= nupvals; ++i)
    {
        if (lua_getupvalue(L, 1, i) == nullptr)
            luaL_errorL(L, "invalid envlog bridge closure");
    }

    lua_Continuation cont = (cfn == envlog_guestcall) ? envlog_guestcontinue : envlog_hostcontinue;
    lua_pushcclosurek(L, cfn, debugName, nupvals, cont);

    if (!lua_isnoneornil(L, 2))
    {
        if (lua_type(L, 2) == LUA_TFUNCTION)
            lua_pushvalue(L, 2);
        else
            lua_pushnil(L);

        int hookUpvalIdx = (cfn == envlog_guestcall) ? 2 : 6;
        if (lua_setupvalue(L, 1, hookUpvalIdx) == nullptr)
            luaL_errorL(L, "could not update envlog hook");
    }

    return 1;
}

static void envlog_rethrowhosterror(lua_State* L, lua_State* hostThread)
{
    if (lua_type(hostThread, -1) != LUA_TSTRING)
        return;

    lua_pushvalue(L, lua_upvalueindex(1));
    lua_Debug hostFnInfo{};
    lua_getinfo(L, -1, "s", &hostFnInfo);
    lua_pop(L, 1);

    const char* hostSrc = hostFnInfo.source;
    size_t errLen = 0;
    const char* errMsg = lua_tolstring(hostThread, -1, &errLen);
    if (!hostSrc)
        return;

    size_t srcLen = strlen(hostSrc);
    if (srcLen == 0 || srcLen + 3 >= errLen)
        return;

    if (memcmp(errMsg, hostSrc, srcLen) != 0 || errMsg[srcLen] != ':')
        return;

    for (int level = 0; ; ++level)
    {
        lua_Debug ar{};
        if (lua_getinfo(hostThread, level, "s", &ar) == 0)
            break;

        if (ar.what && ar.what[0] == 'C' && ar.what[1] == '\0')
            continue;

        if (ar.source && strcmp(ar.source, hostSrc) == 0)
        {
            size_t pos = srcLen + 1;
            while (pos < errLen && errMsg[pos] >= '0' && errMsg[pos] <= '9')
                ++pos;

            if (pos > srcLen + 1 && pos + 2 <= errLen && errMsg[pos] == ':' && errMsg[pos + 1] == ' ')
            {
                size_t msgStart = pos + 2;
                luaL_where(L, 1);
                lua_pushlstring(L, errMsg + msgStart, errLen - msgStart);
                lua_concat(L, 2);
                lua_error(L);
            }
        }
        return;
    }
}

static int envlog_resume(lua_State* L)
{
    lua_State* co = lua_tothread(L, 1);
    if (!co)
        luaL_typeerrorL(L, 1, "thread");

    if (lua_status(co) != LUA_YIELD && lua_costatus(L, co) != LUA_COSUS)
    {
        lua_pushboolean(L, 0);
        lua_pushstring(L, "cannot resume inactive envlog runner");
        return 2;
    }

    int nargs = lua_gettop(L) - 1;
    luaL_checkstack(co, nargs, "too many resume arguments");
    for (int i = 2; i <= nargs + 1; ++i)
        lua_xpush(L, co, i);

    int status = lua_resume(co, nullptr, nargs);
    bool ok = (status == LUA_OK || status == LUA_YIELD);
    int nres = ok ? lua_gettop(co) : 1;

    luaL_checkstack(L, nres + 1, "too many resume results");
    lua_pushboolean(L, ok);
    lua_xmove(co, L, nres);
    return nres + 1;
}

static void envlog_pushhostparents(lua_State* L)
{
    lua_rawgetptagged(L, LUA_REGISTRYINDEX, &envlog_hostparents_key, 0);
    if (lua_isnil(L, -1))
    {
        lua_pop(L, 1);
        lua_newtable(L);
        lua_newtable(L);
        lua_pushstring(L, "kv");
        lua_setfield(L, -2, "__mode");
        lua_setmetatable(L, -2);
        lua_pushvalue(L, -1);
        lua_rawsetptagged(L, LUA_REGISTRYINDEX, &envlog_hostparents_key, 0);
    }
}

static int envlog_hostcall(lua_State* L)
{
    int nargs = lua_gettop(L);

    if (lua_type(L, lua_upvalueindex(6)) == LUA_TFUNCTION)
    {
        if (lua_type(L, lua_upvalueindex(7)) == LUA_TFUNCTION)
        {
            lua_State* obsThread = lua_newthread(L);
            envlog_pushhostparents(L);
            lua_pushvalue(L, -2);
            lua_pushthread(L);
            lua_rawset(L, -3);
            lua_pop(L, 1);

            luaL_checkstack(obsThread, nargs + 2, "too many hook observer arguments");
            lua_xpush(L, obsThread, lua_upvalueindex(7));
            lua_xpush(L, obsThread, lua_upvalueindex(2));
            for (int i = 1; i <= nargs; ++i)
                lua_xpush(L, obsThread, i);

            if (lua_pcall(obsThread, nargs + 1, 0, 0) != LUA_OK)
            {
                lua_xmove(obsThread, L, 1);
                lua_error(L);
            }
            lua_pop(L, 1);
        }

        lua_pushboolean(L, 0);
        lua_insert(L, 1);
        lua_pushvalue(L, lua_upvalueindex(6));
        lua_insert(L, 2);
        return lua_callyieldable(L, nargs, LUA_MULTRET);
    }

    lua_CFunction fastCfn = lua_tocfunction(L, lua_upvalueindex(4));
    if (fastCfn != nullptr)
    {
        bool hasBufProgress = (lua_type(L, lua_upvalueindex(8)) == LUA_TTABLE);
        if (hasBufProgress || nargs <= 0)
        {
            int nres = fastCfn(L);
            if (hasBufProgress)
            {
                int offset = lua_tointeger(L, 2);
                int endPos = offset + lua_tointeger(L, lua_upvalueindex(9));

                lua_pushvalue(L, 1);
                lua_rawget(L, lua_upvalueindex(8));
                int prevMax = lua_tointeger(L, -1);
                lua_pop(L, 1);

                if (endPos > prevMax)
                {
                    lua_pushvalue(L, 1);
                    lua_pushinteger(L, endPos);
                    lua_rawset(L, lua_upvalueindex(8));

                    lua_getfield(L, lua_upvalueindex(8), "n");
                    double count = lua_tonumber(L, -1);
                    lua_pop(L, 1);
                    lua_pushnumber(L, count + 1.0);
                    lua_setfield(L, lua_upvalueindex(8), "n");
                }
            }
            return nres;
        }

        bool hasProxyArg = false;
        for (int i = 1; i <= nargs; ++i)
        {
            int t = lua_type(L, i);
            if (t == LUA_TTABLE || t == LUA_TUSERDATA)
            {
                lua_pushvalue(L, i);
                lua_rawget(L, lua_upvalueindex(5));
                bool isProxy = !lua_isnil(L, -1);
                lua_pop(L, 1);
                if (isProxy)
                {
                    hasProxyArg = true;
                    break;
                }
            }
        }

        if (!hasProxyArg)
            return fastCfn(L);
    }

    bool passThread = lua_toboolean(L, lua_upvalueindex(3)) != 0;
    lua_State* hostThread = lua_newthread(L);

    envlog_pushhostparents(L);
    lua_pushvalue(L, -2);
    lua_pushthread(L);
    lua_rawset(L, -3);
    lua_pop(L, 1);

    luaL_checkstack(hostThread, nargs + 2, "too many host arguments");
    lua_xpush(L, hostThread, lua_upvalueindex(1));
    if (passThread)
    {
        lua_pushthread(L);
        lua_xmove(L, hostThread, 1);
    }
    for (int i = 1; i <= nargs; ++i)
        lua_xpush(L, hostThread, i);

    lua_insert(L, 1);
    lua_settop(L, 1);

    int status = lua_resume(hostThread, nullptr, nargs + (passThread ? 1 : 0));
    if (status > LUA_YIELD)
    {
        if (status == LUA_BREAK)
            luaL_errorL(L, "envlog host callback cannot break");
        envlog_rethrowhosterror(L, hostThread);
        lua_xmove(hostThread, L, 1);
        lua_error(L);
    }

    int nres = lua_gettop(hostThread);
    luaL_checkstack(L, nres, "too many host results");
    lua_xmove(hostThread, L, nres);

    if (status == LUA_YIELD)
        return lua_yield(L, nres);
    return nres;
}

static int envlog_hostcontinue(lua_State* L, int status)
{
    (void)status;

    if (lua_type(L, 1) == LUA_TBOOLEAN && !lua_toboolean(L, 1))
    {
        lua_remove(L, 1);
        return lua_gettop(L);
    }

    lua_State* hostThread = lua_tothread(L, 1);
    if (!hostThread)
        luaL_errorL(L, "lost envlog host continuation");

    int nargs = lua_gettop(L) - 1;
    luaL_checkstack(hostThread, nargs, "too many host resume arguments");
    lua_xmove(L, hostThread, nargs);

    int resStatus = lua_resume(hostThread, nullptr, nargs);
    if (resStatus > LUA_YIELD)
    {
        if (resStatus == LUA_BREAK)
            luaL_errorL(L, "envlog host callback cannot break");
        envlog_rethrowhosterror(L, hostThread);
        lua_xmove(hostThread, L, 1);
        lua_error(L);
    }

    int nres = lua_gettop(hostThread);
    luaL_checkstack(L, nres, "too many host results");
    lua_xmove(hostThread, L, nres);

    if (resStatus == LUA_YIELD)
        return lua_yield(L, nres);
    return nres;
}

static int envlog_thread(lua_State* L)
{
    envlog_pushhostparents(L);
    int parentsIdx = lua_gettop(L);

    lua_pushthread(L);
    while (true)
    {
        lua_pushvalue(L, -1);
        lua_rawget(L, parentsIdx);
        if (lua_isnil(L, -1))
            break;
        lua_remove(L, -2);
    }
    lua_pop(L, 1);
    return 1;
}

static int envlog_isyieldable(lua_State* L)
{
    envlog_pushhostparents(L);
    int parentsIdx = lua_gettop(L);

    lua_pushthread(L);
    int yieldable = 1;
    while (true)
    {
        lua_State* co = lua_tothread(L, -1);
        if (!lua_isyieldable(co))
        {
            yieldable = 0;
            break;
        }
        lua_pushvalue(L, -1);
        lua_rawget(L, parentsIdx);
        if (lua_isnil(L, -1))
        {
            yieldable = 1;
            break;
        }
        lua_remove(L, -2);
    }

    lua_pushboolean(L, yieldable);
    return 1;
}

int lua_envloghook(lua_State* L, int targetIdx, int hookIdx)
{
    int top = (int)(L->top - L->base);
    if (targetIdx < 0 && targetIdx > LUA_REGISTRYINDEX)
        targetIdx += top + 1;
    if (hookIdx < 0 && hookIdx > LUA_REGISTRYINDEX)
        hookIdx += top + 1;

    const TValue* targetVal = (targetIdx > 0)
        ? ((L->base + (targetIdx - 1) < L->top) ? (L->base + (targetIdx - 1)) : &luaO_nilobject_)
        : ((targetIdx <= LUA_REGISTRYINDEX) ? pseudo2addr(L, targetIdx) : (L->top + targetIdx));

    if (targetVal->tt != LUA_TFUNCTION)
        return 0;

    Closure* targetCl = targetVal->value.gc->cl;
    if (targetCl->isC != 0)
        return 0;

    if (hookIdx == 0)
    {
        lua_clonefunction(L, targetIdx);
        return 1;
    }

    const TValue* hookVal = (hookIdx > 0)
        ? ((L->base + (hookIdx - 1) < L->top) ? (L->base + (hookIdx - 1)) : &luaO_nilobject_)
        : ((hookIdx <= LUA_REGISTRYINDEX) ? pseudo2addr(L, hookIdx) : (L->top + hookIdx));

    if (hookVal == &luaO_nilobject_ || hookVal->tt != LUA_TFUNCTION || hookVal->value.gc->cl == nullptr)
    {
        lua_clonefunction(L, targetIdx);
        targetCl->envlog_hook = nullptr;
        return 1;
    }

    Closure* hookCl = hookVal->value.gc->cl;

    Closure* cur = hookCl;
    for (int remaining = 201; cur != nullptr; cur = cur->envlog_hook)
    {
        if (cur == targetCl)
            luaG_runerrorL(L, "hook would create a function cycle");
        if (--remaining == 0)
            luaG_runerrorL(L, "function hook chain is too deep");
    }

    lua_clonefunction(L, targetIdx);
    targetCl->envlog_hook = hookCl;
    luaC_barrier(L, targetCl, hookCl);
    return 1;
}
