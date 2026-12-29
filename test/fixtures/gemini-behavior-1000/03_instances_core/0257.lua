local success = pcall(function()
    local x = Instance.new("IntValue")
    x.Value = 78
    assert(x.Value == 78)
    x.Value += 7
    assert(x.Value == 85)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
