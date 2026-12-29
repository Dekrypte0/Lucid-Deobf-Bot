local success = pcall(function()
    local x = Instance.new("StringValue")
    x.Value = "alpha1"
    assert(x.Value == "alpha1")
    x.Value ..= "-beta"
    assert(x.Value == "alpha1-beta")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
