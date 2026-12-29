local success = pcall(function()
    local e = Instance.new("BindableFunction")
    e.OnInvoke = function(a, b) return a * b, a + b end
    local x, y = e:Invoke(4, 5)
    assert(x == 20)
    assert(y == 9)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
