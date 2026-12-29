local success = pcall(function()
    local x = Instance.new("StringValue")
    x.Value = "alpha2"
    assert(x.Value == "alpha2")
    x.Value ..= "-beta"
    assert(x.Value == "alpha2-beta")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
