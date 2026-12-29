local success = pcall(function()
    local x = Instance.new("UIStroke")
    x.Thickness = 3.0
    x.Transparency = 0.400
    x.ApplyStrokeMode = Enum.ApplyStrokeMode.Border
    assert(x.Thickness == 3.0)
    assert(x.ApplyStrokeMode == Enum.ApplyStrokeMode.Border)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
