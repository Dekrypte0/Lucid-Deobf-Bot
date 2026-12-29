local env = (getfenv and getfenv()) or _ENV or _G

local function fail()
    error("Protected and obfuscated by Obscura | https://obscuravm.com")
end

do
    local ok = pcall(function()
        error("Protected and obfuscated by Obscura | https://obscuravm.com")
    end)

    if ok then
        
        fail()
    end
end

do
    if game ~= nil and type(game) ~= "userdata" then
        fail()
    end

    if typeof ~= nil and game ~= nil and typeof(game) ~= "Instance" then
        fail()
    end
end

do
    local debugLib = env.debug

    if debugLib then
        local ok, hook = pcall(function()
            return debugLib.gethook()
        end)

        if ok and hook ~= nil then
            fail()
        end
    end
end

do
    local bad = false
    local tostringFunc = tostring

    pcall(function()
        if env[tostringFunc({})] ~= nil then
            bad = true
        end

        if _G and _G[tostringFunc({})] ~= nil then
            bad = true
        end
    end)

    if bad then
        fail()
    end
end

do
    if type(game) == "table" then
        fail()
    end

    local rawgetFunc = rawget
    local hookCheck = env.isfunctionhooked

    local requestFunc =
        rawgetFunc and (
            rawgetFunc(env, "request")
            or rawgetFunc(env, "http_request")
        )

    if requestFunc and hookCheck then
        local ok, hooked = pcall(hookCheck, requestFunc)

        if ok and hooked == true then
            fail()
        end
    end

    local loadstringFunc = rawgetFunc and rawgetFunc(env, "loadstring")

    if loadstringFunc and hookCheck then
        local ok, hooked = pcall(hookCheck, loadstringFunc)

        if ok and hooked == true then
            fail()
        end
    end
end
