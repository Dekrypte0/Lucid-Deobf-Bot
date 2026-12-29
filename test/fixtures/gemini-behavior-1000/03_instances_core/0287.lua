local success = pcall(function()
    local x = Instance.new("IntValue")
    x.Value = 117
    assert(x.Value == 117)
    x.Value += 7
    assert(x.Value == 124)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
