local success = pcall(function()
    local x = Instance.new("Fire")
    x.Heat = 15
    x.Size = 12
    x.Enabled = true
    assert(x.Heat == 15)
    assert(x.Size == 12)
    assert(x.Enabled == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
