local success = pcall(function()
    local x = Instance.new("ParticleEmitter")
    x.Rate = 15
    x.Speed = NumberRange.new(5, 7)
    x.Lifetime = NumberRange.new(1.5, 2.5)
    assert(x.Rate == 15)
    assert(x.Speed.Min == 5 and x.Speed.Max == 7)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
