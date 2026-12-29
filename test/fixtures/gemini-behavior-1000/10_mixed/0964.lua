local success = pcall(function()
    local x = Instance.new("NumberValue")
    local seen = false
    local c = x.Changed:Connect(function(value) if value == 7 then seen = true end end)
    local tween = game:GetService("TweenService"):Create(x, TweenInfo.new(0), {Value = 7})
    tween:Play()
    task.wait()
    assert(x.Value == 7)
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
