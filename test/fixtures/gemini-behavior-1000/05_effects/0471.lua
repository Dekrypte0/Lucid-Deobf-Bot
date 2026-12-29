local success = pcall(function()
    local x = Instance.new("Fire")
    x.Heat = 13
    x.Size = 10
    x.Enabled = true
    assert(x.Heat == 13)
    assert(x.Size == 10)
    assert(x.Enabled == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
