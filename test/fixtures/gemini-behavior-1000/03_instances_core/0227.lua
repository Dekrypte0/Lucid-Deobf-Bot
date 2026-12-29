local success = pcall(function()
    local x = Instance.new("IntValue")
    x.Value = 39
    assert(x.Value == 39)
    x.Value += 7
    assert(x.Value == 46)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
