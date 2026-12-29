local success = pcall(function()
    local done = false
    task.defer(function() done = true end)
    task.wait()
    assert(done == true)
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 680
    assert(caseProbe.Value == 680)
    caseProbe.Value += 1
    assert(caseProbe.Value == 681)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
