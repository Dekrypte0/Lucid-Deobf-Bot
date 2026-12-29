local success = pcall(function()
    local x = Instance.new("TextLabel")
    x.Text = "behavior-8"
    x.TextSize = 22
    x.TextWrapped = true
    x.TextColor3 = Color3.fromRGB(160, 64, 224)
    assert(x.Text == "behavior-8")
    assert(x.TextSize == 22)
    assert(x.TextWrapped == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
