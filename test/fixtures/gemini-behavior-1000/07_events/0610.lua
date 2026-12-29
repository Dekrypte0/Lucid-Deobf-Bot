local success = pcall(function()
    local done = false
    task.defer(function() done = true end)
    task.wait()
    assert(done == true)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
