local success = pcall(function()
    local x = Instance.new("IntValue")
    x.Value = 13
    assert(x.Value == 13)
    x.Value += 7
    assert(x.Value == 20)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
