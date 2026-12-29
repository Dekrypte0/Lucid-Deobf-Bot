local success = pcall(function()
    local e = Instance.new("BindableFunction")
    e.OnInvoke = function(a, b) return a * b, a + b end
    local x, y = e:Invoke(3, 4)
    assert(x == 12)
    assert(y == 7)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
