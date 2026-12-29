local success = pcall(function()
    local o = Instance.new("ObjectValue")
    local p = Instance.new("Part")
    o.Value = p
    assert(o.Value == p)
    o.Value = nil
    assert(o.Value == nil)
    o:Destroy()
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
