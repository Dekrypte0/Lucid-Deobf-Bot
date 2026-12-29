local success = pcall(function()
    local e = Instance.new("BindableFunction")
    e.OnInvoke = function(a, b) return a * b, a + b end
    local x, y = e:Invoke(8, 9)
    assert(x == 72)
    assert(y == 17)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
