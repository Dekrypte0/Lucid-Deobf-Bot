local success = pcall(function()
    local x = Instance.new("Fire")
    x.Heat = 10
    x.Size = 7
    x.Enabled = false
    assert(x.Heat == 10)
    assert(x.Size == 7)
    assert(x.Enabled == false)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
