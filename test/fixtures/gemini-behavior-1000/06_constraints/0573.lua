local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("PrismaticConstraint")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.LimitsEnabled = true
    x.LowerLimit = -8
    x.UpperLimit = 13
    assert(x.LowerLimit == -8)
    assert(x.UpperLimit == 13)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
