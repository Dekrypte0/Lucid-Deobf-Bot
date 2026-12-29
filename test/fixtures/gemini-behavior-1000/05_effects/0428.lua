local success = pcall(function()
    local x = Instance.new("BlurEffect")
    x.Size = 6
    x.Enabled = true
    assert(x.Size == 6)
    assert(x.Enabled == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
