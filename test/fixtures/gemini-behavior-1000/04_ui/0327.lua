local success = pcall(function()
    local x = Instance.new("UIScale")
    x.Scale = 1.3
    assert(math.abs(x.Scale - 1.3) < 1e-9)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
