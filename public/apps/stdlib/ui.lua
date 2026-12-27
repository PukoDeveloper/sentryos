local UI = {}
if not OS or not OS.ui or not OS.ui.createWindow then
  UI._error = 'stdlib/UI Utils: ui API not available. Ensure the app has "window.create" permission and is of type "Window".'
  function UI.createApp() error(UI._error) end
  _G.UI = UI
  return UI
end

local apps, fallback = {}, {}
local fallbackId = 0
local nativeControls = false
function UI.useNativeComponents()
  if not OS.ui.native then error("stdlib/UI Utils: native UI is not available") end
  nativeControls = true
end
local original = onWindowEvent
local function normalizeNativeEvent(event)
  if nativeControls then
    if event.type == "sl-input" or event.type == "sl-change" then event.type = "change"
    elseif event.type == "sl-focus" then event.type = "focus"
    elseif event.type == "sl-blur" then event.type = "blur" end
  end
  return event
end
function onWindowEvent(event)
  for _, app in ipairs(apps) do
    if not event.windowId or app.windowId == event.windowId then
      local handler = app.handlers[event.controlId] or fallback[event.controlId]
      if handler then handler(normalizeNativeEvent(event)); return end
    end
  end
  if original then original(event) end
end
local function alloc(app)
  if app then return app._allocId() end
  local id = "__ui_" .. fallbackId
  fallbackId = fallbackId + 1
  return id
end
local function handlers(app) return app and app._handlers or fallback end
local function merge(base, overrides)
  if overrides then for k, v in pairs(overrides) do base[k] = v end end
  return base
end
local function mouseEvents(opts)
  return opts and (opts.onClick or opts.onDblClick or opts.onContextMenu)
