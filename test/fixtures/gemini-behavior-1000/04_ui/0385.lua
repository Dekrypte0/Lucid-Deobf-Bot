local success = pcall(function()
    local x = Instance.new("UIStroke")
    x.Thickness = 4.5
    x.Transparency = 0.600
    x.ApplyStrokeMode = Enum.ApplyStrokeMode.Border
    assert(x.Thickness == 4.5)
    assert(x.ApplyStrokeMode == Enum.ApplyStrokeMode.Border)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
