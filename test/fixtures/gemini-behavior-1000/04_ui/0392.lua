local success = pcall(function()
    local x = Instance.new("TextLabel")
    x.Text = "behavior-10"
    x.TextSize = 24
    x.TextWrapped = true
    x.TextColor3 = Color3.fromRGB(200, 144, 88)
    assert(x.Text == "behavior-10")
    assert(x.TextSize == 24)
    assert(x.TextWrapped == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
