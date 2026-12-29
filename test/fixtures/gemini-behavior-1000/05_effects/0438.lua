local success = pcall(function()
    local x = Instance.new("BlurEffect")
    x.Size = 8
    x.Enabled = true
    assert(x.Size == 8)
    assert(x.Enabled == true)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
