local success = pcall(function()
    local x = Instance.new("Vector3Value")
    local a = Vector3.new(9, 10, 11)
    x.Value = a
    assert(x.Value == a)
    x.Value = x.Value * 2
    assert(x.Value == a * 2)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
