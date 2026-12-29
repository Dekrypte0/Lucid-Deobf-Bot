local success = pcall(function()
    local x = Instance.new("Fire")
    x.Heat = 14
    x.Size = 11
    x.Enabled = false
    assert(x.Heat == 14)
    assert(x.Size == 11)
    assert(x.Enabled == false)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
