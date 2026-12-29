local success = pcall(function()
    local c = game:GetService("ContextActionService")
    local name = "BehaviorAction10"
    c:BindAction(name, function() return Enum.ContextActionResult.Pass end, false, Enum.KeyCode.F10)
    local info = c:GetBoundActionInfo(name)
    assert(type(info) == "table")
    assert(info.title == nil or type(info.title) == "string")
    c:UnbindAction(name)
    assert(c:GetBoundActionInfo(name) == nil)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
