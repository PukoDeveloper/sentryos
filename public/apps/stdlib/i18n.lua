local current, fallback, packs, callbacks = "zh-TW", "zh-TW", {}, {}
if OS and OS.env and OS.env.getVariable then
  local result = OS.env.getVariable("SYSTEM_LANG")
  if result and result.success and result.data then current = result.data end
end
local M = {}
local function interpolate(text, params)
  for key, value in pairs(params or {}) do
    local pattern = ("{{" .. key .. "}}"):gsub("([^%w])", "%%%1")
    text = text:gsub(pattern, function() return tostring(value) end)
  end
  return text
end
local function lookup(key)
  local text = packs[current] and packs[current][key]
  if text == nil or text == false or text == "" then text = packs[fallback] and packs[fallback][key] end
  if text == false or text == "" then return nil end
  return text
end
function M.register(pack)
  if type(pack) ~= "table" and type(pack) ~= "userdata" then return end
  for locale, dict in pairs(pack) do
    if type(dict) == "table" or type(dict) == "userdata" then
      packs[locale] = packs[locale] or {}
      for key, value in pairs(dict) do packs[locale][key] = value end
    end
  end
end
function M.t(key, params) return interpolate(lookup(key) or key, params) end
function M.tp(key, count, params)
  local text = lookup(count == 1 and key or key .. "_plural") or lookup(key) or key
  local merged = { count = count }
  for k, v in pairs(params or {}) do merged[k] = v end
  return interpolate(text, merged)
end
function M.has(key)
  return (packs[current] and packs[current][key] ~= nil) or (packs[fallback] and packs[fallback][key] ~= nil) or false
end
function M.locale() return current end
function M.setLocale(locale)
  if type(locale) ~= "string" or locale == current then return end
  local previous = current
  current = locale
  local errors = {}
  for _, callback in ipairs(callbacks) do
    local ok, message = pcall(callback, { locale = locale, previous = previous })
    if not ok then errors[#errors + 1] = tostring(message) end
  end
  if #errors > 0 then error("stdlib/i18n: locale callback failed: " .. table.concat(errors, "; ")) end
end
function M.registeredLocales()
  local result = {}
  for locale in pairs(packs) do result[#result + 1] = locale end
  return result
end
function M.onChange(fn) if type(fn) == "function" then callbacks[#callbacks + 1] = fn end end
function M.off(fn)
  for i = #callbacks, 1, -1 do if callbacks[i] == fn then table.remove(callbacks, i) end end
end
if OS and OS.subscribe then
  local result = OS.subscribe("language.changed")
  if not result or not result.success then
    error("stdlib/i18n: language.changed subscription failed: " .. tostring(result and result.error or "UnknownError"))
  end
end
local original = onEvent
function onEvent(channel, payload)
  if channel == "language.changed" and payload then M.setLocale(payload.locale) end
  if original then original(channel, payload) end
end

I18n = M
return M
