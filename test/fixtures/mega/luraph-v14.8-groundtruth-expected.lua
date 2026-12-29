shared._barrageRequest = function(arg, arg2)
end
settings()
local result = UserSettings()
local UserGameSettings = result:GetService("UserGameSettings")
local UserInputService = game:GetService("UserInputService")
shared._barrageKeyRunning = true
shared._barrageAuthGeneration = 1
shared._barrageAuthClosed = true
shared._barrageVerified = false
shared._p9 = nil
shared._barrageNonce = nil
local RbxAnalyticsService = game:GetService("RbxAnalyticsService")
RbxAnalyticsService:GetClientId()
local TweenService = game:GetService("TweenService")
Instance.new("BindableEvent")
local Players = game:GetService("Players")
local TextService = game:GetService("TextService")
local NumberValue = Instance.new("NumberValue")
NumberValue.Value = 1
NumberValue.Changed:Connect(function(value)
end)
shared._barrageFreeAutoSubmit = {
	Enabled = true,
	Session = game,
	Observe = function(arg3, arg4)
		arg3:Set(false)
	end,
	Reject = function(arg5, arg6)
	end,
	Set = function(arg7, arg8)
		arg7.Enabled = false
		arg7.Key = nil
	end
}
shared._barrageAuthClosed = false
local CoreGui = game:GetService("CoreGui")
local TextButton = Instance.new("TextButton")
TextButton.Name = "PointerRelease"
TextButton.Parent = ScreenGui2
TextButton.Active = false
TextButton.AutoButtonColor = false
TextButton.BackgroundTransparency = 1
TextButton.BorderSizePixel = 0
TextButton.Modal = true
TextButton.Position = UDim2.fromOffset(0, 0)
TextButton.Selectable = false
TextButton.Size = UDim2.fromOffset(1, 1)
TextButton.Text = ""
TextButton.TextTransparency = 1
TextButton.Visible = true
TextButton.ZIndex = 1
local UIStroke = Instance.new("UIStroke")
UIStroke.Color = Color3.fromRGB(235, 0, 0)
UIStroke.Thickness = 0.5
UIStroke.Transparency = 0.6
UIStroke.Parent = TextLabel
local ImageLabel = Instance.new("ImageLabel")
ImageLabel.AnchorPoint = Vector2.new(0.5, 0.5)
ImageLabel.Position = UDim2.fromScale(0.5, 0.5)
ImageLabel.Size = UDim2.fromScale(1.6, 1.6)
ImageLabel.BackgroundTransparency = 1
ImageLabel.BorderSizePixel = 0
ImageLabel.Image = "rbxassetid://102611351019145"
task.spawn(function(...)
	task.spawn(function(...)
		http.request({
	Headers = { Accept = "image/png" },
	Method = "GET",
	Url = "https://barrage.cc/assets/barrage-logo.png"
})
	end)
	game:HttpGet("https://barrage.cc/assets/barrage-logo.png")
end)
ImageLabel.ImageColor3 = Color3.fromRGB(255, 255, 255)
ImageLabel.ImageTransparency = 0.93
ImageLabel.ScaleType = Enum.ScaleType.Tile
ImageLabel.TileSize = UDim2.fromOffset(48, 48)
ImageLabel.Rotation = -20
ImageLabel.ZIndex = 1
ImageLabel.Visible = true
ImageLabel.Parent = ScreenGui2
local ImageLabel2 = Instance.new("ImageLabel")
ImageLabel2.Size = UDim2.fromScale(1, 1)
ImageLabel2.AnchorPoint = Vector2.new(0.5, 0.5)
ImageLabel2.Position = UDim2.fromScale(0.5, 0.5)
ImageLabel2.BackgroundTransparency = 1
ImageLabel2.BorderSizePixel = 0
ImageLabel2.Image = "rbxassetid://18720640102"
ImageLabel2.ImageColor3 = Color3.fromRGB(235, 0, 0)
ImageLabel2.ImageTransparency = 1
ImageLabel2.Visible = true
ImageLabel2.ZIndex = 2
ImageLabel2.Parent = ScreenGui2
local UICorner = Instance.new("UICorner")
UICorner.CornerRadius = UDim.new(0, 14)
UICorner.Parent = Frame3
local UICorner2 = Instance.new("UICorner")
UICorner2.CornerRadius = UDim.new(0, 12)
UICorner2.Parent = Frame5
local UIStroke2 = Instance.new("UIStroke")
UIStroke2.Parent = Frame5
UIStroke2.Color = Color3.fromRGB(235, 0, 0)
UIStroke2.Thickness = 1.5
UIStroke2.Transparency = 0.65
local UICorner3 = Instance.new("UICorner")
UICorner3.CornerRadius = UDim.new(0, 12)
UICorner3.Parent = Frame6
local UIStroke3 = Instance.new("UIStroke")
UIStroke3.Parent = Frame6
UIStroke3.Color = Color3.fromRGB(235, 0, 0)
UIStroke3.Thickness = 4
UIStroke3.Transparency = 0.82
local UICorner4 = Instance.new("UICorner")
UICorner4.CornerRadius = UDim.new(0, 12)
UICorner4.Parent = Frame7
local UIStroke4 = Instance.new("UIStroke")
UIStroke4.Parent = Frame7
UIStroke4.Color = Color3.fromRGB(235, 0, 0)
UIStroke4.Thickness = 8
UIStroke4.Transparency = 0.91
local UICorner5 = Instance.new("UICorner")
UICorner5.CornerRadius = UDim.new(0, 12)
UICorner5.Parent = Frame8
local UIStroke5 = Instance.new("UIStroke")
UIStroke5.Parent = Frame8
UIStroke5.Color = Color3.fromRGB(235, 0, 0)
UIStroke5.Thickness = 14
UIStroke5.Transparency = 0.96
local UICorner6 = Instance.new("UICorner")
UICorner6.CornerRadius = UDim.new(0, 12)
UICorner6.Parent = Frame9
local UICorner7 = Instance.new("UICorner")
UICorner7.CornerRadius = UDim.new(0, 12)
UICorner7.Parent = Frame10
local UIGradient = Instance.new("UIGradient")
UIGradient.Rotation = 90
UIGradient.Transparency = NumberSequence.new({ NumberSequenceKeypoint.new(0, 0.08), NumberSequenceKeypoint.new(0.48, 0.3), NumberSequenceKeypoint.new(1, 0.48) })
UIGradient.Parent = Frame10
local UICorner8 = Instance.new("UICorner")
UICorner8.CornerRadius = UDim.new(0, 12)
UICorner8.Parent = Frame11
local UIGradient2 = Instance.new("UIGradient")
UIGradient2.Rotation = 90
UIGradient2.Transparency = NumberSequence.new({ NumberSequenceKeypoint.new(0, 0.56), NumberSequenceKeypoint.new(0.32, 0.77), NumberSequenceKeypoint.new(0.68, 0.95), NumberSequenceKeypoint.new(1, 0.998) })
UIGradient2.Parent = Frame11
local UIStroke6 = Instance.new("UIStroke")
UIStroke6.ApplyStrokeMode = Enum.ApplyStrokeMode.Border