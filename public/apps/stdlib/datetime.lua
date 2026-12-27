local M = {}
local function value(result)
  if not result or not result.success then return nil end
  return result.data
end
function M.now() return OS.date.now() end
M.timestamp = M.now
function M.fromTimestamp(ms) return tonumber(ms) end
function M.parseISO(text) return value(OS.date.parseISO(tostring(text))) end
local days = { "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday" }
local months = { "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December" }
function M.format(date, pattern)
  local parts = value(OS.date.parts(tonumber(date)))
  if not parts then return "Invalid Date" end
  pattern = pattern or "YYYY-MM-DD HH:mm:ss"
  local replacements = {
    { "YYYY", tostring(parts.year) }, { "MM", string.format("%02d", parts.month) },
    { "DD", string.format("%02d", parts.day) }, { "HH", string.format("%02d", parts.hour) },
    { "mm", string.format("%02d", parts.minute) }, { "ss", string.format("%02d", parts.second) },
    { "SSS", string.format("%03d", parts.millisecond) }, { "month", months[parts.month] },
    { "mon", months[parts.month]:sub(1, 3) }, { "doy", days[parts.weekday + 1] },
    { "dow", days[parts.weekday + 1]:sub(1, 3) },
  }
  for _, replacement in ipairs(replacements) do
    pattern = pattern:gsub(replacement[1], function() return replacement[2] end, 1)
  end
  return pattern
end
function M.formatDuration(ms)
  ms = math.abs(tonumber(ms))
  if ms < 1000 then return tostring(ms) .. "ms" end
  local seconds = math.floor(ms / 1000)
  local minutes, hours, daysCount = math.floor(seconds / 60), math.floor(seconds / 3600), math.floor(seconds / 86400)
  local result = {}
  if daysCount > 0 then result[#result + 1] = daysCount .. "d" end
  if hours % 24 > 0 then result[#result + 1] = (hours % 24) .. "h" end
  if minutes % 60 > 0 then result[#result + 1] = (minutes % 60) .. "m" end
  if seconds % 60 > 0 then result[#result + 1] = (seconds % 60) .. "s" end
  return #result > 0 and table.concat(result, " ") or "0s"
end
function M.toRelative(date, lang)
  local delta = M.now() - date
  local seconds = math.abs(math.floor(delta / 1000 + 0.5))
  local minutes = math.abs(math.floor(math.floor(delta / 1000 + 0.5) / 60 + 0.5))
  local hours = math.abs(math.floor(math.floor(math.floor(delta / 1000 + 0.5) / 60 + 0.5) / 60 + 0.5))
  local dayCount = math.abs(math.floor(math.floor(math.floor(math.floor(delta / 1000 + 0.5) / 60 + 0.5) / 60 + 0.5) / 24 + 0.5))
  local future = delta < 0
  if seconds < 10 then return lang == "en" and "just now" or "剛剛" end
  local n, en, zh
  if seconds < 60 then n, en, zh = seconds, "second", "秒"
  elseif minutes < 60 then n, en, zh = minutes, "minute", "分鐘"
  elseif hours < 24 then n, en, zh = hours, "hour", "小時"
  elseif dayCount < 7 then
    if lang ~= "en" and dayCount == 1 then return future and "明天" or "昨天" end
    n, en, zh = dayCount, "day", "天"
  elseif dayCount < 30 then n, en, zh = math.floor(dayCount / 7 + 0.5), "week", "週"
  elseif dayCount < 365 then n, en, zh = math.floor(dayCount / 30 + 0.5), "month", "個月"
  else n, en, zh = math.floor(dayCount / 365 + 0.5), "year", "年" end
  if lang == "en" then
    local text = n .. " " .. en .. (n > 1 and "s" or "")
    return future and ("in " .. text) or (text .. " ago")
  end
  return n .. " " .. zh .. (future and "後" or "前")
end
function M.startOf(date, unit)
  local result = OS.date.startOf(date, unit)
  if result.success then return result.data end
  if result.error == "InvalidUnit" then return date end
  return nil
end
function M.add(date, amount, unit)
  local result = OS.date.add(date, amount, unit)
  if result.success then return result.data end
  if result.error == "InvalidUnit" then return date end
  return nil
end
function M.diff(a, b, unit)
  local factors = { seconds = 1000, minutes = 60000, hours = 3600000, days = 86400000 }
  return (a - b) / (factors[unit] or 1)
end

DateUtils = M
return M
