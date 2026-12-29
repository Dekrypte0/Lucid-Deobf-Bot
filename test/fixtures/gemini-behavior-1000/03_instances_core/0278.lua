local success = pcall(function()
    local x = Instance.new("StringValue")
    x.Value = "alpha8"
    assert(x.Value == "alpha8")
    x.Value ..= "-beta"
    assert(x.Value == "alpha8-beta")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
