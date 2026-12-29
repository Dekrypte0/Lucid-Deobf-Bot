local success = pcall(function()
    local x = Instance.new("TextLabel")
    x.Text = "behavior-6"
    x.TextSize = 20
    x.TextWrapped = true
    x.TextColor3 = Color3.fromRGB(120, 240, 104)
    assert(x.Text == "behavior-6")
    assert(x.TextSize == 20)
    assert(x.TextWrapped == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
