local success = pcall(function()
    local e = Instance.new("BindableFunction")
    e.OnInvoke = function(a, b) return a * b, a + b end
    local x, y = e:Invoke(2, 3)
    assert(x == 6)
    assert(y == 5)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
