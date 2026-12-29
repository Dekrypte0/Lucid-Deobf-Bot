local success = pcall(function()
    local x = Instance.new("IntValue")
    x.Value = 52
    assert(x.Value == 52)
    x.Value += 7
    assert(x.Value == 59)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
