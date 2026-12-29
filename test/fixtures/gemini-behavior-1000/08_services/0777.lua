local success = pcall(function()
    local s = game:GetService("TweenService")
    local a = s:GetValue(0.8, Enum.EasingStyle.Linear, Enum.EasingDirection.In)
    assert(math.abs(a - 0.8) < 1e-6)
    local b = s:GetValue(0, Enum.EasingStyle.Quad, Enum.EasingDirection.In)
    local c = s:GetValue(1, Enum.EasingStyle.Quad, Enum.EasingDirection.In)
    assert(b == 0 and c == 1)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
