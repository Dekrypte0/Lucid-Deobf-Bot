local success = pcall(function()
    local e = Instance.new("BindableFunction")
    local count = 0
    e.OnInvoke = function(x) count += 1 return x + 10 end
    assert(e:Invoke(10) == 20)
    assert(e:Invoke(20) == 30)
    assert(count == 2)
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
