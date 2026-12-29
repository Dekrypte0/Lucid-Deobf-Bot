local success = pcall(function()
    local x = Instance.new("TextLabel")
    x.Text = "behavior-5"
    x.TextSize = 19
    x.TextWrapped = true
    x.TextColor3 = Color3.fromRGB(100, 200, 44)
    assert(x.Text == "behavior-5")
    assert(x.TextSize == 19)
    assert(x.TextWrapped == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