end
local function bindMouse(id, opts, app)
  local events = {}
  if opts.onClick then events[#events + 1] = "click" end
  if opts.onDblClick then events[#events + 1] = "dblclick" end
  if opts.onContextMenu then events[#events + 1] = "contextmenu" end
  handlers(app)[id] = function(event)
    if event.type == "click" and opts.onClick then opts.onClick(event)
    elseif event.type == "dblclick" and opts.onDblClick then opts.onDblClick(event)
    elseif event.type == "contextmenu" and opts.onContextMenu then opts.onContextMenu(event) end
  end
  return events
end
local function children(tree)
  if type(tree) == "table" and tree[1] ~= nil then return tree end
  if type(tree) == "table" and next(tree) == nil then return OS.array() end
  return { tree }
end
local function array(items)
  if type(items) == "table" and next(items) == nil then return OS.array() end
  return items
end
function UI.createApp(options)
  local state, config = options.state or {}, options.window or options
  local win = {
    title = config.title or options.title or "App",
    width = config.width or options.width or 520,
    height = config.height or options.height or 400,
    x = config.x, y = config.y, style = config.style,
    useDefaultFrame = config.useDefaultFrame, alwaysOnTop = config.alwaysOnTop, resizable = config.resizable,
  }
  local result = OS.ui.createWindow(win)
  if not result.success then error("stdlib/UI Utils: createWindow failed: " .. tostring(result.error)) end
  local appHandlers, counter = {}, 0
  local app = { windowId = result.data, state = state, _handlers = appHandlers }
  function app._allocId()
    local id = "__ui_" .. counter
    counter = counter + 1
    return id
  end
  function app.patch(id, patch) return OS.ui.update(app.windowId, id, patch) end
  function app.remove(id) return OS.ui.remove(app.windowId, id) end
  function app.append(id, nodes) return OS.ui.append(app.windowId, id, children(nodes)) end
  function app.rerender()
    for key in pairs(appHandlers) do appHandlers[key] = nil end
    counter = 0
    return OS.ui.initialize(app.windowId, children(options.render(state, app)), { preserveScroll = true })
  end
  function app.close() return OS.terminateSelf() end
  function app.getSize() return OS.ui.getWindowBounds(app.windowId) end
  function app.setStyle(style) return OS.ui.setWindowStyle(app.windowId, style) end
  function app.showContextMenu(id, x, y, items) return OS.ui.showContextMenu(app.windowId, id, x, y, array(items)) end
  function app.closeContextMenu() return OS.ui.closeContextMenu() end
  apps[#apps + 1] = { windowId = app.windowId, handlers = appHandlers }
  app.rerender()
  return app
end
local function layout(method, defaultStyle, items, style, id, app)
  local events
  if mouseEvents(style) then
    local opts = style
    style = opts.style
    id = opts.id or id or alloc(app)
    events = bindMouse(id, opts, app)
  end
  return OS.ui[method](method == "label" and items or array(items), merge(defaultStyle, style), id, events)
end
function UI.column(items, style, id, app)
  return layout("stack", { flexDirection = "column", gap = "8px" }, items, style, id, app)
end
function UI.row(items, style, id, app)
  return layout("stack", { flexDirection = "row", gap = "8px" }, items, style, id, app)
end
function UI.box(items, style, id, app) return layout("panel", {}, items, style, id, app) end
function UI.spacer(style) return OS.ui.panel(OS.array(), merge({ flex = "1" }, style)) end
function UI.scrollable(items, style) return OS.ui.panel(array(items), merge({ overflow = "auto", flex = "1" }, style)) end
function UI.text(text, style, id, app) return layout("label", {}, text, style, id, app) end
function UI.heading(text, style, id, app)
  return layout("label", { fontSize = "18px", fontWeight = "bold" }, text, style, id, app)
end
function UI.subheading(text, style, id, app)
  return layout("label", { fontSize = "14px", fontWeight = "bold", color = "rgba(216,232,255,0.7)" }, text, style, id, app)
end
function UI.link(text, opts)
  opts = opts or {}
  local style = merge({ color = "#67b8ff", cursor = "pointer", textDecoration = "underline", fontSize = opts.fontSize or "13px" }, opts.style)
  local id = opts.id or alloc(opts.app)
  if opts.onClick then
    handlers(opts.app)[id] = function(event) if event.type == "click" then opts.onClick(event) end end
    return OS.ui.label(text, style, id, { "click" })
  end
  return OS.ui.label(text, style, id)
end
function UI.icon(icon, style)
  return OS.ui.label(icon, merge({ fontSize = "20px", textAlign = "center", lineHeight = "1" }, style))
end
function UI.button(text, opts)
  opts = opts or {}
  local id = opts.id or alloc(opts.app)
  if mouseEvents(opts) then bindMouse(id, opts, opts.app) end
  if nativeControls then
    local events = {}
    if opts.onClick then events[#events + 1] = "click" end
    if opts.onDblClick then events[#events + 1] = "dblclick" end
    if opts.onContextMenu then events[#events + 1] = "contextmenu" end
    return OS.ui.native("button", { id = id, text = text, style = opts.style, compat = true, events = array(events) })
  end
  local node = OS.ui.button(text, opts.style, id)
  local events = {}
  if opts.onDblClick then events[#events + 1] = "dblclick" end
  if opts.onContextMenu then events[#events + 1] = "contextmenu" end
  if #events > 0 then node.events = events end
  return node
end
local function textInput(kind, opts)
  opts = opts or {}
  local id = opts.id or alloc(opts.app)
  if opts.onChange or opts.onSubmit or opts.onFocus or opts.onBlur then
    handlers(opts.app)[id] = function(event)
      if (event.type == "change" or event.type == "sl-input") and opts.onChange then opts.onChange(event.value, event)
      elseif event.type == "submit" and kind == "input" and opts.onSubmit then opts.onSubmit(event.value, event)
      elseif (event.type == "focus" or event.type == "sl-focus") and opts.onFocus then opts.onFocus(event)
      elseif (event.type == "blur" or event.type == "sl-blur") and opts.onBlur then opts.onBlur(event) end
    end
  end
  if nativeControls then
    local attrs, events = {}, {}
    attrs.label = opts.label or opts.placeholder or (kind == "input" and "Input" or "Text")
    if opts.value ~= nil then attrs.value = tostring(opts.value) end
    if opts.placeholder ~= nil then attrs.placeholder = opts.placeholder end
    if kind == "textarea" and opts.rows ~= nil then attrs.rows = opts.rows end
    if opts.onChange then events[#events + 1] = "sl-input" end
    if kind == "input" and opts.onSubmit then events[#events + 1] = "submit" end
    if opts.onFocus then events[#events + 1] = "sl-focus" end
    if opts.onBlur then events[#events + 1] = "sl-blur" end
    return OS.ui.native(kind, { id = id, attributes = attrs, style = opts.style, compat = true, events = array(events) })
  end
  local node
  if kind == "input" then node = OS.ui.input(opts.value, opts.placeholder, opts.style, id)
  else node = OS.ui.textarea(opts.value, opts.placeholder, opts.rows, opts.style, id) end
  local events = {}
  if opts.onFocus then events[#events + 1] = "focus" end
  if opts.onBlur then events[#events + 1] = "blur" end
  if #events > 0 then node.events = events end
  return node
end
function UI.input(opts) return textInput("input", opts) end
function UI.textarea(opts) return textInput("textarea", opts) end
function UI.checkbox(opts)
  opts = opts or {}
  local id = opts.id or alloc(opts.app)
  if opts.onChange then handlers(opts.app)[id] = function(event) opts.onChange(event.value, event) end end
  if nativeControls then
    return OS.ui.native("checkbox", {
      id = id, text = opts.label or "", attributes = { checked = not not opts.checked }, style = opts.style, compat = true,
      events = opts.onChange and { "sl-change" } or OS.array(),
    })
  end
  return OS.ui.checkbox(opts.checked, opts.label, opts.style, id)
end
function UI.select(opts)
  opts = opts or {}
  local id = opts.id or alloc(opts.app)
  if opts.onChange then handlers(opts.app)[id] = function(event) opts.onChange(event.value, event) end end
  if nativeControls then
    local attrs, items = {}, {}
    attrs.label = opts.label or opts.placeholder or "Select"
    if opts.value ~= nil then attrs.value = tostring(opts.value) end
    if opts.placeholder ~= nil then attrs.placeholder = opts.placeholder end
    for _, option in ipairs(opts.options or {}) do
      items[#items + 1] = OS.ui.native("option", { text = option.label, attributes = { value = tostring(option.value) } })
    end
    return OS.ui.native("select", {
      id = id, attributes = attrs, children = array(items), style = opts.style, compat = true,
      events = opts.onChange and { "sl-change" } or OS.array(),
    })
  end
  return OS.ui.select(array(opts.options or {}), opts.value, opts.style, id)
end
function UI.image(src, opts)
  opts = opts or {}
  return OS.ui.image(src, opts.alt, opts.style, opts.id)
end
function UI.separator(style, id)
  if nativeControls then return OS.ui.native("divider", { id = id, style = style, compat = true }) end
  return OS.ui.separator(style, id)
end
function UI.progress(value, opts)
  opts = opts or {}
  if nativeControls then
    local style = merge({}, opts.style)
    if opts.color then style["--indicator-color"] = opts.color end
    return OS.ui.native("progress-bar", { id = opts.id, attributes = { value = value }, style = style, compat = true })
  end
  return OS.ui.progress(value, opts.color, opts.style, opts.id)
end
function UI.list(items, style, id, app) return layout("list", {}, items, style, id, app) end
function UI.card(items, style, id, app)
  if nativeControls and not mouseEvents(style) then
    local s = merge({ padding = "14px", borderRadius = "10px", background = "rgba(255,255,255,0.03)", border = "1px solid rgba(255,255,255,0.06)" }, style)
    return OS.ui.native("card", { id = id, children = array(items), style = s, compat = true })
  end
  return layout("panel", { padding = "14px", borderRadius = "10px", background = "rgba(255,255,255,0.03)", border = "1px solid rgba(255,255,255,0.06)" }, items, style, id, app)
end
function UI.badge(text, style)
  local s = merge({ fontSize = "11px", padding = "2px 8px", borderRadius = "4px", background = "rgba(255,255,255,0.05)" }, style)
  if nativeControls then return OS.ui.native("badge", { text = text, style = s, compat = true }) end
  return OS.ui.label(text, s)
end
function UI.tabs(opts)
  opts = opts or {}
  local buttons, content = {}, OS.ui.panel(OS.array(), { flex = "1", padding = "12px" })
  local accent = opts.activeTabStyle and opts.activeTabStyle.color or "#67b8ff"
  for _, tab in ipairs(opts.tabs or {}) do
    local id = alloc(opts.app)
    if opts.onSwitch then
      handlers(opts.app)[id] = function(event) if event.type == "click" then opts.onSwitch(tab.key) end end
    end
    local style = { padding = "6px 16px", borderRadius = "6px 6px 0 0", fontSize = "13px", cursor = "pointer" }
    if tab.key == opts.active then
      merge(style, { fontWeight = "bold", background = "rgba(103,184,255,0.08)", color = accent, borderBottom = "2px solid " .. accent })
      merge(style, opts.activeTabStyle)
      if tab.content ~= nil then content = OS.ui.panel(children(tab.content), { flex = "1", padding = "12px" }) end
    else
      merge(style, { background = "transparent", color = "rgba(216,232,255,0.5)" })
    end
    if nativeControls then
      buttons[#buttons + 1] = OS.ui.native("button", { id = id, text = tab.label, style = style, compat = true, events = opts.onSwitch and { "click" } or OS.array() })
    else
      buttons[#buttons + 1] = OS.ui.button(tab.label, style, id)
    end
  end
  return OS.ui.stack({
    OS.ui.stack(array(buttons), merge({ flexDirection = "row", borderBottom = "1px solid rgba(255,255,255,0.08)", gap = "2px" }, opts.tabBarStyle)),
    content,
  }, merge({ flexDirection = "column", height = "100%" }, opts.style))
end

_G.UI = UI
return UI
