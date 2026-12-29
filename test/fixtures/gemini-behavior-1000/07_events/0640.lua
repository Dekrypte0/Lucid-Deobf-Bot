local success = pcall(function()
    local done = false
    task.defer(function() done = true end)
    task.wait()
    assert(done == true)
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 640
    assert(caseProbe.Value == 640)
    caseProbe.Value += 1
    assert(caseProbe.Value == 641)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
