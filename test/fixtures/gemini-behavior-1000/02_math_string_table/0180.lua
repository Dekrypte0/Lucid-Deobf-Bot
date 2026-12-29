local success = pcall(function()
    local t = {z = 8, a = 9, m = 10}
    local seen = 0
    for k, value in pairs(t) do
        assert(type(k) == "string")
        assert(type(value) == "number")
        seen += 1
    end
    assert(seen == 3)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
