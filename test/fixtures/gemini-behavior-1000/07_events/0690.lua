local success = pcall(function()
    local done = false
    task.defer(function() done = true end)
    task.wait()
    assert(done == true)
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 690
    assert(caseProbe.Value == 690)
    caseProbe.Value += 1
    assert(caseProbe.Value == 691)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
