local success = pcall(function()
    local r = Random.new(1008)
    local a = r:NextInteger(10, 99)
    local b = r:NextNumber(-2, 2)
    local r2 = Random.new(1008)
    assert(a == r2:NextInteger(10, 99))
    assert(math.abs(b - r2:NextNumber(-2, 2)) < 1e-12)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
