local success = pcall(function()
    local e = Instance.new("BindableFunction")
    e.OnInvoke = function(a, b) return a * b, a + b end
    local x, y = e:Invoke(10, 11)
    assert(x == 110)
    assert(y == 21)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
