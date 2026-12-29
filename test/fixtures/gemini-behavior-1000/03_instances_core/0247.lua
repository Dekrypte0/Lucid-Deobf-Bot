local success = pcall(function()
    local x = Instance.new("IntValue")
    x.Value = 65
    assert(x.Value == 65)
    x.Value += 7
    assert(x.Value == 72)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
