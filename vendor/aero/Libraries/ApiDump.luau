--!nocheck
-- aero ApiDump core: loads core/io/apidump.json (the dumped Roblox API) and
-- exposes class/member lookups for LOGGER 1.2 (mock fidelity, renamer, comments).
local fs = require("@lune/fs")
local serde = require("@lune/serde")

local ApiDump = {}
local class_members = {}
local class_superclass = {}
local class_tags = {}
setmetatable(class_members, {
    __index = function(t, className)
        local members = {}
        rawset(t, className, members)
        return members
    end,
})

local function ReadApiDump(extra)
    local candidates = {
        "core/io/apidump.json",
        "./core/io/apidump.json",
        "aero/core/io/apidump.json",
        "aero-v3/core/io/apidump.json",
    }
    if type(extra) == "string" then
        table.insert(candidates, 1, extra)
    end
    for _, path in ipairs(candidates) do
        local ok, content = pcall(fs.readFile, path)
        if ok and type(content) == "string" and #content > 0 then
            return content, path
        end
    end
    return nil
end

local function ParseFallback(content)
    local classes = {}
    for members_json, class_name, superclass in content:gmatch(
        '"Members"%s*:%s*(%b[]).-"Name"%s*:%s*"([^"\\]*)"%s*,%s*"Superclass"%s*:%s*"([^"\\]*)"'
    ) do
        local members = {}
        for member_type, member_name in members_json:gmatch(
            '"MemberType"%s*:%s*"([^"\\]*)".-"Name"%s*:%s*"([^"\\]*)"'
        ) do
            members[#members + 1] = { MemberType = member_type, Name = member_name }
        end
        classes[#classes + 1] = { Name = class_name, Superclass = superclass, Members = members }
    end
    return { Classes = classes }
end

-- Drop corrupted duplicate-key lines and close a truncated document at the
-- last complete object/array so serde can still decode everything before it.
function ApiDump.RepairJson(content)
    content = content:gsub('\n[ \t]*"[ \t]+"Name":[^\n]*', "")
    local stack, depth = {}, 0
    local lastClose, lastDepth = 0, 0
    local pos, len = 1, #content
    while pos <= len do
        local at = string.find(content, '["{}%[%]]', pos)
        if not at then break end
        local ch = string.sub(content, at, at)
        if ch == '"' then
            local scan = at + 1
            local closed = false
            while true do
                local q = string.find(content, '["\\]', scan)
                if not q then break end
                if string.sub(content, q, q) == "\\" then
                    scan = q + 2
                else
                    pos = q + 1
                    closed = true
                    break
                end
            end
            if not closed then break end
        elseif ch == "{" or ch == "[" then
            depth += 1
            stack[depth] = ch
            pos = at + 1
        else
            depth -= 1
            if depth < 0 then break end
            lastClose, lastDepth = at, depth
            pos = at + 1
        end
    end
    if depth == 0 and lastClose == len then return content end
    local parts = { string.sub(content, 1, lastClose) }
    for i = lastDepth, 1, -1 do
        parts[#parts + 1] = stack[i] == "{" and "}" or "]"
    end
    return table.concat(parts, "\n")
end

local Loaded = false
function ApiDump.Load(extraPath)
    if Loaded then return ApiDump.ClassCount > 0 end
    Loaded = true
    ApiDump.ClassCount = 0
    local content, path = ReadApiDump(extraPath)
    if not content then
        ApiDump.Source = nil
        return false
    end
    ApiDump.Source = path
    local ok, dump = pcall(serde.decode, "json", content)
    if not ok or type(dump) ~= "table" or type(dump.Classes) ~= "table" then
        -- The shipped dump can be truncated/corrupted; repair it in memory so
        -- tags, value types and return types survive (regex fallback loses them).
        local repaired = ApiDump.RepairJson(content)
        ok, dump = pcall(serde.decode, "json", repaired)
        ApiDump.Repaired = ok
        if not ok or type(dump) ~= "table" or type(dump.Classes) ~= "table" then
            dump = ParseFallback(content)
        end
    end
    for _, class_data in ipairs(dump.Classes or {}) do
        local className = class_data.Name
        if type(className) ~= "string" then continue end
        class_superclass[className] = class_data.Superclass
        local tags = {}
        for _, tag in ipairs(class_data.Tags or {}) do
            if type(tag) == "string" then tags[tag] = true end
        end
        class_tags[className] = tags
        local members = {}
        for _, member in ipairs(class_data.Members or {}) do
            if type(member.Name) ~= "string" then continue end
            local readonly, notscriptable, deprecated = false, false, false
            for _, tag in ipairs(member.Tags or {}) do
                if tag == "ReadOnly" then readonly = true end
                if tag == "NotScriptable" then notscriptable = true end
                if tag == "Deprecated" then deprecated = true end
            end
            members[member.Name] = {
                Type = member.MemberType,
                ReadOnly = readonly,
                NotScriptable = notscriptable,
                Deprecated = deprecated,
                ValueType = member.ValueType,
                ReturnType = member.ReturnType,
                Parameters = member.Parameters,
            }
        end
        class_members[className] = members
        ApiDump.ClassCount += 1
    end
    -- Hardcoded augmentations carried over from LOGGER V1 (main.luau) for
    -- classes/members that the dump does not list.
    ApiDump._Augment()
    ApiDump.BuildIndex()
    -- enums: names + item-name sets, for Enum.X validity and enum-string property values
    local EnumSet, EnumItems = {}, {}
    for _, enum_data in ipairs(dump.Enums or {}) do
        local EnumName = enum_data.Name
        if type(EnumName) == "string" then
            EnumSet[EnumName] = true
            local Items = {}
            for _, item in ipairs(enum_data.Items or {}) do
                if type(item.Name) == "string" then Items[item.Name] = item.Value or 0 end
            end
            EnumItems[EnumName] = Items
        end
    end
    ApiDump.EnumSet = EnumSet
    ApiDump.EnumItems = EnumItems
    ApiDump.EnumCount = 0
    for _ in pairs(EnumSet) do ApiDump.EnumCount += 1 end
    dump, content = nil, nil
    pcall(collectgarbage, "collect")
    return ApiDump.ClassCount > 0
end

function ApiDump._Augment()
    class_superclass["InternalSyncService"] = "Instance"
    class_members["InternalSyncService"] = {}
    class_superclass["AuroraHandle"] = "Object"
    class_members["AuroraHandle"] = {}
    class_superclass["AuroraScript"] = "LuaSourceContainer"
    class_members["AuroraScript"] = {}
    class_superclass["AuroraScriptService"] = "Instance"
    class_members["AuroraScriptService"] = {}
    class_superclass["InternalSyncItem"] = "Instance"
    class_members["InternalSyncItem"] = {}
    class_superclass["ConversationalAIAcceptanceService"] = "Instance"
    class_members["ConversationalAIAcceptanceService"] = {}
    class_superclass["AuroraService"] = "Instance"
    class_members["AuroraService"] = {}
    class_superclass["EmotesPages"] = "InventoryPages"
    class_members["EmotesPages"] = {}
    class_members["WrapLayer"]["TemporaryReferenceId"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {🛠️AvatarAppearance} {RobloxEngine}" } }
    class_members["BevelMesh"]["Bulge"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["BevelMesh"]["Bevel"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["MeshPart"]["RenderFidelityReplicate"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "RenderFidelity" } }
    class_members["MeshPart"]["MeshID"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["MeshPart"]["InitialSize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Vector3 {🛠️Basic} {RobloxEngine}" } }
    class_members["MeshPart"]["AlternateMeshHash"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Basic} {RobloxEngine}" } }
    class_members["MeshPart"]["PhysicsData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {🛠️Basic} {RobloxEngine}" } }
    class_members["MeshPart"]["VertexCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Basic} {RobloxEngine}" } }
    class_members["MeshPart"]["SolidMeshHolder"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "NetAssetRef" } }
    class_members["RolloutValidation"]["ThirdSharedString"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {RobloxEngine}" } }
    class_members["RolloutValidation"]["SecondSharedExpectedValue"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["RolloutValidation"]["GenerationStrategy"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["RolloutValidation"]["FirstSharedString"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {RobloxEngine}" } }
    class_members["RolloutValidation"]["AdditionalFluffTwo"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["RolloutValidation"]["FirstBinaryExpectedValue"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["RolloutValidation"]["ThirdBinaryString"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["RolloutValidation"]["ThirdBinaryExpectedValue"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["RolloutValidation"]["CreationVersion"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["RolloutValidation"]["AdditionalFluffOne"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["RolloutValidation"]["ThirdSharedExpectedValue"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["RolloutValidation"]["SecondBinaryExpectedValue"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["RolloutValidation"]["SecondBinaryString"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["RolloutValidation"]["AdditionalFluffThree"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["RolloutValidation"]["FirstBinaryString"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["RolloutValidation"]["SecondSharedString"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {RobloxEngine}" } }
    class_members["RolloutValidation"]["FirstSharedExpectedValue"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["WeldConstraint"]["State"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["WeldConstraint"]["CFrame1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["WeldConstraint"]["CFrame0"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["WeldConstraint"]["Part0Internal"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BasePart" } }
    class_members["WeldConstraint"]["Part1Internal"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BasePart" } }
    class_members["Folder"]["ReplicatedGuiInsertionOrder"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["EditableService"]["EditableStatus"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "EditableStatus {RobloxEngine}" } }
    class_members["BallSocketConstraint"]["MaxFrictionTorqueXml"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Accoutrement"]["BackendAccoutrementState"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["PartOperationAsset"]["ChildData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["PartOperationAsset"]["MeshData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["LuaSourceContainer"]["CachedRemoteSource"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["LuaSourceContainer"]["isPlayerScript"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["LuaSourceContainer"]["CachedRemoteSourceLoadState"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["LuaSourceContainer"]["HasAssociatedDrafts"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["LuaSourceContainer"]["ScriptGuid"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["LuaSourceContainer"]["SandboxedSource"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["LuaSourceContainer"]["IsDifferentFromFileSystem"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["SkateboardPlatform"]["MoveState"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "MoveState" } }
    class_members["AnimationRigData"]["transform"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["AnimationRigData"]["name"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["AnimationRigData"]["label"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["AnimationRigData"]["parent"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["AnimationRigData"]["postTransform"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["AnimationRigData"]["preTransform"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["TextLabel"]["Confidential"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️UI} {RobloxEngine}" } }
    class_members["BaseWrap"]["HSRMeshIdData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {🛠️AvatarAppearance} {RobloxEngine}" } }
    class_members["BaseWrap"]["HSRData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {🛠️AvatarAppearance} {RobloxEngine}" } }
    class_members["BaseWrap"]["ImportInProcess"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["BaseWrap"]["TemporaryCageMeshId"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {🛠️AvatarAppearance} {RobloxEngine}" } }
    class_members["TeamCreateData"]["InitialCameraCFrame"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "CFrame {RobloxEngine}" } }
    class_members["AudioDeviceInput"]["AccessList"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {🛠️Audio | Input} {RobloxEngine}" } }
    class_members["MaterialVariant"]["TexturePack"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["MaterialVariant"]["AvgMetalness"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["MaterialVariant"]["AvgRoughness"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Decal"]["TexturePackMetadata"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {🛠️Basic} {RobloxEngine}" } }
    class_members["TerrainDetail"]["TexturePack"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["Clothing"]["Outfit2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["Clothing"]["Outfit1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["ScriptDebugger"]["ScriptGuid"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["ScriptDebugger"]["CoreScriptIdentifier"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["Smoke"]["opacity_xml"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Smoke"]["size_xml"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Smoke"]["riseVelocity_xml"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["AvatarAbilityRules"]["EnableStumbling"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["UserGameSettings"]["ComputerMovementChanged"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["UserGameSettings"]["CompletedTutorials"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["UserGameSettings"]["TouchMovementChanged"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["UserGameSettings"]["gaID"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["UserGameSettings"]["ComputerCameraMovementChanged"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["UserGameSettings"]["TouchCameraMovementChanged"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["MetaBreakpointContext"]["ContextDataInternal"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["AudioPlayer"]["IsMutedForCapture"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["HopperBin"]["Command"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["HopperBin"]["TextureName"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["IntConstrainedValue"]["value"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["TextButton"]["Confidential"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️UI} {RobloxEngine}" } }
    class_members["ViewportFrame"]["CameraFieldOfView"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["ViewportFrame"]["CameraCFrame"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["VideoPlayer"]["PlayingReplicating"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["AnimationNodeDefinition"]["InputPinData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["TextSource"]["UserIdReplicated"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["NetworkSettings"]["OutboundNetworkMaxDelayMs"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Network} {NotAccessible}" } }
    class_members["NetworkSettings"]["OpenCertManagerDialog"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Network} {NotAccessible}" } }
    class_members["NetworkSettings"]["NetworkEmulationEnabled"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Network} {NotAccessible}" } }
    class_members["NetworkSettings"]["InboundNetworkMaxDelayMs"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Network} {NotAccessible}" } }
    class_members["Model"]["NeedsPivotMigration"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Model"]["SlimHash"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {RobloxEngine}" } }
    class_members["Model"]["WorldPivotData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["Model"]["ModelMeshCFrame"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["Model"]["SlimAnimationTarget"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SlimAnimationDataEntity" } }
    class_members["Model"]["ModelMeshSize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["Model"]["ScaleFactor"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Model"]["ModelMeshData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString" } }
    class_members["Model"]["LodEntity"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "LodDataEntity" } }
    class_members["DoubleConstrainedValue"]["value"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["AnimationClip"]["GuidBinaryString"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["ValueCurve"]["ValuesAndTimes"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["UnvalidatedAssetService"]["CachedData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["UIListLayout"]["VerticalPadding"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "UDim" } }
    class_members["UIListLayout"]["HorizontalPadding"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "UDim" } }
    class_members["RocketPropulsion"]["Active"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["TerrainRegion"]["SmoothGrid"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["TerrainRegion"]["ExtentsMax"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Vector3int16" } }
    class_members["TerrainRegion"]["GridV3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["TerrainRegion"]["ExtentsMin"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Vector3int16" } }
    class_members["TriangleMeshPart"]["AeroMeshData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {🛠️Basic} {RobloxEngine}" } }
    class_members["TriangleMeshPart"]["FluidFidelityInternal"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "FluidFidelity {🛠️Basic} {RobloxEngine}" } }
    class_members["TriangleMeshPart"]["PhysicalConfigData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {🛠️Basic} {RobloxEngine}" } }
    class_members["TriangleMeshPart"]["ConvexDecompHolder"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "NetAssetRef {🛠️Basic} {RobloxEngine}" } }
    class_members["TriangleMeshPart"]["InertiaMigrated"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Basic} {RobloxEngine}" } }
    class_members["FloatCurve"]["ValuesAndTimes"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["FaceControls"]["InternalOverrideFACSData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {🛠️Animation} {RobloxEngine}" } }
    class_members["CustomEvent"]["PersistedCurrentValue"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["VideoFrame"]["PlayingReplicating"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["VideoFrame"]["TimePositionReplicating"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["TextChatMessage"]["Verified"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Chat} {RobloxEngine}" } }
    class_members["DataModel"]["ForceR15"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["DataModel"]["R15CollisionType"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "R15CollisionType {RobloxEngine}" } }
    class_members["DataModel"]["GameAvatarType"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "GameAvatarType {RobloxEngine}" } }
    class_members["Workspace"]["MoverConstraintRootBehavior"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "MoverConstraintRootBehaviorMode" } }
    class_members["Workspace"]["CollisionGroups"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["Workspace"]["CollisionGroupData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["Workspace"]["ExplicitAutoJoints"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Workspace"]["SignalBehavior2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "SignalBehavior" } }
    class_members["Workspace"]["DataModelPlaceVersion"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Workspace"]["TerrainWeldsFixed"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Workspace"]["StreamingPauseMode"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "StreamingPauseMode" } }
    class_members["Workspace"]["ConvexDecompCompressed"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["TextBox"]["Confidential"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️UI} {RobloxEngine}" } }
    class_members["TextBox"]["LocalizedPlaceholderText"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {🛠️UI} {RobloxEngine}" } }
    class_members["Annotation"]["MessageId"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["TrussPart"]["style"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "Style" } }
    class_members["ArcHandles"]["MouseDragConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["ArcHandles"]["MouseButton1DownConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["ArcHandles"]["MouseEnterConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["ArcHandles"]["MouseLeaveConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["ArcHandles"]["MouseButton1UpConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["AuroraScriptObject"]["MaxFrequency"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Players"]["ServerGitHash"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {🛠️Players} {RobloxEngine}" } }
    class_members["Players"]["ServerLogPrefix"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {🛠️Players} {RobloxEngine}" } }
    class_members["Terrain"]["ClusterGridV2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["Terrain"]["SmoothGrid"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["Terrain"]["AcquisitionMethod"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "TerrainAcquisitionMethod" } }
    class_members["Terrain"]["ClusterGridV3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["Terrain"]["PhysicsGrid"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["Terrain"]["ClusterGrid"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["StyleDerive"]["Index"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Fire"]["size_xml"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Fire"]["heat_xml"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["StyleRule"]["PropertyTransitionsSerialize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["StyleRule"]["Index"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["StyleRule"]["PropertiesSerialize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["Studio"]["CameraSpeedLockDefault"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["BinaryStringValue"]["Value"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["StarterPlayer"]["AvatarJointUpgrade_SerializedRollout"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "RolloutState" } }
    class_members["StarterPlayer"]["LoadCharacterLayeredClothing"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "LoadCharacterLayeredClothing" } }
    class_members["GuiBase2d"]["ActiveQueryNames"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["GuiBase2d"]["ReplicatedInsertionOrder"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️UI} {RobloxEngine}" } }
    class_members["PartOperation"]["ComponentIndex"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["MeshData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["InitialSize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Vector3 {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["ChildData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["SolidMeshHolder"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "NetAssetRef" } }
    class_members["PartOperation"]["MeshData2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["ManifoldMesh_DEPRECATED"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["AssetId"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["PhysicsData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["DCDPropertyData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "CSGPropertyData {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["FormFactor"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "FormFactor {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["SerializedOperationGraph"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString" } }
    class_members["PartOperation"]["ChildData2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["PartOperation"]["OffCentered"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["SlimAnimationDataEntity"]["SlimReplicationTimestampSec"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["SlimAnimationDataEntity"]["Handle"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["SlimAnimationDataEntity"]["EntitySource"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Instance? {RobloxEngine}" } }
    class_members["SlimAnimationDataEntity"]["NumBones"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["SlimAnimationDataEntity"]["IsSlimEnabled"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["RotationCurve"]["ValuesAndTimes"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["HumanoidDescription"]["EquippedEmotesDataInternal"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["HumanoidDescription"]["EmotesDataInternal"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["EditableMesh"]["MeshData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString {🛠️DynamicGeneration} {RobloxEngine}" } }
    class_members["EditableMesh"]["SkinningEnabled"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["EditableMesh"]["IsReplicatedCopy"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️DynamicGeneration} {RobloxEngine}" } }
    class_members["MarkerCurve"]["ValuesAndTimes"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["HiddenSurfaceRemovalAsset"]["HSRMeshIdData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["HiddenSurfaceRemovalAsset"]["HSRData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["Motor6D"]["ReplicateCurrentOffset6D"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Vector3 {🛠️Physics} {RobloxEngine}" } }
    class_members["Motor6D"]["ReplicateCurrentAngle6D"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Vector3 {🛠️Physics} {RobloxEngine}" } }
    class_members["PlayerGui"]["InputBindingMappingsRaw"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["FunctionalTest"]["AllowSleep"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["FunctionalTest"]["PhysicsEnvironmentalThrottle"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["FunctionalTest"]["HasMigratedSettingsToTestService"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["FunctionalTest"]["Timeout"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["FunctionalTest"]["Is30FpsThrottleEnabled"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["BasePart"]["CollisionGroupReplicate"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["BasePart"]["ReplicationPV"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "ReplicationPV {RobloxEngine}" } }
    class_members["BasePart"]["DraggingV1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["BasePart"]["NetworkOwnershipRule"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "NetworkOwnership" } }
    class_members["BasePart"]["LocalSimulationValidation"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["BasePart"]["PhysicsRepRootPart"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BasePart? {RobloxEngine}" } }
    class_members["BasePart"]["Color3uint8"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Color3uint8" } }
    class_members["BasePart"]["size"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["BasePart"]["siz"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["BasePart"]["MaterialVariantSerialized"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["BasePart"]["NetworkIsSleeping"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["BasePart"]["NetworkOwnerV3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SystemAddress" } }
    class_members["Handles"]["MouseDragConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Handles"]["MouseButton1DownConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Handles"]["MouseEnterConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Handles"]["MouseLeaveConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Handles"]["MouseButton1UpConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Path2D"]["PropertiesSerialize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString" } }
    class_members["Part"]["shap"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "PartType" } }
    class_members["Part"]["shape"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "PartType" } }
    class_members["DebuggerBreakpoint"]["line"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Animator"]["FadeTime4"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["IsPlaying2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["PlaybackSpeed0"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["TimePosition1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["TimePosition0"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightTarget6"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightTarget3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["AnimationId2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["FadeTime7"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["FadeTime2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["FadeTime1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["PlaybackSpeed7"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightTarget2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightCurrent1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["IsPlaying5"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["PlaybackSpeed5"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["PlaybackSpeed6"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Priority4"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "AnimationPriority {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightCurrent0"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["AnimationId3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["IsPlaying6"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["PlaybackSpeed4"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["PlaybackSpeed1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["TimePosition6"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Priority1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "AnimationPriority {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["IsPlaying0"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Looped7"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Priority5"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "AnimationPriority {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Priority7"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "AnimationPriority {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["FadeTime0"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Priority2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "AnimationPriority {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["IsPlaying4"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Looped3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Priority3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "AnimationPriority {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["TimePosition4"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightCurrent2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["TimePosition3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightTarget7"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightCurrent6"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["AnimationId1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["FadeTime3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["AnimationId6"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["AnimationId4"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Looped2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightTarget5"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightTarget4"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightTarget1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["AnimationId0"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["IsPlaying7"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Looped6"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightTarget0"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["FadeTime6"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["TimePosition5"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightCurrent7"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["FadeTime5"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightCurrent5"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Looped1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightCurrent4"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["WeightCurrent3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["TimePosition7"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["TimePosition2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["AnimationId5"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Priority6"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "AnimationPriority {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Priority0"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "AnimationPriority {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["PlaybackSpeed3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["PlaybackSpeed2"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Looped4"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Looped5"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["IsPlaying3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["Looped0"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["IsPlaying1"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["FacsReplicationData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "FacsReplicationData {🛠️Animation} {RobloxEngine}" } }
    class_members["Animator"]["AnimationId7"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Animation} {RobloxEngine}" } }
    class_members["VersionControlService"]["ScriptCollabVersionHistoryEnabled"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["NegateOperation"]["PreviousOperation"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "NegateOperationHiddenHistory {🛠️Basic | CSG} {RobloxEngine}" } }
    class_members["Motor"]["ReplicateCurrentAngle"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {🛠️Physics} {RobloxEngine}" } }
    class_members["DragDetector"]["PhysicalDragClickedPart"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Instance" } }
    class_members["DragDetector"]["PhysicalDragHitPoint"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["DragDetector"]["PhysicalDragTargetFrame"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["DragDetector"]["PhysicalDragIsInVR"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["ModuleScript"]["Confidential"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["Sound"]["IsMutedForCapture"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Sound"]["TimePositionReplicator"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Sound"]["PlayingReplicator"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Sound"]["xmlRead_MaxDistance_3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Sound"]["xmlRead_MinDistance_3"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["LocalizationService"]["GameSourceLanguageId"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["LocalizationService"]["ShouldUseCloudTable"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["LocalizationService"]["LocaleManifest"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["LocalizationTable"]["Contents"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["LocalizationTable"]["IsExemptFromUGCAnalytics"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["LiveScriptingService"]["ServerLiveEditingMode"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "ServerLiveEditingMode" } }
    class_members["GuiButton"]["MouseButton2DownConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiButton"]["MouseButton1ClickConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiButton"]["MouseButton1DownConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiButton"]["MouseButton2UpConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiButton"]["MouseButton2ClickConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiButton"]["MouseButton1UpConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["LodDataEntity"]["EntityData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SharedString" } }
    class_members["LodDataEntity"]["EntityPosition"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["LodDataEntity"]["IsSlimEnabled"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["LodDataEntity"]["SlimReplicationTimestampSec"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["LodDataEntity"]["EntitySource"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Instance" } }
    class_members["LodDataEntity"]["SlimAnimationSource"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "SlimAnimationDataEntity" } }
    class_members["LodDataEntity"]["EntityScale"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["Instance"]["numExpectedDirectChildren"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Instance"]["PropertyStatusStudio"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "PropertyStatus {RobloxEngine}" } }
    class_members["Instance"]["Attributes"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["Instance"]["Tags"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["Instance"]["HistoryId"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "UniqueId {RobloxEngine}" } }
    class_members["Instance"]["DefinesCapabilities"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["Instance"]["AttributesSerialize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["Instance"]["AttributesReplicate"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "string {RobloxEngine}" } }
    class_members["HumanoidRigDescription"]["PelvisRangeMin"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["HumanoidRigDescription"]["RightToesRangeMax"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["HumanoidRigDescription"]["RightToesSize"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "number" } }
    class_members["HumanoidRigDescription"]["LeftToesTposeAdjustment"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["HumanoidRigDescription"]["LeftToesRangeMin"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["HumanoidRigDescription"]["LeftToesRangeMax"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["HumanoidRigDescription"]["RightToesRangeMin"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["HumanoidRigDescription"]["PelvisRangeMax"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["HumanoidRigDescription"]["RightToesTposeAdjustment"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["HumanoidRigDescription"]["PelvisSize"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "number" } }
    class_members["HumanoidRigDescription"]["RightToes"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "Instance" } }
    class_members["HumanoidRigDescription"]["Pelvis"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "Instance" } }
    class_members["HumanoidRigDescription"]["LeftToesSize"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "number" } }
    class_members["HumanoidRigDescription"]["PelvisTposeAdjustment"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["HumanoidRigDescription"]["LeftToes"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "Instance" } }
    class_members["InsertService"]["AllowClientInsertModels"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Humanoid"]["JumpReplicate"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Humanoid"]["Health_XML"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Humanoid"]["InternalOriginalHipHeight"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Humanoid"]["CameraMode"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "CameraMode" } }
    class_members["Humanoid"]["CameraMinDistance"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Humanoid"]["MoveDirectionInternal"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["Humanoid"]["InternalHeadScale"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Humanoid"]["WalkDirection"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["Humanoid"]["CameraMaxDistance"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Humanoid"]["WalkAngleError"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Humanoid"]["Strafe"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Humanoid"]["OverrideDefaultCollisions"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️AvatarAppearance} {RobloxEngine}" } }
    class_members["Humanoid"]["RotationType"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "RotationType {🛠️AvatarAppearance} {RobloxEngine}" } }
    class_members["Humanoid"]["InternalBodyScale"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "Vector3" } }
    class_members["Humanoid"]["NetworkHumanoidState"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "HumanoidStateType" } }
    class_members["HapticEffect"]["Waveform"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "FloatCurve" } }
    class_members["HapticEffect"]["WaveformData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {🛠️Input} {RobloxEngine}" } }
    class_members["Player"]["ChatPrivacyMode"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "ChatPrivacyMode" } }
    class_members["Player"]["InternalCharacterAppearanceLoaded"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Player"]["FollowUserIdReplicated"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Player"]["CameraFrustumRequested"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Players} {RobloxEngine}" } }
    class_members["Player"]["SuperSafeChatReplicate"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Player"]["RawJoinData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {🛠️Players} {RobloxEngine}" } }
    class_members["Player"]["ChararacterRegionId"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "Vector3 {🛠️Players} {RobloxEngine}" } }
    class_members["Player"]["CloudEditCameraCoordinateFrame"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "DataType", Name = "CFrame" } }
    class_members["Player"]["AccountAgeReplicate"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Player"]["MaxSimulationRadius"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["Player"]["CloudEditPlayerActive"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["Player"]["MembershipTypeReplicate"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "MembershipType" } }
    class_members["Player"]["CountryRegionCodeReplicate"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["Player"]["NeedRegionalFallback"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️Players} {RobloxEngine}" } }
    class_members["GuiObject"]["MouseMovedConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiObject"]["DragStoppedConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiObject"]["MouseWheelBackwardConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiObject"]["MouseWheelForwardConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiObject"]["DragBeginConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiObject"]["MouseLeaveConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["GuiObject"]["MouseEnterConnectionCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["MaterialService"]["Use2022MaterialsXml"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["FormFactorPart"]["formFactorRaw"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Enum", Name = "FormFactor" } }
    class_members["StyleQuery"]["ConditionsSerialize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {🛠️UI} {RobloxEngine}" } }
    class_members["EditableImage"]["ImageData"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {🛠️DynamicGeneration} {RobloxEngine}" } }
    class_members["EditableImage"]["IsReplicatedCopy"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {🛠️DynamicGeneration} {RobloxEngine}" } }
    class_members["PackageLink"]["VersionIdSerialize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["PackageLink"]["PackageGuid"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number" } }
    class_members["PackageLink"]["PackageIdSerialize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["PackageLink"]["CanAutoUpdate"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "boolean {RobloxEngine}" } }
    class_members["StudioService"]["ShowPlaceVersionHistoryDialog"] = { Type = "Function" }
    class_members["DataModel"]["ReportInGoogleAnalytics"] = { Type = "Function" }
    class_members["VoiceChatInternal"]["SetSpeakerDevice"] = { Type = "Function" }
    class_members["VoiceChatInternal"]["GetSpeakerDevices"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetImageTransparencyWithByteString"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetSkinnedJointNamesFromMeshId"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateImageTransparencyThresholdTextureID_V2"] = { Type = "Function" }
    class_members["UGCValidationService"]["CompareTextureOverlapTextureId"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateUVValuesInReference"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateCageUVTriangleArea"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetFacsDrivenJointNamesFromMeshId"] = { Type = "Function" }
    class_members["UGCValidationService"]["CompareTextureOverlapByteString"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidatePartBBoxAfterFullFacsFromMeshIds"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetMaxNearbyVerticesCollisions"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateFacialExpressiveness"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateTextureAlphaByteString"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateOverlappingVertices"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateSkinnedMesh"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateTextureAlpha"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetDynamicHeadMeshInactiveControls"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetMeshVertColors"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateMeshVertColors"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetCagingRelevancyMetrics"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateImageTransparencyThresholdTextureID"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateImageTransparencyThresholdByteString_V2"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetTextureSize"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateCageUVCoincident"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetImageTransparencyWithTextureID"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetMeshTriCount"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetEditableImageData"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateEditableImageSize"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateDynamicHeadMesh"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateCageMeshIntersection"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateImageTransparencyThresholdByteString"] = { Type = "Function" }
    class_members["UGCValidationService"]["GetSkinningTransferJointsInfo"] = { Type = "Function" }
    class_members["UGCValidationService"]["ValidateFacialBounds"] = { Type = "Function" }
    class_members["Humanoid"]["ApplyDescriptionClientServer"] = { Type = "Function" }
    class_members["AuroraHandle"]["Destroy"] = { Type = "Function" }
    class_members["AuroraHandle"]["ForEach"] = { Type = "Function" }
    class_members["AuroraScript"]["Source"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["AuroraScript"]["AuroraScriptBindingsSerialize"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "BinaryString {RobloxEngine}" } }
    class_members["AuroraScript"]["LODCriticality"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "number" } }
    class_members["AuroraScript"]["EnableCulling"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["AuroraScript"]["EnableLOD"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["AuroraScript"]["Priority"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "number" } }
    class_members["AuroraScript"]["SignalFired"] = { Type = "Function" }
    class_members["AuroraScript"]["AddTo"] = { Type = "Function" }
    class_members["AuroraScript"]["GetSchema"] = { Type = "Function" }
    class_members["AuroraScript"]["IsOnInstance"] = { Type = "Function" }
    class_members["AuroraScript"]["RemoveFrom"] = { Type = "Function" }
    class_members["AuroraScriptService"]["GetLocalFrameId"] = { Type = "Function" }
    class_members["AuroraScriptService"]["getBehaviorObjects"] = { Type = "Function" }
    class_members["AuroraScriptService"]["getInstancesForBehavior"] = { Type = "Function" }
    class_members["AuroraScriptService"]["FindBinding"] = { Type = "Function" }
    class_members["AuroraScriptService"]["getBehaviors"] = { Type = "Function" }
    class_members["AuroraScriptService"]["FindBindings"] = { Type = "Function" }
    class_members["AuroraScriptService"]["getBehaviorsForInstance"] = { Type = "Function" }
    class_members["AuroraScriptService"]["CreateCollection"] = { Type = "Function" }
    class_members["AuroraScriptService"]["SendMessage"] = { Type = "Function" }
    class_members["InternalSyncItem"]["Enabled"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["InternalSyncItem"]["Path"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Primitive", Name = "string" } }
    class_members["InternalSyncItem"]["Target"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "Instance" } }
    class_members["InternalSyncItem"]["AutoSync"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["ConversationalAIAcceptanceService"]["SendMeshGenActivatedTelemetry"] = { Type = "Function" }
    class_members["ConversationalAIAcceptanceService"]["SendMeshGenPublishedAssetsTelemetry"] = { Type = "Function" }
    class_members["ConversationalAIAcceptanceService"]["SendMeshGenMeshInsertedTelemetry"] = { Type = "Function" }
    class_members["ConversationalAIAcceptanceService"]["SendMeshGenCompletedTelemetry"] = { Type = "Function" }
    class_members["AuroraService"]["InputDropRate"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["AuroraService"]["OutOfOrderInputCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["AuroraService"]["BufferFullInputCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["AuroraService"]["HashRoundingPoint"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "number" } }
    class_members["AuroraService"]["RollbackOffset"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "number" } }
    class_members["AuroraService"]["RCCHeartbeatFPS"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["AuroraService"]["IgnoreRotation"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["AuroraService"]["LockStepIdOffset"] = { Type = "Property", ReadOnly = false, ValueType = { Category = "Class", Name = "boolean" } }
    class_members["AuroraService"]["TooOldInputCount"] = { Type = "Property", ReadOnly = true, ValueType = { Category = "Class", Name = "number {RobloxEngine}" } }
    class_members["AuroraService"]["StepPhysics"] = { Type = "Function" }
    class_members["AuroraService"]["SetIncomingReplicationLag"] = { Type = "Function" }
    class_members["AuroraService"]["GetRemoteWorldStepId"] = { Type = "Function" }
    class_members["AuroraService"]["StopInputRecording"] = { Type = "Function" }
    class_members["AuroraService"]["StopPrediction"] = { Type = "Function" }
    class_members["AuroraService"]["IsInstancePredicted"] = { Type = "Function" }
    class_members["AuroraService"]["GetServerView"] = { Type = "Function" }
    class_members["AuroraService"]["StartPrediction"] = { Type = "Function" }
    class_members["AuroraService"]["ShowDebugVisualizer"] = { Type = "Function" }
    class_members["AuroraService"]["GetWorldStepId"] = { Type = "Function" }
    class_members["AuroraService"]["GetPredictedInstances"] = { Type = "Function" }
    class_members["AuroraService"]["UpdateProperties"] = { Type = "Function" }
    class_members["AuroraService"]["PlayInputRecording"] = { Type = "Function" }
    class_members["AuroraService"]["StartInputRecording"] = { Type = "Function" }
    -- END API DUMP V2 ADDITIONS
    
    local stats_members = class_members["Stats"] or {}
    stats_members.ContactsCount = stats_members.ContactsCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.DataReceiveKbps = stats_members.DataReceiveKbps
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.DataSendKbps = stats_members.DataSendKbps
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.FrameTime = stats_members.FrameTime
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.HeartbeatTime = stats_members.HeartbeatTime
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.HeartbeatTimeMs = stats_members.HeartbeatTimeMs
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.InstanceCount = stats_members.InstanceCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.MemoryTrackingEnabled = stats_members.MemoryTrackingEnabled
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "bool" },
        }
    stats_members.MovingPrimitivesCount = stats_members.MovingPrimitivesCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.PhysicsReceiveKbps = stats_members.PhysicsReceiveKbps
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.PhysicsSendKbps = stats_members.PhysicsSendKbps
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.PhysicsStepTime = stats_members.PhysicsStepTime
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.PhysicsStepTimeMs = stats_members.PhysicsStepTimeMs
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.PrimitivesCount = stats_members.PrimitivesCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.RenderCPUFrameTime = stats_members.RenderCPUFrameTime
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.RenderGPUFrameTime = stats_members.RenderGPUFrameTime
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.SceneDrawcallCount = stats_members.SceneDrawcallCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.SceneTriangleCount = stats_members.SceneTriangleCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.ShadowsDrawcallCount = stats_members.ShadowsDrawcallCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.ShadowsTriangleCount = stats_members.ShadowsTriangleCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.UI2DDrawcallCount = stats_members.UI2DDrawcallCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.UI2DTriangleCount = stats_members.UI2DTriangleCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.UI3DDrawcallCount = stats_members.UI3DDrawcallCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.UI3DTriangleCount = stats_members.UI3DTriangleCount
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "double" },
        }
    stats_members.GetCpuTimeTime = stats_members.GetCpuTimeTime
        or {
            Type = "Function",
            ReturnType = { Category = "Primitive", Name = "double" },
        }
    stats_members.GetMemoryUsageMb = stats_members.GetMemoryUsageMb
        or {
            Type = "Function",
            ReturnType = { Category = "Primitive", Name = "double" },
        }
    stats_members.GetTotalMemoryUsageMb = stats_members.GetTotalMemoryUsageMb
        or {
            Type = "Function",
            ReturnType = { Category = "Primitive", Name = "double" },
        }
    stats_members.GetValue = stats_members.GetValue
        or {
            Type = "Function",
            ReturnType = { Category = "Primitive", Name = "double" },
        }
    stats_members.GetValueString = stats_members.GetValueString
        or {
            Type = "Function",
            ReturnType = { Category = "Primitive", Name = "string" },
        }
    stats_members.GetItemTime = stats_members.GetItemTime
        or {
            Type = "Function",
            ReturnType = { Category = "Primitive", Name = "double" },
        }
    stats_members.GetGlobalDataPacketLoss = stats_members.GetGlobalDataPacketLoss
        or {
            Type = "Function",
            ReturnType = { Category = "Primitive", Name = "double" },
        }
    stats_members.GetGlobalPhysicsPacketLoss = stats_members.GetGlobalPhysicsPacketLoss
        or {
            Type = "Function",
            ReturnType = { Category = "Primitive", Name = "double" },
        }
    stats_members.NetworkStats = stats_members.NetworkStats
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Class", Name = "StatsItem" },
        }
    stats_members.PhysicsStats = stats_members.PhysicsStats
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Class", Name = "StatsItem" },
        }
    stats_members.RenderStats = stats_members.RenderStats
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Class", Name = "StatsItem" },
        }
    stats_members.MemoryStats = stats_members.MemoryStats
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Class", Name = "StatsItem" },
        }
    class_members["Stats"] = stats_members
    local rs_members = class_members["RunService"] or {}
    rs_members.RunState = rs_members.RunState
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Enum", Name = "RunState" },
        }
    rs_members.ClientGitHash = rs_members.ClientGitHash
        or {
            Type = "Property",
            ReadOnly = true,
            ValueType = { Category = "Primitive", Name = "string" },
        }
    class_members["RunService"] = rs_members
    local vcs_members = class_members["VoiceChatService"] or {}
    vcs_members.GetChannelId = { Type = "Function" }
    vcs_members.GetGroupId = { Type = "Function" }
    vcs_members.GetParticipants = { Type = "Function" }
    vcs_members.GetSessionId = { Type = "Function" }
    vcs_members.GetVoiceExperienceId = { Type = "Function" }
    vcs_members.IsContextVoiceEnabled = { Type = "Function" }
    vcs_members.IsVoiceEnabledForUserIdAsync = { Type = "Function" }
    vcs_members.LogPublisherWebRTCStats = { Type = "Function" }
    vcs_members.LogSubscriptionWebRTCStats = { Type = "Function" }
    vcs_members.SubscribeBlock = { Type = "Function" }
    vcs_members.SubscribeRetry = { Type = "Function" }
    vcs_members.SubscribeUnblock = { Type = "Function" }
    vcs_members.LocalPlayerModerated = { Type = "Event" }
    vcs_members.VoiceChatState = {
        Type = "Property",
        ReadOnly = true,
        ValueType = { Category = "Enum", Name = "VoiceChatState" },
    }
    vcs_members.GetAndClearCallFailureMessage = { Type = "Function" }
    vcs_members.GetAudioProcessingSettings = { Type = "Function" }
    vcs_members.GetMicDevices = { Type = "Function" }
    vcs_members.GetSpeakerDevices = { Type = "Function" }
    vcs_members.GetVoiceChatApiVersion = { Type = "Function" }
    vcs_members.GetVoiceChatAvailable = { Type = "Function" }
    vcs_members.IsPublishPaused = { Type = "Function" }
    vcs_members.IsSubscribePaused = { Type = "Function" }
    vcs_members.JoinByGroupId = { Type = "Function" }
    vcs_members.JoinByGroupIdToken = { Type = "Function" }
    vcs_members.Leave = { Type = "Function" }
    vcs_members.PublishPause = { Type = "Function" }
    vcs_members.SetMicDevice = { Type = "Function" }
    vcs_members.SetSpeakerDevice = { Type = "Function" }
    vcs_members.SubscribePause = { Type = "Function" }
    vcs_members.SubscribePauseAll = { Type = "Function" }
    vcs_members.ParticipantsStateChanged = { Type = "Event" }
    vcs_members.PlayerMicActivitySignalChange = { Type = "Event" }
    vcs_members.StateChanged = { Type = "Event" }
    vcs_members.TempSetMicMutedToggleMic = { Type = "Function" }
    class_members["VoiceChatService"] = vcs_members
    local vci_members = class_members["VoiceChatInternal"] or {}
    vci_members.DefaultDistanceAttenuation = {
        Type = "Property",
        ReadOnly = false,
        ValueType = { Category = "Enum", Name = "VoiceChatDistanceAttenuationType" },
    }
    vci_members.EnableDefaultVoice = {
        Type = "Property",
        ReadOnly = false,
        ValueType = { Category = "Primitive", Name = "bool" },
    }
    vci_members.UseAudioApi = {
        Type = "Property",
        ReadOnly = false,
        ValueType = { Category = "Enum", Name = "AudioApiRollout" },
    }
    vci_members.UseNewAudioApi = {
        Type = "Property",
        ReadOnly = false,
        ValueType = { Category = "Primitive", Name = "bool" },
    }
    vci_members.UseNewControlPaths = {
        Type = "Property",
        ReadOnly = false,
        ValueType = { Category = "Primitive", Name = "bool" },
    }
    vci_members.UseNewJoinFlow = {
        Type = "Property",
        ReadOnly = false,
        ValueType = { Category = "Primitive", Name = "bool" },
    }
    vci_members.UseStreamSwitching = {
        Type = "Property",
        ReadOnly = false,
        ValueType = { Category = "Primitive", Name = "bool" },
    }
    vci_members.VoiceChatEnabledForPlaceOnRcc = {
        Type = "Property",
        ReadOnly = false,
        ValueType = { Category = "Primitive", Name = "bool" },
    }
    vci_members.VoiceChatEnabledForUniverseOnRcc = {
        Type = "Property",
        ReadOnly = false,
        ValueType = { Category = "Primitive", Name = "bool" },
    }
    vci_members.GetChatGroupsAsync = { Type = "Function" }
    vci_members.IsVoiceEnabledForUserIdAsync = { Type = "Function" }
    vci_members.getInternalChannelId = { Type = "Function" }
    vci_members.getInternalGroupId = { Type = "Function" }
    vci_members.getInternalPublishPause = { Type = "Function" }
    vci_members.getInternalSessionId = { Type = "Function" }
    vci_members.getInternalSubscribePause = { Type = "Function" }
    vci_members.getInternalSubscribePauseAll = { Type = "Function" }
    vci_members.getInternalVoiceChatApiVersion = { Type = "Function" }
    vci_members.isInternalPublishPaused = { Type = "Function" }
    vci_members.joinVoice = { Type = "Function" }
    vci_members.lastVoiceChatStats = { Type = "Function" }
    vci_members.leaveVoice = { Type = "Function" }
    vci_members.notifyServerACSCleanup = { Type = "Function" }
    vci_members.rejoinVoice = { Type = "Function" }
    class_members["VoiceChatInternal"] = vci_members
    
end

-- member name -> list of classes that declare it (for comments / renamer)
function ApiDump.BuildIndex()
    local index = {}
    for className, members in pairs(class_members) do
        for memberName in pairs(members) do
            local list = index[memberName]
            if not list then
                list = {}
                index[memberName] = list
            end
            list[#list + 1] = className
        end
    end
    for _, list in pairs(index) do
        table.sort(list, function(a, b) return #a < #b or (#a == #b and a < b) end)
    end
    ApiDump.MemberIndex = index
end

function ApiDump.ClassExists(className)
    return type(className) == "string" and rawget(class_members, className) ~= nil
end

function ApiDump.Superclass(className)
    return class_superclass[className]
end

function ApiDump.Tags(className)
    return class_tags[className] or {}
end

function ApiDump.IsService(className)
    local tags = class_tags[className]
    return tags ~= nil and tags.Service == true
end

function ApiDump.IsCreatable(className)
    if not ApiDump.ClassExists(className) then return false end
    local tags = class_tags[className] or {}
    return not (tags.NotCreatable or tags.Service)
end

function ApiDump.IsA(className, target)
    if type(className) ~= "string" or type(target) ~= "string" then return false end
    local cur, guard = className, 0
    while cur and cur ~= "<<<ROOT>>>" and guard < 64 do
        if cur == target then return true end
        cur = class_superclass[cur]
        guard += 1
    end
    return false
end

function ApiDump.Ancestry(className)
    local chain, cur, guard = {}, class_superclass[className], 0
    while cur and cur ~= "<<<ROOT>>>" and guard < 64 do
        chain[#chain + 1] = cur
        cur = class_superclass[cur]
        guard += 1
    end
    return chain
end

function ApiDump.FindMember(className, memberName)
    if type(className) ~= "string" or type(memberName) ~= "string" then return nil end
    local cur, guard = className, 0
    while cur and cur ~= "<<<ROOT>>>" and guard < 64 do
        local members = rawget(class_members, cur)
        if members and members[memberName] then
            return members[memberName], cur
        end
        cur = class_superclass[cur]
        guard += 1
    end
    return nil
end

-- Any class that declares memberName (shortest class name first).
function ApiDump.ClassesWithMember(memberName)
    return (ApiDump.MemberIndex and ApiDump.MemberIndex[memberName]) or {}
end

function ApiDump.TypeName(valueType)
    if type(valueType) ~= "table" then return nil end
    local name = tostring(valueType.Name or "?")
    name = name:gsub("%s*{.*$", "")
    if valueType.Category == "Enum" then return "Enum." .. name end
    return name
end

function ApiDump.IsEnum(EnumName)
    return ApiDump.EnumSet ~= nil and ApiDump.EnumSet[EnumName] == true
end
function ApiDump.IsEnumItem(EnumName, ItemName)
    local Items = ApiDump.EnumItems and ApiDump.EnumItems[EnumName]
    if Items == nil then return nil end
    return Items[ItemName] ~= nil
end

return ApiDump
