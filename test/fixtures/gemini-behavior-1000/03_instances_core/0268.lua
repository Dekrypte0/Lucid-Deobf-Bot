local success = pcall(function()
    local x = Instance.new("StringValue")
    x.Value = "alpha7"
    assert(x.Value == "alpha7")
    x.Value ..= "-beta"
    assert(x.Value == "alpha7-beta")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
