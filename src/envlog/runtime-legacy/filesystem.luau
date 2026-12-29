local function makeFilesystem(Trace, Dumper, Config, compile)
    local files, directories = {}, { [""] = true }
    local totalBytes, nodes, operations = 0, 0, 0
    local MAX_FILE, MAX_TOTAL, MAX_NODES = 1048576, 4194304, 512
    local function normalize(value, root)
        if type(value) ~= "string" or #value > 1024 or value:find("[%z\1-\31\127:]") then
            error("Invalid virtual file path", 3)
        end
        value = value:gsub("\\", "/")
        if value:sub(1, 1) == "/" then error("Virtual file paths must be relative", 3) end
        local parts = {}
        for part in value:gmatch("[^/]+") do
            if part == ".." then error("Virtual file paths cannot contain '..'", 3) end
            if part ~= "." then parts[#parts + 1] = part end
            if #parts > 32 then error("Virtual file path depth limit reached", 3) end
        end
        if #parts == 0 and not root then error("Virtual file path is empty", 3) end
        return table.concat(parts, "/")
    end
    local function parent(name) return name:match("^(.*)/[^/]+$") or "" end
    local function limit(resource, maximum, count)
        Trace.limit(resource, maximum, count)
        error("Virtual filesystem limit reached: " .. resource, 3)
    end
    local function write(name, body)
        if type(body) ~= "string" then error("Virtual file contents must be a string", 3) end
        if directories[name] then error("Virtual path names a directory", 3) end
        if not directories[parent(name)] then error("Virtual parent directory does not exist", 3) end
        local added = files[name] == nil and 1 or 0
        local bytes = totalBytes - #(files[name] or "") + #body
        if #body > MAX_FILE then limit("file-bytes", MAX_FILE, #body) end
        if bytes > MAX_TOTAL then limit("filesystem-bytes", MAX_TOTAL, bytes) end
        if nodes + added > MAX_NODES then limit("filesystem-nodes", MAX_NODES, nodes + added) end
        files[name], totalBytes, nodes = body, bytes, nodes + added
    end
    local function folder(name)
        if files[name] ~= nil then error("Virtual path names a file", 3) end
        if directories[name] then return end
        local missing, current = {}, name
        while not directories[current] do
            if files[current] ~= nil then error("Virtual parent path names a file", 3) end
            missing[#missing + 1] = current
            current = parent(current)
        end
        if nodes + #missing > MAX_NODES then limit("filesystem-nodes", MAX_NODES, nodes + #missing) end
        for _, item in ipairs(missing) do directories[item] = true end
        nodes += #missing
    end
    local initial = {}
    for name in pairs(Config.fileMap or {}) do initial[#initial + 1] = name end
    table.sort(initial)
    for _, name in ipairs(initial) do folder(parent(name)); write(name, Config.fileMap[name]) end
    local function read(name)
        if files[name] == nil then error("Virtual file does not exist: " .. name, 3) end
        return files[name]
    end
    local api = {}
    api.readfile = function(name) return read(normalize(name)) end
    api.writefile = function(name, body) write(normalize(name), body) end
    api.appendfile = function(name, body)
        name = normalize(name)
        if type(body) ~= "string" then error("Virtual file contents must be a string", 2) end
        if #(files[name] or "") + #body > MAX_FILE then limit("file-bytes", MAX_FILE, #(files[name] or "") + #body) end
        write(name, (files[name] or "") .. body)
    end
    api.isfile = function(name) return files[normalize(name)] ~= nil end
    api.isfolder = function(name) return directories[normalize(name, true)] == true end
    api.makefolder = function(name) folder(normalize(name)) end
    api.delfile = function(name)
        name = normalize(name)
        local body = read(name)
        files[name], totalBytes, nodes = nil, totalBytes - #body, nodes - 1
    end
    api.delfolder = function(name)
        name = normalize(name)
        if not directories[name] then error("Virtual directory does not exist", 2) end
        local prefix = name .. "/"
        for file, body in pairs(files) do
            if file:sub(1, #prefix) == prefix then
                files[file], totalBytes, nodes = nil, totalBytes - #body, nodes - 1
            end
        end
        for directory in pairs(directories) do
            if directory == name or directory:sub(1, #prefix) == prefix then directories[directory], nodes = nil, nodes - 1 end
        end
    end
    api.listfiles = function(name)
        name = normalize(name, true)
        if not directories[name] then error("Virtual directory does not exist", 2) end
        local result = {}
        for file in pairs(files) do if parent(file) == name then result[#result + 1] = file end end
        for directory in pairs(directories) do
            if directory ~= "" and parent(directory) == name then result[#result + 1] = directory end
        end
        table.sort(result)
        return result
    end
    api.loadfile = function(name)
        name = normalize(name)
        if files[name] == nil then return nil, "Virtual file does not exist: " .. name end
        return compile(read(name), "@" .. name, "virtual-file")
    end
    api.dofile = function(name)
        local fn, err = api.loadfile(name)
        if not fn then error(err, 2) end
        return fn()
    end
    local wrapped = {}
    local replayReady = false
    local function seedReplay()
        if replayReady then return end
        replayReady = true
        for _, path in ipairs(initial) do
            local directory = parent(path)
            if directory ~= "" then Trace.replay("makefolder(" .. Dumper.serialize(directory) .. ")") end
            Trace.replay("writefile(" .. Dumper.arguments(table.pack(path, Config.fileMap[path])) .. ")")
        end
    end
    local mutating = { writefile = true, appendfile = true, delfile = true, makefolder = true, delfolder = true }
    for name, fn in pairs(api) do
        wrapped[name] = function(...)
            operations += 1
            Trace.call("filesystem", name, table.pack(...))
            local result = table.pack(fn(...))
            if Dumper and Dumper.active and mutating[name] then
                seedReplay()
                Trace.replay(name .. "(" .. Dumper.arguments(table.pack(...)) .. ")")
            end
            return table.unpack(result, 1, result.n)
        end
    end
    return wrapped, function()
        local contents = {}
        for name, body in pairs(files) do contents[#contents + 1] = { path = name, bytes = #body } end
        table.sort(contents, function(a, b) return a.path < b.path end)
        return { storage = "memory", files = contents, bytes = totalBytes, nodes = nodes, operations = operations,
            fileByteLimit = MAX_FILE, byteLimit = MAX_TOTAL, nodeLimit = MAX_NODES }
    end
end

return makeFilesystem
