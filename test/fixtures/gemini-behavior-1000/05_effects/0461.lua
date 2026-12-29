local success = pcall(function()
    local x = Instance.new("Fire")
    x.Heat = 12
    x.Size = 9
    x.Enabled = false
    assert(x.Heat == 12)
    assert(x.Size == 9)
    assert(x.Enabled == false)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
