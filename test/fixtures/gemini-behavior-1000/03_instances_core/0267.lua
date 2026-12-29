local success = pcall(function()
    local x = Instance.new("IntValue")
    x.Value = 91
    assert(x.Value == 91)
    x.Value += 7
    assert(x.Value == 98)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
