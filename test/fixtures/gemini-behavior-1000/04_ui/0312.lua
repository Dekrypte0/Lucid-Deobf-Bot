local success = pcall(function()
    local x = Instance.new("TextLabel")
    x.Text = "behavior-2"
    x.TextSize = 16
    x.TextWrapped = true
    x.TextColor3 = Color3.fromRGB(40, 80, 120)
    assert(x.Text == "behavior-2")
    assert(x.TextSize == 16)
    assert(x.TextWrapped == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
