local success = pcall(function()
    local a = {2, 3, 4, 5}
    local b = table.clone(a)
    assert(b ~= a)
    for i = 1, #a do assert(a[i] == b[i]) end
    b[1] = -1
    assert(a[1] == 2)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
