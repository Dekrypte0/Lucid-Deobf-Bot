local success = pcall(function()
    local x = Instance.new("StringValue")
    x.Value = "alpha4"
    assert(x.Value == "alpha4")
    x.Value ..= "-beta"
    assert(x.Value == "alpha4-beta")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
