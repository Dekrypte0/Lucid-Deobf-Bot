local success = pcall(function()
    local e = Instance.new("BindableFunction")
    e.OnInvoke = function(a, b) return a * b, a + b end
    local x, y = e:Invoke(6, 7)
    assert(x == 42)
    assert(y == 13)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
