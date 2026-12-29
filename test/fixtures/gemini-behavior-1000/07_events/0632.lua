local success = pcall(function()
    local e = Instance.new("BindableFunction")
    e.OnInvoke = function(a, b) return a * b, a + b end
    local x, y = e:Invoke(5, 6)
    assert(x == 30)
    assert(y == 11)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
