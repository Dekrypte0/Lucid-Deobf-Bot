local success = pcall(function()
    local x = Instance.new("NumberValue")
    local seen = false
    local c = x.Changed:Connect(function(value) if value == 8 then seen = true end end)
    local tween = game:GetService("TweenService"):Create(x, TweenInfo.new(0), {Value = 8})
    tween:Play()
    task.wait()
    assert(x.Value == 8)
    assert(seen)
    c:Disconnect()
    tween:Destroy()
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
