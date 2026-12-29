local success = pcall(function()
    local x = Instance.new("StringValue")
    x.Value = "alpha9"
    assert(x.Value == "alpha9")
    x.Value ..= "-beta"
    assert(x.Value == "alpha9-beta")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
