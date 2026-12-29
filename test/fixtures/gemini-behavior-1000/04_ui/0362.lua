local success = pcall(function()
    local x = Instance.new("TextLabel")
    x.Text = "behavior-7"
    x.TextSize = 21
    x.TextWrapped = true
    x.TextColor3 = Color3.fromRGB(140, 24, 164)
    assert(x.Text == "behavior-7")
    assert(x.TextSize == 21)
    assert(x.TextWrapped == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
