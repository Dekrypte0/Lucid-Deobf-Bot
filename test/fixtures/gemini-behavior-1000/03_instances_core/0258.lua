local success = pcall(function()
    local x = Instance.new("StringValue")
    x.Value = "alpha6"
    assert(x.Value == "alpha6")
    x.Value ..= "-beta"
    assert(x.Value == "alpha6-beta")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
