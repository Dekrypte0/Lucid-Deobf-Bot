local success = pcall(function()
    local x = Instance.new("Fire")
    x.Heat = 6
    x.Size = 3
    x.Enabled = false
    assert(x.Heat == 6)
    assert(x.Size == 3)
    assert(x.Enabled == false)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
