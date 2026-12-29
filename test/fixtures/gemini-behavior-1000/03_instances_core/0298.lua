local success = pcall(function()
    local x = Instance.new("StringValue")
    x.Value = "alpha10"
    assert(x.Value == "alpha10")
    x.Value ..= "-beta"
    assert(x.Value == "alpha10-beta")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
