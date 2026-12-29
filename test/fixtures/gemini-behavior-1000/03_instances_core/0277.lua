local success = pcall(function()
    local x = Instance.new("IntValue")
    x.Value = 104
    assert(x.Value == 104)
    x.Value += 7
    assert(x.Value == 111)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
