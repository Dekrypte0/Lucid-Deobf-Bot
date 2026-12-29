local success = pcall(function()
    local x = Instance.new("TextLabel")
    x.Text = "behavior-3"
    x.TextSize = 17
    x.TextWrapped = true
    x.TextColor3 = Color3.fromRGB(60, 120, 180)
    assert(x.Text == "behavior-3")
    assert(x.TextSize == 17)
    assert(x.TextWrapped == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
