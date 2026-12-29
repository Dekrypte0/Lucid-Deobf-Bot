local success = pcall(function()
    local x = Instance.new("Fire")
    x.Heat = 11
    x.Size = 8
    x.Enabled = true
    assert(x.Heat == 11)
    assert(x.Size == 8)
    assert(x.Enabled == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
