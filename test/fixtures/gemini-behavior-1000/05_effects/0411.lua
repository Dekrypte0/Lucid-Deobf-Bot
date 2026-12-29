local success = pcall(function()
    local x = Instance.new("Fire")
    x.Heat = 7
    x.Size = 4
    x.Enabled = true
    assert(x.Heat == 7)
    assert(x.Size == 4)
    assert(x.Enabled == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
