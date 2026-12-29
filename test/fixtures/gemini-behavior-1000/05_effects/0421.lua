local success = pcall(function()
    local x = Instance.new("Fire")
    x.Heat = 8
    x.Size = 5
    x.Enabled = false
    assert(x.Heat == 8)
    assert(x.Size == 5)
    assert(x.Enabled == false)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
