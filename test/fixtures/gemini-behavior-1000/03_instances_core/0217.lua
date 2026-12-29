local success = pcall(function()
    local x = Instance.new("IntValue")
    x.Value = 26
    assert(x.Value == 26)
    x.Value += 7
    assert(x.Value == 33)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
