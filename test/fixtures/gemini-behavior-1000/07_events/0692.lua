local success = pcall(function()
    local e = Instance.new("BindableFunction")
    e.OnInvoke = function(a, b) return a * b, a + b end
    local x, y = e:Invoke(11, 12)
    assert(x == 132)
    assert(y == 23)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
