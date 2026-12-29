local success = pcall(function()
    local x = Instance.new("TextLabel")
    x.Text = "behavior-9"
    x.TextSize = 23
    x.TextWrapped = true
    x.TextColor3 = Color3.fromRGB(180, 104, 28)
    assert(x.Text == "behavior-9")
    assert(x.TextSize == 23)
    assert(x.TextWrapped == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
