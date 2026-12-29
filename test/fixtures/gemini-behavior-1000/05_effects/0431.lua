local success = pcall(function()
    local x = Instance.new("Fire")
    x.Heat = 9
    x.Size = 6
    x.Enabled = true
    assert(x.Heat == 9)
    assert(x.Size == 6)
    assert(x.Enabled == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
