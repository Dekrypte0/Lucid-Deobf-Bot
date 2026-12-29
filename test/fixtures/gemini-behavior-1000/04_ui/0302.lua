local success = pcall(function()
    local x = Instance.new("TextLabel")
    x.Text = "behavior-1"
    x.TextSize = 15
    x.TextWrapped = true
    x.TextColor3 = Color3.fromRGB(20, 40, 60)
    assert(x.Text == "behavior-1")
    assert(x.TextSize == 15)
    assert(x.TextWrapped == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
