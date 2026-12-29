local success = pcall(function()
    local a = Vector3.new(5, 10, 15)
    local b = Vector3.new(2, 3, 4)
    assert(a:Dot(b) == 100)
    local c = a:Cross(b)
    assert(c:Dot(a) == 0)
    assert(c:Dot(b) == 0)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
