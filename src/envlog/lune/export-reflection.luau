



local roblox = require("@lune/roblox")
local serde = require("@lune/serde")

local function tagged(kind, fields)
	fields.__type = kind
	return fields
end

local function encodeValue(value)
	local kind = typeof(value)
	if kind == "boolean" or kind == "number" then
		return value
	elseif kind == "string" then
		
		if utf8.len(value) ~= nil then return value end
		return nil
	elseif kind == "EnumItem" then
		local enumName, itemName = tostring(value):match("^Enum%.([^%.]+)%.(.+)$")
		if enumName and itemName then
			return tagged("EnumItem", { enum = enumName, item = itemName })
		end
	elseif kind == "Vector2" or kind == "Vector2int16" then
		return tagged(kind, { x = value.X, y = value.Y })
	elseif kind == "Vector3" or kind == "Vector3int16" then
		return tagged(kind, { x = value.X, y = value.Y, z = value.Z })
	elseif kind == "Color3" then
		return tagged(kind, { r = value.R, g = value.G, b = value.B })
	elseif kind == "UDim" then
		return tagged(kind, { scale = value.Scale, offset = value.Offset })
	elseif kind == "UDim2" then
		return tagged(kind, {
			xScale = value.X.Scale,
			xOffset = value.X.Offset,
			yScale = value.Y.Scale,
			yOffset = value.Y.Offset,
		})
	elseif kind == "CFrame" then
		local components = table.pack(value:GetComponents())
		local values = {}
		for index = 1, components.n do values[index] = components[index] end
		return tagged(kind, { values = values })
	elseif kind == "NumberRange" then
		return tagged(kind, { min = value.Min, max = value.Max })
	elseif kind == "Rect" then
		return tagged(kind, {
			minX = value.Min.X,
			minY = value.Min.Y,
			maxX = value.Max.X,
			maxY = value.Max.Y,
		})
	elseif kind == "Ray" then
		return tagged(kind, {
			ox = value.Origin.X,
			oy = value.Origin.Y,
			oz = value.Origin.Z,
			dx = value.Direction.X,
			dy = value.Direction.Y,
			dz = value.Direction.Z,
		})
	elseif kind == "BrickColor" then
		return tagged(kind, {
			name = value.Name,
			number = value.Number,
			r = value.Color.R,
			g = value.Color.G,
			b = value.Color.B,
		})
	elseif kind == "NumberSequence" then
		local keypoints = {}
		for _, point in value.Keypoints do
			table.insert(keypoints, {
				time = point.Time,
				value = point.Value,
				envelope = point.Envelope,
			})
		end
		return tagged(kind, { keypoints = keypoints })
	elseif kind == "ColorSequence" then
		local keypoints = {}
		for _, point in value.Keypoints do
			table.insert(keypoints, {
				time = point.Time,
				r = point.Value.R,
				g = point.Value.G,
				b = point.Value.B,
			})
		end
		return tagged(kind, { keypoints = keypoints })
	end
	
	
	return nil
end

local database = roblox.getReflectionDatabase()
local snapshot = {
	version = database.Version,
	classes = {},
	enums = {},
}

for _, enumName in database:GetEnumNames() do
	local enum = database:GetEnum(enumName)
	local items = {}
	for itemName, value in enum.Items do items[itemName] = value end
	snapshot.enums[enumName] = items
end

for _, className in database:GetClassNames() do
	local class = database:GetClass(className)
	local entry = {
		super = class.Superclass,
		properties = {},
		defaults = {},
		service = false,
		creatable = true,
	}
	for _, tag in class.Tags do
		if tag == "Service" then entry.service = true end
		if tag == "NotCreatable" then entry.creatable = false end
	end
	for propertyName, property in class.Properties do
		local hidden = property.Scriptability == "None" or property.Scriptability == "Write"
		local tags = {}
		for _, tag in property.Tags do
			tags[#tags + 1] = tag
			if tag == "Hidden" or tag == "NotScriptable" or tag == "WriteOnly" then hidden = true end
		end
		entry.properties[propertyName] = {
			type = property.Datatype,
			scriptability = property.Scriptability,
			tags = tags,
			hidden = hidden,
		}
	end
	for propertyName, value in class.DefaultProperties do
		local property = entry.properties[propertyName]
		if property == nil or not property.hidden then
			local encoded = encodeValue(value)
			if encoded ~= nil then entry.defaults[propertyName] = encoded end
		end
	end
	snapshot.classes[className] = entry
end

print("\30LUNE-REFLECTION-BEGIN\30" .. serde.encode("json", snapshot))
