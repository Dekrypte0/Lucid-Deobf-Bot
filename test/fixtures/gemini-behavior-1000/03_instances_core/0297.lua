local success = pcall(function()
    local x = Instance.new("IntValue")
    x.Value = 130
    assert(x.Value == 130)
    x.Value += 7
    assert(x.Value == 137)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
