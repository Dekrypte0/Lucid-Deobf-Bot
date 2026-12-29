local success = pcall(function()
    local x = Instance.new("TextLabel")
    x.Text = "behavior-4"
    x.TextSize = 18
    x.TextWrapped = true
    x.TextColor3 = Color3.fromRGB(80, 160, 240)
    assert(x.Text == "behavior-4")
    assert(x.TextSize == 18)
    assert(x.TextWrapped == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
