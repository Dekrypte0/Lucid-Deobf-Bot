local success = pcall(function()
    local t = game:GetService("TweenService")
    local x = Instance.new("NumberValue")
    x.Value = 0
    local tw = t:Create(x, TweenInfo.new(0), {Value = 2})
    tw:Play()
    task.wait()
    assert(math.abs(x.Value - 2) < 1e-6)
    tw:Destroy()
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
