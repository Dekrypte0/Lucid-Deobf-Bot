local success = pcall(function()
    local x = Instance.new("Folder")
    local seen = nil
    local c = x:GetAttributeChangedSignal("N"):Connect(function() seen = x:GetAttribute("N") end)
    x:SetAttribute("N", 10)
    task.wait()
    assert(seen == 10)
    c:Disconnect()
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
