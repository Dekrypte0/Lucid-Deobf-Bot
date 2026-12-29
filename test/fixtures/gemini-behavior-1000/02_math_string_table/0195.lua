local success = pcall(function()
    local a = {10, 11, 12, 13}
    local b = table.clone(a)
    assert(b ~= a)
    for i = 1, #a do assert(a[i] == b[i]) end
    b[1] = -1
    assert(a[1] == 10)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
