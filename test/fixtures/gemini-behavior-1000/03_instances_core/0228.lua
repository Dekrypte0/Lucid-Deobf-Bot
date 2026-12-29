local success = pcall(function()
    local x = Instance.new("StringValue")
    x.Value = "alpha3"
    assert(x.Value == "alpha3")
    x.Value ..= "-beta"
    assert(x.Value == "alpha3-beta")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
