local success = pcall(function()
    local e = Instance.new("BindableFunction")
    e.OnInvoke = function(a, b) return a * b, a + b end
    local x, y = e:Invoke(9, 10)
    assert(x == 90)
    assert(y == 19)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
