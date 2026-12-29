local success = pcall(function()
    local e = Instance.new("BindableFunction")
    e.OnInvoke = function(a, b) return a * b, a + b end
    local x, y = e:Invoke(7, 8)
    assert(x == 56)
    assert(y == 15)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
