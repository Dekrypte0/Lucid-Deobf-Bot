local success = pcall(function()
    local x = Instance.new("StringValue")
    x.Value = "alpha5"
    assert(x.Value == "alpha5")
    x.Value ..= "-beta"
    assert(x.Value == "alpha5-beta")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
