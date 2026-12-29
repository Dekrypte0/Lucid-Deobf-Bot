local success = pcall(function()
    local x = Instance.new("UIScale")
    x.Scale = 1.1
    assert(math.abs(x.Scale - 1.1) < 1e-9)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
