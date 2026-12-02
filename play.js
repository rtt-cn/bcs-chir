"use strict"

/* global view, player, static_view, send_action, update_zoom */

let mapData = null
let geom = null
let hexEls = {}
let unitEls = {}
let stackBadgeEls = {}
let selectedUnit = null
let lastActiveFormation = null
let lastPhaseKey = null
let selectedFormation = null
let formationSelectionCleared = false
let selectedHex = null
let selectedReinforcement = null
let reinforcementPlacement = null
let reinforcementFace = null
let reinforcementSupport = false
let freeAddPick = null
let selectedReturning = null
let replacementPick = null
let assemblePick = null
let assembleRequest = null
let assembleRequestSeq = 0
let rebuiltPick = null
let entryRetreatPick = null
let supplyRoutes = null
let trainReturnHexes = null
let pendingMode = null
let unitOptions = null
let formationInfo = null
let formationDialogKey = null
let turnDialogSelected = null
let lossDialogFilter = false
let lossDialogSelected = new Set()
let commandPreview = null
let pendingOrder = null
let previewData = null
let orderOptions = null
let orderDraft = null
// 预览查询没有服务器请求号；记录发起时的订单签名，丢弃迟到/过期的预览回复。
let previewQuerySignature = null
let objectivePick = null
let objectiveChoices = []
let gridVisible = true
let roadsVisible = false
let msrVisible = false
let outOfCommandVisible = false
let safePathVisible = false
let logGroup = null
let mapContent = null
let hoverFormation = null
let flashUnitTimer = null
let stackDetailEnabled = localStorage.getItem("bcs-chir/stack-detail") !== "0"

const ui = {}

function cacheUi() {
	for (const id of ["map", "hex_layer", "unit_layer", "road_layer", "formation_list", "formation_card",
		"turn_info", "prompt", "log", "phase_button", "axis_stat", "allied_stat", "hex_status", "phase_actions", "stack_tooltip"])
		ui[id] = document.getElementById(id)
	for (const id of ["turn_dialog", "reinforce_dialog", "replace_dialog", "terrain_dialog", "victory_dialog", "loss_dialog", "formation_dialog", "reinforce_tray_dialog"])
		ui[id] = document.getElementById(id)
	for (const id of ["turn_dialog_body", "reinforce_dialog_body", "replace_dialog_body", "terrain_dialog_body", "victory_dialog_body", "loss_dialog_body",
		"formation_dialog_body", "formation_tabs", "reinforce_tray_dialog_body", "choice_dialog", "choice_dialog_body"])
		ui[id] = document.getElementById(id)
}

function on_init(scenario, options, sv) {
	cacheUi()
	syncHeaderHeight()
	if (sv && sv.map) mapData = sv.map
	renderMap()
	installDialogBackdrops()
	syncMenuToggles()
}

// 移动端抽屉必须从真实 header 底部开始；header 会随提示/动作按钮变高。
function syncHeaderHeight() {
	const header = document.querySelector("header")
	if (header)
		document.documentElement.style.setProperty("--header-height", header.offsetHeight + "px")
}

function syncMenuToggles() {
	const grid = document.getElementById("grid_menu")
	if (grid) {
		grid.classList.toggle("checked", gridVisible)
		grid.classList.toggle("unchecked", !gridVisible)
	}
	const roads = document.getElementById("roads_menu")
	if (roads) {
		roads.classList.toggle("checked", roadsVisible)
		roads.classList.toggle("unchecked", !roadsVisible)
	}
	const stack = document.getElementById("stack_detail_menu")
	if (stack) {
		stack.classList.toggle("checked", stackDetailEnabled)
		stack.classList.toggle("unchecked", !stackDetailEnabled)
	}
	for (const [id, value] of [["msr_menu", msrVisible], ["out_of_command_menu", outOfCommandVisible], ["safe_path_menu", safePathVisible]]) {
		const node = document.getElementById(id)
		if (!node) continue
		node.classList.toggle("checked", value)
		node.classList.toggle("unchecked", !value)
	}
	const weather = document.getElementById("historical_weather_menu")
	if (weather && view) {
		weather.classList.toggle("checked", !!view.historicalWeather)
		weather.classList.toggle("unchecked", !view.historicalWeather)
	}
	const free = document.getElementById("free_placement_menu")
	if (free && view) {
		const requesting = view.pending && view.pending.type === "free_placement_request"
		free.textContent = requesting ? "自由摆棋申请（等待答复）"
			: view.freePlacement ? "结束自由摆棋（申请）" : "测试 / 自由摆棋（申请）"
		free.classList.toggle("checked", !!view.freePlacement)
		free.classList.toggle("unchecked", !view.freePlacement)
	}
	setMenuDisabled(weather, !view || !view.actions || !view.actions.toggle_historical_weather)
	setMenuDisabled(free, !view || (!view.freePlacement && (!view.actions || !view.actions.request_free_placement)))
}

function setMenuDisabled(node, disabled) {
	if (!node) return
	node.classList.toggle("disabled", disabled)
	node.setAttribute("aria-disabled", disabled ? "true" : "false")
}

function ensureMap() {
	if (!mapData && typeof static_view !== "undefined" && static_view && static_view.map)
		mapData = static_view.map
	if (mapData && !ui.map) cacheUi()
	return !!mapData
}

function centerOf(tile) {
	return {
		x: geom.x0 + tile.q * geom.dx,
		y: geom.y0 + (tile.r + (tile.q & 1) * 0.5) * geom.dy,
	}
}

function renderMap() {
	if (!mapData || !ui.map) return
	geom = mapData.geometry
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
	for (const tile of mapData.tiles) {
		const c = centerOf(tile)
		minX = Math.min(minX, c.x - geom.side)
		maxX = Math.max(maxX, c.x + geom.side)
		minY = Math.min(minY, c.y - geom.dy / 2)
		maxY = Math.max(maxY, c.y + geom.dy / 2)
	}
	mapContent = {
		ox: -minX,
		oy: -minY,
		w: Math.max(mapData.width, maxX - minX),
		h: Math.max(mapData.height, maxY - minY),
	}
	ui.map.replaceChildren()
	ui.map.style.width = mapContent.w + "px"
	ui.map.style.height = mapContent.h + "px"

	const img = document.createElement("img")
	img.className = "map-image"
	img.src = mapData.image
	img.alt = "BCS 转折点地图"
	img.width = mapData.width
	img.height = mapData.height
	img.style.left = mapContent.ox + "px"
	img.style.top = mapContent.oy + "px"
	ui.map.appendChild(img)

	const roadLayer = document.createElementNS("http://www.w3.org/2000/svg", "svg")
	roadLayer.id = "road_layer"
	roadLayer.setAttribute("class", "layer")
	roadLayer.setAttribute("width", mapContent.w)
	roadLayer.setAttribute("height", mapContent.h)
	roadLayer.style.display = "none"
	roadLayer.style.pointerEvents = "none"
	ui.map.appendChild(roadLayer)
	ui.road_layer = roadLayer
	drawRoads()

	const msrLayer = document.createElementNS("http://www.w3.org/2000/svg", "svg")
	msrLayer.id = "msr_layer"
	msrLayer.setAttribute("class", "layer")
	msrLayer.setAttribute("width", mapContent.w)
	msrLayer.setAttribute("height", mapContent.h)
	msrLayer.style.display = msrVisible ? "" : "none"
	msrLayer.style.pointerEvents = "none"
	ui.map.appendChild(msrLayer)
	ui.msr_layer = msrLayer
	drawMsr()

	const hexLayer = document.createElement("div")
	hexLayer.id = "hex_layer"
	hexLayer.className = "layer"
	hexLayer.classList.toggle("no-grid", !gridVisible)
	hexLayer.style.pointerEvents = "none"
	ui.map.appendChild(hexLayer)
	ui.hex_layer = hexLayer

	const objectiveLayer = document.createElementNS("http://www.w3.org/2000/svg", "svg")
	objectiveLayer.id = "objective_layer"
	objectiveLayer.setAttribute("class", "layer")
	objectiveLayer.setAttribute("width", mapContent.w)
	objectiveLayer.setAttribute("height", mapContent.h)
	objectiveLayer.style.pointerEvents = "none"
	ui.map.appendChild(objectiveLayer)
	ui.objective_layer = objectiveLayer
	hexEls = {}

	const width = geom.side * 2
	const height = geom.dy
	for (const tile of mapData.tiles) {
		if (view && view.cols && tile.q > view.cols) continue
		const c = centerOf(tile)
		const el = document.createElement("div")
		el.className = "hex"
		el.dataset.q = tile.q
		el.dataset.r = tile.r
		el.dataset.label = tile.label
		el.style.left = (c.x - width / 2 + mapContent.ox) + "px"
		el.style.top = (c.y - height / 2 + mapContent.oy) + "px"
		el.style.width = width + "px"
		el.style.height = height + "px"
		el.style.pointerEvents = "auto"
		el.addEventListener("click", event => {
			event.stopPropagation()
			onHexClick(tile)
		})
		el.addEventListener("mouseenter", () => showStackTooltip(tile, el))
		el.addEventListener("mouseleave", hideStackTooltip)
		hexLayer.appendChild(el)
		hexEls[tile.label] = el
	}

	const unitLayer = document.createElement("div")
	unitLayer.id = "unit_layer"
	unitLayer.className = "layer"
	ui.map.appendChild(unitLayer)
	ui.unit_layer = unitLayer
	unitEls = {}
	renderUnits()
	renderTrafficHighlights()
	drawObjectiveOutlines()

	const mapwrap = document.getElementById("mapwrap")
	if (mapwrap)
		mapwrap.dataset.fit = "none"
	// 尺寸必须在所有层/单位创建后同步给公共 pan/zoom，否则 fit/zoom 会按旧尺寸计算。
	if (typeof update_map_size === "function") update_map_size(mapContent.w, mapContent.h)
	// 初始适配宽度：桌面走公共 map-fit，窄屏走公共 inner zoom，避免两层 transform 叠加。
	if (typeof toggle_zoom === "function") toggle_zoom()
}

function fitToWidth() {
	if (!mapData || !ui.map) return
	const mapwrap = document.getElementById("mapwrap")
	const inner = document.getElementById("pan_zoom_main")
	if (!mapwrap) return
	if (window.innerWidth > 800) {
		// 桌面：先让公共 inner zoom 回到 1，再使用公共 map-fit=width。
		if (Number(inner && inner.dataset.scale || 1) !== 1 && typeof toggle_zoom === "function")
			toggle_zoom()
		mapwrap.dataset.fit = "width"
		if (typeof update_zoom === "function") update_zoom()
		return
	}
	// 窄屏：公共 map-fit 与 inner zoom 叠加会变成双重缩放；只用 inner zoom。
	mapwrap.dataset.fit = "none"
	if (typeof update_zoom === "function") update_zoom()
	const main = document.querySelector("main")
	const content = mapContent || { w: mapData.width, h: mapData.height }
	const target = Math.min(1, Math.max(0.01, (main ? main.clientWidth : 500) / content.w))
	for (let i = 0; i < 3; i++) {
		const scale = Number(inner && inner.dataset.scale || 1)
		if (Math.abs(scale - target) < 0.01) break
		if (typeof toggle_zoom !== "function") break
		toggle_zoom()
	}
}

function centerOnLabel(label) {
	const el = hexEls[label]
	if (!el) return false
	const main = document.querySelector("main")
	if (!main) return false
	const er = el.getBoundingClientRect()
	const mr = main.getBoundingClientRect()
	const left = main.scrollLeft + (er.left - mr.left) - (mr.width - er.width) / 2
	const top = main.scrollTop + (er.top - mr.top) - (mr.height - er.height) / 2
	main.scrollTo({ left: Math.max(0, left), top: Math.max(0, top), behavior: "smooth" })
	return true
}

function locateUnit(unitId, label) {
	const unit = (view && view.units || []).find(u => u.id === unitId)
	const targetLabel = label || (unit && unit.label)
	if (!targetLabel) return
	centerOnLabel(targetLabel)
	flashUnit(unitId)
	if (ui.hex_status) ui.hex_status.textContent = "定位：" + (unit ? unit.name : unitId) + " @ " + targetLabel
}

function flashUnit(unitId) {
	for (const node of Object.values(unitEls)) node.classList.remove("unit-flash")
	const el = unitEls[unitId]
	if (!el) return
	void el.offsetWidth
	el.classList.add("unit-flash")
	if (flashUnitTimer) clearTimeout(flashUnitTimer)
	flashUnitTimer = setTimeout(() => {
		const current = unitEls[unitId]
		if (current) current.classList.remove("unit-flash")
		flashUnitTimer = null
	}, 3000)
}

function locateFormation(f) {
	if (!f || !view) return
	let target = selectedUnit ? view.units.find(u => u.id === selectedUnit) : null
	if (!target || target.side !== f.side || unitFormationKey(target) !== f.key)
		target = view.units.find(u => u.side === f.side && unitFormationKey(u) === f.key && u.kind === "指挥所")
	if (!target)
		target = view.units.find(u => u.side === f.side && unitFormationKey(u) === f.key)
	if (!target) {
		if (ui.hex_status) ui.hex_status.textContent = f.cn + " 当前没有在场单位可定位。"
		return
	}
	centerOnLabel(target.label)
	if (ui.hex_status)
		ui.hex_status.textContent = "定位：" + f.cn + " · " + target.name + " @ " + target.label
}

function drawRoads() {
	const svg = ui.road_layer
	if (!svg || !mapData) return
	svg.replaceChildren()
	const addLine = (a, b, cls) => {
		const pa = centerOf(a), pb = centerOf(b)
		const ox = mapContent ? mapContent.ox : 0
		const oy = mapContent ? mapContent.oy : 0
		const mx = (pa.x + pb.x) / 2 + ox, my = (pa.y + pb.y) / 2 + oy
		const dx = pb.x - pa.x, dy = pb.y - pa.y
		const len = Math.hypot(dx, dy) || 1
		const nx = -dy / len, ny = dx / len
		const half = geom.side / 2
		const line = document.createElementNS("http://www.w3.org/2000/svg", "line")
		line.setAttribute("x1", mx + nx * half)
		line.setAttribute("y1", my + ny * half)
		line.setAttribute("x2", mx - nx * half)
		line.setAttribute("y2", my - ny * half)
		line.setAttribute("class", cls)
		line.setAttribute("stroke-linecap", "round")
		svg.appendChild(line)
	}
	for (const road of mapData.roads || []) {
		const a = parseLabel(road.a), b = parseLabel(road.b)
		if (!a || !b) continue
		if (road.types.includes("主要道路")) addLine(a, b, "road-main")
		else if (road.types.includes("次要道路")) addLine(a, b, "road-secondary")
		else if (road.types.includes("小路")) addLine(a, b, "road-track")
	}
	for (const edge of mapData.edges || []) {
		const a = parseLabel(edge.a), b = parseLabel(edge.b)
		if (!a || !b) continue
		if (edge.types.includes("水域障碍")) addLine(a, b, "edge-water")
		else if (edge.types.includes("河流")) addLine(a, b, "edge-river")
		else if (edge.types.includes("溪流")) addLine(a, b, "edge-stream")
	}
}

function drawMsr() {
	const svg = ui.msr_layer
	if (!svg || !view) return
	svg.replaceChildren()
	for (const formation of view.formations || []) {
		const labels = formation.supplyRoute || []
		if (labels.length < 2) continue
		const points = []
		for (const label of labels) {
			const tile = parseLabel(label)
			if (!tile) continue
			const c = centerOf(tile)
			points.push((c.x + mapContent.ox) + "," + (c.y + mapContent.oy))
		}
		if (points.length < 2) continue
		const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline")
		line.setAttribute("points", points.join(" "))
		line.setAttribute("fill", "none")
		line.setAttribute("stroke", formation.side === "Axis" ? "#52606a" : "#b02a1f")
		line.setAttribute("stroke-width", "7")
		line.setAttribute("stroke-dasharray", "11 7")
		line.setAttribute("stroke-linecap", "round")
		line.setAttribute("stroke-linejoin", "round")
		line.setAttribute("opacity", "0.78")
		svg.appendChild(line)
	}
}

function drawObjectiveOutlines() {
	const svg = ui.objective_layer
	if (!svg || !view) return
	svg.replaceChildren()
	const counts = new Map()
	for (const label of view.activationTargets || [])
		counts.set(label, (counts.get(label) || 0) + 1)
	for (const [label, count] of counts) {
		const tile = parseLabel(label)
		if (!tile) continue
		const c = centerOf(tile)
		const cx = c.x + mapContent.ox
		const cy = c.y + mapContent.oy
		const dx = geom.side / 2
		const dy = geom.dy / 2
		const points = [
			[cx - geom.side, cy],
			[cx - dx, cy - dy],
			[cx + dx, cy - dy],
			[cx + geom.side, cy],
			[cx + dx, cy + dy],
			[cx - dx, cy + dy],
		].map(point => point[0] + "," + point[1]).join(" ")
		const polygon = document.createElementNS("http://www.w3.org/2000/svg", "polygon")
		polygon.setAttribute("points", points)
		polygon.setAttribute("fill", "none")
		polygon.setAttribute("stroke", count > 1 ? "#2c6fb0" : "#c0392b")
		polygon.setAttribute("stroke-width", "5")
		polygon.setAttribute("stroke-dasharray", "11 7")
		polygon.setAttribute("stroke-linejoin", "round")
		polygon.setAttribute("opacity", "0.95")
		svg.appendChild(polygon)
	}
}

function parseLabel(label) {
	const parts = String(label).split(".")
	if (parts.length !== 2) return null
	const q = parseInt(parts[0], 10)
	const col = parseInt(parts[1], 10)
	if (!Number.isFinite(q) || !Number.isFinite(col)) return null
	return { q, r: 30 - col }
}

function hexLabel(q, r) {
	return q + "." + String(30 - r).padStart(2, "0")
}

function stackOffsets(count) {
	if (count <= 1) return [[0, 0]]
	if (count === 2) return [[-15, 0], [15, 0]]
	if (count === 3) return [[0, -18], [-17, 14], [17, 14]]
	const offsets = []
	for (let i = 0; i < count; i++) {
		const col = i % 2
		const row = Math.floor(i / 2)
		offsets.push([(col - 0.5) * 28, (row - (Math.ceil(count / 2) - 1) / 2) * 26])
	}
	return offsets
}

function renderUnits() {
	if (!ui.unit_layer || !view || !view.units) return
	const groups = new Map()
	for (const unit of view.units) {
		if (!groups.has(unit.label)) groups.set(unit.label, [])
		groups.get(unit.label).push(unit)
	}
	const seen = new Set()
	for (const [label, units] of groups) {
		const tile = parseLabel(label)
		if (!tile) continue
		const c = centerOf(tile)
		// Original Board.DrawPieces: stack pieces overlap with a 4.5px
		// up/right offset per depth; the selected piece is drawn last (on top).
		const ordered = units.slice().sort((a, b) => (a.id === selectedUnit ? 1 : 0) - (b.id === selectedUnit ? 1 : 0))
		ordered.forEach((unit, depth) => {
			seen.add(unit.id)
			let el = unitEls[unit.id]
			if (!el) {
				el = document.createElement("div")
				el.className = "unit"
				el.dataset.unit = unit.id
				el.dataset.side = unit.side
				el.dataset.kind = unit.kind
				el.dataset.formation = unitFormationKey(unit) || unit.formation
				el.dataset.label = unit.label
				el.addEventListener("click", event => {
					event.stopPropagation()
					selectUnit(unit.id)
				})
				el.addEventListener("mouseenter", () => showStackTooltip({ label: el.dataset.label, terrain: terrainName(el.dataset.label) }, el))
				el.addEventListener("mouseleave", hideStackTooltip)
				const img = document.createElement("img")
				img.alt = unit.name
				img.draggable = false
				el.appendChild(img)
				const steps = document.createElement("div")
				steps.className = "steps"
				el.appendChild(steps)
				const finish = document.createElement("div")
				finish.className = "unit_finish"
				finish.textContent = "×"
				el.appendChild(finish)
				const tags = document.createElement("div")
				tags.className = "unit_tags"
				el.appendChild(tags)
				const armor = document.createElement("div")
				armor.className = "unit_armor"
				el.appendChild(armor)
				const fire = document.createElement("div")
				fire.className = "unit_fire"
				el.appendChild(fire)
				unitEls[unit.id] = el
				ui.unit_layer.appendChild(el)
			}
			const img = el.querySelector("img")
			if (img.getAttribute("src") !== unit.image)
				img.src = unit.image
			el.dataset.label = unit.label
			const shift = Math.min(depth, 4) * 4.5
			el.style.left = (c.x - 47 + shift + mapContent.ox) + "px"
			el.style.top = (c.y - 47 - shift + mapContent.oy) + "px"
			el.style.zIndex = String(20 + depth + (selectedUnit === unit.id ? 40 : 0))
			const steps = el.querySelector(".steps")
			if (unit.steps < unit.maxSteps) {
				steps.textContent = unit.steps + "/" + unit.maxSteps
				steps.style.display = ""
			} else {
				steps.style.display = "none"
			}
			el.classList.toggle("selected", selectedUnit === unit.id)
			const formationKey = unitFormationKey(unit)
			el.classList.toggle("formation-hover", !!hoverFormation && hoverFormation === formationKey)
			const inActive = !view.freePlacement && view.activeFormation === formationKey
			el.classList.toggle("acting", inActive && view.actingUnit === unit.id)
			el.classList.toggle("ready", inActive && !unit.finished)
			el.classList.toggle("finished", inActive && !!unit.finished)
			const tags = el.querySelector(".unit_tags")
				if (tags) {
					tags.replaceChildren()
					if (unit.screening) {
						const tag = document.createElement("span")
						tag.textContent = "警戒"
						tags.appendChild(tag)
					}
				if (unit.prepared) {
					const tag = document.createElement("span")
					tag.className = "prepared"
					tag.textContent = "防御准备"
					tags.appendChild(tag)
				}
				if (outOfCommandVisible && unit.outOfCommand) {
					const tag = document.createElement("span")
					tag.className = "out_of_command"
					tag.textContent = "脱指"
					tags.appendChild(tag)
				}
				if (safePathVisible && unit.noSafePath) {
					const tag = document.createElement("span")
					tag.className = "no_safe_path"
					tag.textContent = "无路"
					tags.appendChild(tag)
				}
				}
				const armorBox = el.querySelector(".unit_armor")
				if (armorBox) {
					armorBox.replaceChildren()
					for (const mark of unit.supportMarks || [])
						armorBox.appendChild(armorBadge(mark))
				}
				const fireBox = el.querySelector(".unit_fire")
				if (fireBox) {
					fireBox.replaceChildren()
					const showFire = view.actingUnit === unit.id && unit.started && unit.armor > 0
					fireBox.style.display = showFire ? "" : "none"
					if (showFire) {
						for (let i = 0; i < 2; i++) {
							const dot = document.createElement("span")
							dot.className = "fire_dot" + (unit.fire <= i ? "" : " used")
							fireBox.appendChild(dot)
						}
					}
				}
		})
	}
	for (const id of Object.keys(unitEls)) {
		if (!seen.has(id)) {
			unitEls[id].remove()
			delete unitEls[id]
		}
	}
	for (const node of Object.values(stackBadgeEls)) node.remove()
	stackBadgeEls = {}
	for (const [label, units] of groups) {
		if (units.length <= 1) continue
		const tile = parseLabel(label)
		if (!tile) continue
		const c = centerOf(tile)
		const badge = document.createElement("div")
		badge.className = "stack_badge"
		badge.textContent = String(units.length)
		badge.style.left = (c.x + 94 * 0.5 + 2 + mapContent.ox) + "px"
		badge.style.top = (c.y + 94 * 0.36 + mapContent.oy) + "px"
		badge.style.zIndex = "80"
		stackBadgeEls[label] = badge
		ui.unit_layer.appendChild(badge)
	}
}

function revealPanelSection(el) {
	if (!el) return
	const panel = document.getElementById("formation_panel")
	if (!panel) return
	const panelRect = panel.getBoundingClientRect()
	const rect = el.getBoundingClientRect()
	if (!panelRect.height || !rect.height) return
	if (rect.top < panelRect.top + 8 || rect.bottom > panelRect.bottom)
		el.scrollIntoView({ block: "nearest" })
}

function selectUnit(id) {
	const unit = view.units.find(u => u.id === id)
	if (!unit) return
	selectedUnit = id
	if (unit.side === player) {
		const formationKey = unitFormationKey(unit)
		if (formationKey) selectedFormation = formationKey
	}
	formationSelectionCleared = false
	selectedHex = mapData ? (mapData.tiles.find(t => t.label === unit.label) || selectedHex) : selectedHex
	unitOptions = null
	pendingMode = null
	pendingOrder = null
	assembleRequest = null
	trainReturnHexes = null
	supplyRoutes = null
	entryRetreatPick = null
	selectedReinforcement = null
	reinforcementPlacement = null
	selectedReturning = null
	replacementPick = null
	assemblePick = null
	rebuiltPick = null
	pendingOrder = null
	previewData = null
	objectivePick = null
	objectiveChoices = []
	renderObjectiveHighlights()
	renderOptionHighlights()
	renderReinforceHighlights()
	renderReplacementHighlights()
	for (const el of Object.values(hexEls)) el.classList.remove("selected")
	renderFormationList()
	renderFormationCard()
	renderPhaseActions()
	renderUnits()
	revealPanelSection(ui.phase_actions)
	querySelectedUnit()
	querySelectedFormation()
}

function querySelectedUnit() {
	if (!selectedUnit || !view || player === "Observer") return
	// 回放快照没有 actions；自由摆棋/申请等待期间禁止常规操作。这些情况下都
	// 不应向服务器查询实时选项，否则会把当前对局的高亮/数据画到只读画面上。
	if (!view.actions || view.finished || view.freePlacement || (view.pending && view.pending.type === "free_placement_request")) return
	// 只有当前激活编队的单位才有行动选项；点选其他编队/敌军只做查看。
	const unit = (view.units || []).find(u => u.id === selectedUnit)
	if (!view.activeFormation || !unit || unitFormationKey(unit) !== view.activeFormation) return
	if (view.pending && view.pending.side) return
	if (typeof send_query === "function")
		send_query("unit", { unit: selectedUnit })
}

function querySelectedFormation() {
	if (!selectedFormation || !view || player === "Observer") return
	if (!view.actions || view.finished || view.freePlacement || (view.pending && view.pending.type === "free_placement_request")) return
	if (typeof send_query === "function")
		send_query("formation", { formation: selectedFormation })
}

function on_reply(q, reply) {
	if (q === "unit") {
		if (!reply || reply.unit !== selectedUnit) return
		unitOptions = reply
		renderOptionHighlights()
		renderPhaseActions()
		renderFormationCard()
		return
	}
	if (q === "formation") {
		if (!reply || reply.key !== selectedFormation) return
		formationInfo = reply
		renderFormationCard()
		if (ui.formation_dialog && ui.formation_dialog.open) renderFormationDialog()
		return
	}
	if (q === "return_trains_options") {
		trainReturnHexes = (reply && reply.hexes) || []
		renderPhaseActions()
		return
	}
	if (q === "supply_routes") {
		supplyRoutes = (reply && reply.routes) || []
		renderPhaseActions()
		return
	}
	if (q === "reinforcement_placement" && reply && reply.unit === selectedReinforcement) {
		reinforcementPlacement = reply
		reinforcementFace = reply.face
		reinforcementSupport = reply.support
		renderReinforceHighlights()
		renderPhaseActions()
		return
	}
	if (q === "command_preview") {
		commandPreview = reply
		renderPhaseActions()
		return
	}
	if (q === "assembly_hexes") {
		if (!assembleRequest) return
		const data = Array.isArray(reply) ? { hexes: reply } : (reply || {})
		if (data.request != null && assembleRequest.request != null && data.request !== assembleRequest.request)
			return
		const hexes = (data.hexes || []).slice()
		if (!hexes.length) {
			assembleRequest = null
			assemblePick = null
			if (ui.hex_status) ui.hex_status.textContent = "没有合法集结格"
			renderReinforceHighlights()
			renderPhaseActions()
			return
		}
		assemblePick = { ...assembleRequest, hexes }
		assembleRequest = null
		renderReinforceHighlights()
		renderPhaseActions()
		return
	}
	if (q === "order_options" && pendingOrder) {
		if (!reply || reply.kind !== pendingOrder.kind || reply.target !== pendingOrder.target)
			return
		if (reply.actor && pendingOrder.actor && reply.actor !== pendingOrder.actor)
			return
		orderOptions = reply
		const units = (reply && reply.targetUnits) || []
		orderDraft = {
			kind: pendingOrder.kind,
			actor: pendingOrder.actor,
			target: pendingOrder.target,
			defender: units[0] ? units[0].unit : pendingOrder.defender,
			assist: null,
			advanceAssist: false,
			barrageMode: "none",
			asset: null,
			observer: null,
			destructionPoints: 1,
			usePreparedDefense: true,
		}
		if (pendingOrder.kind === "杀伤轰击" || pendingOrder.kind === "巴祖卡查理") {
			orderDraft.barrageMode = "destroy"
			const assets = (reply && reply.destructionAssets) || []
			if (assets.length) orderDraft.asset = assets[0].name
			const observers = (reply && reply.observers) || []
			if (observers.length) orderDraft.observer = observers[0].unit
		}
		renderPhaseActions()
		return
	}
	if (q === "preview" && pendingOrder && orderDraft) {
		if (!previewQuerySignature || previewQuerySignature !== JSON.stringify(orderPayload()))
			return
		previewData = reply
		renderPhaseActions()
		return
	}
	if (q === "objectives") {
		if (!objectivePick) return
		objectiveChoices = (reply && reply.choices) || []
		renderObjectiveHighlights()
		renderPhaseActions()
	}
}

function renderTrafficHighlights() {
	for (const el of Object.values(hexEls)) el.classList.remove("traffic")
	if (!view) return
	for (const label of view.trafficHexes || []) {
		const el = hexEls[label]
		if (el) el.classList.add("traffic")
	}
}

function renderObjectiveHighlights() {
	for (const el of Object.values(hexEls)) {
		el.classList.remove("objective")
		el.classList.remove("objective-choice")
		el.classList.remove("objective-normal")
		el.classList.remove("objective-double")
	}
	const counts = new Map()
	for (const label of view.activationTargets || [])
		counts.set(label, (counts.get(label) || 0) + 1)
	for (const [label, count] of counts) {
		const el = hexEls[label]
		if (!el) continue
		el.classList.add("objective", count > 1 ? "objective-double" : "objective-normal")
	}
	for (const label of objectiveChoices) {
		const el = hexEls[label]
		if (el) el.classList.add("objective-choice")
	}
	drawObjectiveOutlines()
}

function renderOptionHighlights() {
	for (const el of Object.values(hexEls)) {
		el.classList.remove("reach")
		el.classList.remove("place")
		el.classList.remove("target")
		el.classList.remove("stop")
	}
	if (!unitOptions) return
	for (const label of unitOptions.reachable || []) {
		const el = hexEls[label]
		if (el) el.classList.add("reach")
	}
	for (const label of unitOptions.stops || []) {
		const el = hexEls[label]
		if (el) el.classList.add("stop")
	}
	for (const label of unitOptions.hqRetreat || []) {
		const el = hexEls[label]
		if (el) el.classList.add("deploy")
	}
	if (pendingMode === "retreat") {
		for (const label of unitOptions.voluntary || []) {
			const el = hexEls[label]
			if (el) el.classList.add("deploy")
		}
	}
	const kinds = unitOptions.targets || {}
	const allTargets = []
	for (const kind of Object.keys(kinds)) allTargets.push(...(kinds[kind] || []))
	for (const label of new Set(allTargets)) {
		const el = hexEls[label]
		if (el) el.classList.add("target")
	}
}

function selectFormation(key) {
	if (selectedFormation === key) {
		selectedFormation = null
		formationSelectionCleared = true
	} else {
		selectedFormation = key
		formationSelectionCleared = false
	}
	selectedUnit = null
	unitOptions = null
	formationInfo = null
	pendingMode = null
	pendingOrder = null
	assembleRequest = null
	trainReturnHexes = null
	supplyRoutes = null
	selectedReinforcement = null
	reinforcementPlacement = null
	selectedReturning = null
	replacementPick = null
	entryRetreatPick = null
	assemblePick = null
	rebuiltPick = null
	renderReinforceHighlights()
	renderReplacementHighlights()
	renderOptionHighlights()
	renderFormationList()
	renderFormationCard()
	renderPhaseActions()
	renderUnits()
	if (selectedFormation) {
		revealPanelSection(ui.formation_card)
		querySelectedFormation()
	}
}

function selectReinforcement(unit) {
	selectedReinforcement = selectedReinforcement === unit ? null : unit
	reinforcementPlacement = null
	reinforcementSupport = false
	pendingMode = null
	pendingOrder = null
	selectedReturning = null
	replacementPick = null
	assemblePick = null
	assembleRequest = null
	rebuiltPick = null
	entryRetreatPick = null
	const pending = (view.reinforcements_pending || []).find(p => p.unit === selectedReinforcement)
	reinforcementFace = pending ? pending.face : null
	reinforcementSupport = !!(pending && pending.support)
	if (selectedReinforcement && pending)
		queryReinforcement(reinforcementFace, reinforcementSupport)
	if (!selectedReinforcement) renderOptionHighlights()
	renderReinforceHighlights()
	renderReplacementHighlights()
	renderPhaseActions()
	revealPanelSection(ui.phase_actions)
}

function selectReturning(unit) {
	selectedReturning = selectedReturning === unit ? null : unit
	selectedReinforcement = null
	pendingMode = null
	pendingOrder = null
	reinforcementPlacement = null
	replacementPick = null
	assemblePick = null
	assembleRequest = null
	rebuiltPick = null
	entryRetreatPick = null
	if (!selectedReturning) renderOptionHighlights()
	renderReinforceHighlights()
	renderReplacementHighlights()
	renderPhaseActions()
}

function queryReinforcement(face, support) {
	if (!selectedReinforcement || typeof send_query !== "function") return
	send_query("reinforcement_placement", { unit: selectedReinforcement, face, support })
}

function renderReinforceHighlights() {
	if (!assemblePick && !rebuiltPick && !selectedReturning && !selectedReinforcement) return
	for (const el of Object.values(hexEls)) el.classList.remove("place")
	if (assemblePick) {
		for (const label of assemblePick.hexes || []) {
			const el = hexEls[label]
			if (el) el.classList.add("place")
		}
		return
	}
	if (rebuiltPick) {
		for (const label of rebuiltPick.hexes || []) {
			const el = hexEls[label]
			if (el) el.classList.add("place")
		}
		return
	}
	if (selectedReturning) {
		const item = (view.returning_pending || []).find(p => p.unit === selectedReturning)
		if (item) for (const label of item.hexes) {
			const el = hexEls[label]
			if (el) el.classList.add("place")
		}
		return
	}
	if (!selectedReinforcement) return
	const pending = (view.reinforcements_pending || []).find(p => p.unit === selectedReinforcement)
	if (!pending) return
	const hexes = reinforcementPlacement && reinforcementPlacement.unit === selectedReinforcement
		? reinforcementPlacement.hexes
		: pending.hexes
	for (const label of hexes) {
		const el = hexEls[label]
		if (el) el.classList.add("place")
	}
}

function actionBtn(label, onClick, primary) {
	const b = el("button", primary ? "primary" : "", label)
	b.addEventListener("click", onClick)
	return b
}

function renderHeaderActions() {
	const actions = document.getElementById("actions")
	if (!actions || !view) return
	actions.querySelectorAll(".bcs_action").forEach(node => node.remove())
	if (!view.actions) return
	if (typeof player === "undefined" || player === "Observer")
		return
	const add = (label, callback, disabled) => {
		const button = document.createElement("button")
		button.className = "bcs_action"
		button.textContent = label
		button.disabled = !!disabled
		button.addEventListener("click", callback)
		actions.prepend(button)
		return button
	}
	if (player === view.active && !view.freePlacement) {
		const undo = add("撤销", () => send_action("undo"), !view.actions.undo)
		undo.title = view.actions.undo
			? "撤销上一步（仅己方、未掷骰的动作）"
			: "当前没有可撤销的己方未掷骰动作"
	}
	if (view.actions.end_activation) {
		if (view.actions.recover_activation)
			add("改为疲劳恢复", () => send_action("recover_activation"))
		if (view.actions.try_second) {
			add("二次激活 " + (view.second_efficiency || ""), () => {
				const active = (view.formations || []).find(f => f.key === view.activeFormation)
				const keepPrepared = !!(active && active.prepared
					&& confirm("二次激活的指控检定前，是否保持防御准备？"))
				send_action("try_second", { prepared: keepPrepared })
			})
		}
		add("结束激活", () => {
			if (view.activation_unused > 0 && !confirm("还有 " + view.activation_unused + " 个战斗单位未行动，确定结束该编队激活？"))
				return
			send_action("end_activation")
		})
		return
	}
	if (!view.actions.end_phase)
		return
	if (view.phase === "激活")
		add("结束回合", () => send_action("end_phase"))
	else if (view.phase === "增援" && view.reinforcementStep === "补员")
		add("结束补员", () => send_action("end_phase"))
	else if (view.phase === "增援" && view.reinforcementStep === "入场")
		add("结束入场", () => send_action("end_phase"))
	else if (view.phase === "配属")
		add("结束配属", () => send_action("end_phase"))
}

function beginObjectivePick(count, doubled) {
	objectivePick = { count, doubled, picked: [] }
	objectiveChoices = []
	if (typeof send_query === "function") send_query("objectives")
	renderPhaseActions()
}

function renderReplacementHighlights() {
	for (const el of Object.values(hexEls)) el.classList.remove("deploy")
	if (!replacementPick) return
	for (const label of replacementPick.hexes) {
		const el = hexEls[label]
		if (el) el.classList.add("deploy")
	}
}

function orderSelect(label, options, value, onChange) {
	const row = el("div", "order_row")
	row.appendChild(el("div", "order_label", label))
	const select = document.createElement("select")
	for (const option of options) {
		const item = document.createElement("option")
		item.value = String(option.value == null ? "" : JSON.stringify(option.value))
		item.textContent = option.label
		if (JSON.stringify(option.value) === JSON.stringify(value)) item.selected = true
		select.appendChild(item)
	}
	select.addEventListener("change", () => {
		const found = options.find(o => JSON.stringify(o.value) === select.value)
		onChange(found ? found.value : null)
	})
	row.appendChild(select)
	return row
}

function orderPayload() {
	const draft = orderDraft || {}
	const mode = draft.barrageMode || "none"
	return {
		kind: draft.kind,
		actor: draft.actor,
		target: draft.target,
		defender: draft.defender,
		assist: draft.assist,
		advanceAssist: !!draft.advanceAssist,
		asset: mode === "none" ? undefined : draft.asset,
		observer: mode === "none" || draft.asset === "巴祖卡查理" ? undefined : draft.observer,
		suppression: mode === "suppress",
		destructionPoints: mode === "destroy" ? (draft.destructionPoints || 1) : 0,
		usePreparedDefense: draft.usePreparedDefense !== false,
	}
}

// 增援入场（含激活阶段与 6.3 地图外攻击）的公共面板。
function appendReinforcementEntry(sideLabel, allowReturning) {
	ui.phase_actions.appendChild(el("div", "action_title", sideLabel + " 增援入场"))
	ui.phase_actions.appendChild(actionBtn("打开增援托盘…", () => open_dialog("reinforce_tray_dialog")))
	if (allowReturning) {
		const returning = view.returning_pending || []
		if (returning.length) {
			ui.phase_actions.appendChild(el("div", "hint", "溃散/离场单位返回：选择单位再点击高亮格。"))
			for (const p of returning) {
				const b = actionBtn("返回 " + p.display, () => selectReturning(p.unit))
				b.className = "pending_unit" + (selectedReturning === p.unit ? " selected" : "")
				ui.phase_actions.appendChild(b)
			}
		}
	}
	const list = view.reinforcements_pending || []
	const rebuilt = view.rebuilt_pending || []
	if (!list.length && !rebuilt.length) {
		ui.phase_actions.appendChild(el("div", "hint", "没有待入场单位。"))
		return
	}
	if (rebuilt.length) {
		ui.phase_actions.appendChild(el("div", "action_title", "重建单位返回"))
		for (const item of rebuilt)
			ui.phase_actions.appendChild(actionBtn("返回 " + item.display + "（" + item.steps + " 兵力）", () => {
				selectedReinforcement = null
				reinforcementPlacement = null
				selectedReturning = null
				replacementPick = null
				assemblePick = null
				assembleRequest = null
				entryRetreatPick = null
				pendingMode = null
				pendingOrder = null
				rebuiltPick = { unit: item.unit, hexes: item.hexes || [] }
				renderReinforceHighlights()
				renderReplacementHighlights()
				renderPhaseActions()
			}))
		if (rebuiltPick)
			ui.phase_actions.appendChild(el("div", "hint", "点击地图上的重建格"))
		if (rebuiltPick)
			ui.phase_actions.appendChild(actionBtn("取消返回选择", () => { rebuiltPick = null; renderOptionHighlights(); renderReinforceHighlights(); renderPhaseActions() }))
	}
	if (!list.length) return
	ui.phase_actions.appendChild(el("div", "hint", "选择单位，再点击地图高亮格放置。"))
	for (const p of list) {
		const valueText = "兵力 " + (p.steps == null ? "—" : p.steps + "/" + p.maxSteps)
			+ " · 行动 " + (p.action == null ? 0 : p.action)
			+ " · 装甲 " + (p.armor == null ? 0 : p.armor)
			+ " · 强度 " + (p.strength == null ? 0 : p.strength)
		const b = actionBtn(p.display + " · " + p.entry + " · " + valueText
			+ (p.formationDestroyed ? " · 编队摧毁重返" : ""), () => selectReinforcement(p.unit))
		b.className = "pending_unit" + (selectedReinforcement === p.unit ? " selected" : "")
		b.title = p.display + " · " + p.entry + " · " + valueText
			+ (p.formationDestroyed ? " · 编队摧毁重返" : "")
		ui.phase_actions.appendChild(b)
	}
	const pending = list.find(p => p.unit === selectedReinforcement)
	if (!pending) return
	const faceIndex = reinforcementFace == null ? pending.face : reinforcementFace
	const chosenFace = (pending.faces || []).find(f => f.index === faceIndex) || pending
	const faceMark = chosenFace.faceMark || pending.faceMark || ""
	const faceName = chosenFace.faceName || pending.faceName || ""
	const armorType = chosenFace.armorType || pending.armorType || ""
	const strengthType = chosenFace.strengthType || pending.strengthType || ""
	const moveType = chosenFace.moveType || pending.moveType || ""
	const faceLabel = faceName && faceName === faceMark ? faceName
		: [faceName, faceMark].filter(Boolean).join(" · ")
	ui.phase_actions.appendChild(el("div", "reinforce_info",
		pending.display + (faceLabel ? " · " + faceLabel : "")
		+ " · 兵力 " + pending.steps + "/" + pending.maxSteps
		+ " · 行动 " + (chosenFace.action == null ? pending.action : chosenFace.action)
		+ " · 装甲 " + (chosenFace.armor == null ? pending.armor : chosenFace.armor) + (armorType ? " " + armorType : "")))
	ui.phase_actions.appendChild(el("div", "reinforce_info",
		"强度 " + (chosenFace.strength == null ? pending.strength : chosenFace.strength) + (strengthType ? " " + strengthType : "")
		+ " · 射程 " + (chosenFace.range == null ? pending.range : chosenFace.range)
		+ " · 移动 " + (chosenFace.move == null ? pending.move : chosenFace.move) + (moveType ? " " + moveType : "")
		+ " · 入场 " + pending.entry))
	if ((pending.faces || []).length > 1) {
		ui.phase_actions.appendChild(orderSelect("面", pending.faces.map(f => ({ value: f.index, label: f.label })), reinforcementFace,
			value => { reinforcementFace = value; queryReinforcement(value, reinforcementSupport) }))
	}
	if (pending.canSupport) {
		const label = el("label", "order_check")
		const box = document.createElement("input")
		box.type = "checkbox"
		box.checked = reinforcementSupport
		box.addEventListener("change", () => { reinforcementSupport = box.checked; queryReinforcement(reinforcementFace, reinforcementSupport) })
		label.appendChild(box)
		label.appendChild(document.createTextNode("以支援状态入场"))
		ui.phase_actions.appendChild(label)
	}
	if (pending.hexes.length)
		ui.phase_actions.appendChild(el("div", "hint", "已高亮 " + pending.hexes.length + " 个可放置格；点击高亮格放置：" + pending.display))
	else
		ui.phase_actions.appendChild(el("div", "hint", "当前没有合法入场格。"))
	if (view.entryAttack) {
		ui.phase_actions.appendChild(el("div", "action_title", "6.3 地图外攻击 · 已声明"))
		ui.phase_actions.appendChild(el("div", "hint", unitLabel(view.entryAttack.unit) + " → " + view.entryAttack.hex
			+ "：请在敌方棋子详情中记录战损/溃退，清空该格后点击高亮格放置。"))
	} else if ((pending.offMap || []).length) {
		ui.phase_actions.appendChild(el("div", "action_title", "6.3 地图外攻击"))
		ui.phase_actions.appendChild(el("div", "hint", "原版流程：先声明（视为完整 SNAFU，常规攻击 +2），再在敌方棋子详情中手工记录战损或溃退；清空该格后入场。"))
		for (const label of pending.offMap) {
			ui.phase_actions.appendChild(actionBtn("声明地图外攻击 " + label, () => {
				send_action("entry_attack", { unit: pending.unit, hex: label })
			}))
		}
	}
}

function renderFreePlacementPanel() {
	ui.phase_actions.appendChild(el("div", "action_title", "自由摆棋 · 双方同意"))
	ui.phase_actions.appendChild(el("div", "hint", "点击棋子选中；点击空地移动。点击有棋子的格可切换选中。"))
	const unit = selectedUnit ? view.units.find(u => u.id === selectedUnit) : null
	if (unit) {
		ui.phase_actions.appendChild(el("div", "hint", "已选中：" + unit.name + " · " + unit.label + " · " + unit.faceMark))
		ui.phase_actions.appendChild(actionBtn("翻面", () => send_action("free_flip_piece", { unit: unit.id })))
		ui.phase_actions.appendChild(actionBtn("移出棋盘", () => send_action("free_remove_piece", { unit: unit.id })))
	} else {
		ui.phase_actions.appendChild(el("div", "hint", "未选中棋子。"))
	}
	const tray = view.freeTray || []
	if (tray.length) {
		const options = [{ value: null, label: "选择未在图的棋子…" }]
		for (const item of tray)
			options.push({ value: item.unit, label: sideName(item.side) + " · " + item.display })
		ui.phase_actions.appendChild(orderSelect("取子", options, freeAddPick, value => {
			freeAddPick = value
			renderPhaseActions()
		}))
		if (freeAddPick) {
			const pick = tray.find(item => item.unit === freeAddPick)
			ui.phase_actions.appendChild(el("div", "hint", "点击地图格放置：" + (pick ? pick.display : unitLabel(freeAddPick))))
		}
	}
	ui.phase_actions.appendChild(el("div", "hint", "摆棋中常规操作已禁用；再次点击齿轮菜单可申请结束。移出的棋子在结束时自动放回原格；永久移除请用“标记歼灭”。"))
}

function renderPhaseActions() {
	if (!ui.phase_actions || !view) return
	ui.phase_actions.replaceChildren()
	// 回放快照（服务端 on_snap 会移除 actions）只读。
	if (!view.actions) {
		ui.phase_actions.appendChild(el("div", "hint", "回放中：操作已禁用。"))
		return
	}
	if (view.finished) {
		ui.phase_actions.appendChild(el("div", "action_title", "剧本结束"))
		ui.phase_actions.appendChild(el("div", "hint", view.victoryText || view.prompt || "对局已结束。"))
		return
	}
	if (typeof player !== "undefined" && player === "Observer") {
		ui.phase_actions.appendChild(el("div", "hint", "观战中：等待玩家操作。"))
		return
	}
	if (view.pending && view.pending.type === "free_placement_request") {
		ui.phase_actions.appendChild(el("div", "hint", view.prompt || "等待自由摆棋申请答复…"))
		if (view.actions.cancel_free_placement)
			ui.phase_actions.appendChild(actionBtn("撤回申请", () => send_action("cancel_free_placement")))
		if (view.pending.side === player)
			ui.phase_actions.appendChild(actionBtn("打开申请", () => renderChoiceDialog()))
		return
	}
	if (view.freePlacement) {
		renderFreePlacementPanel()
		return
	}
	if (view.active && player !== view.active) {
		ui.phase_actions.appendChild(el("div", "hint", "等待" + sideName(view.active) + "操作。"))
		return
	}
	if (view.pending && view.pending.type) {
		ui.phase_actions.appendChild(el("div", "hint", "请先在弹窗中完成选择。"))
		if (view.pending.side === player)
			ui.phase_actions.appendChild(actionBtn("打开选择", () => renderChoiceDialog()))
		return
	}
	const actions = view.actions
	if (view.activeFormation) {
		const f = view.formations.find(x => x.key === view.activeFormation)
		ui.phase_actions.appendChild(el("div", "action_title", (f ? f.cn : view.activeFormation) + " · " + (view.commandResult || "激活中")))
		if (!view.objectivesChosen) {
			ui.phase_actions.appendChild(el("div", "action_title", "设置目标区 · " + (view.commandResult || "")))
			const full = view.commandResult === "完全通过"
			if (objectivePick) {
				ui.phase_actions.appendChild(el("div", "hint", "点击地图上的高亮目标格（" + objectivePick.picked.length + " / " + objectivePick.count + "）"))
				ui.phase_actions.appendChild(actionBtn("取消", () => { objectivePick = null; objectiveChoices = []; renderObjectiveHighlights(); renderPhaseActions() }))
			} else {
				ui.phase_actions.appendChild(el("div", "hint", "选择目标区后才能移动/攻击；也可不设置。"))
				if (full) {
					ui.phase_actions.appendChild(actionBtn("设置 2 个目标区", () => beginObjectivePick(2, false)))
					ui.phase_actions.appendChild(actionBtn("设置 1 个双目标区", () => beginObjectivePick(1, true)))
				} else {
					ui.phase_actions.appendChild(actionBtn("设置 1 个目标区", () => beginObjectivePick(1, false)))
				}
				ui.phase_actions.appendChild(actionBtn("不设置目标区", () => send_action("set_objectives", { hexes: [] }), true))
			}
			return
		}
		if ((view.reinforcements_pending || []).length || (view.rebuilt_pending || []).length)
			appendReinforcementEntry("激活中", false)
		const activeF = view.formations.find(x => x.key === view.activeFormation)
		if (activeF && activeF.routePending && !(activeF.routeDeferred && activeF.active))
			ui.phase_actions.appendChild(actionBtn("重建补给路线…", () => {
				supplyRoutes = []
				if (typeof send_query === "function") send_query("supply_routes")
				renderPhaseActions()
			}))
		if (trainReturnHexes) {
			ui.phase_actions.appendChild(el("div", "action_title", "运补队返回"))
			if (!trainReturnHexes.length) ui.phase_actions.appendChild(el("div", "hint", "没有可建立补给线的格。"))
			for (const label of trainReturnHexes.slice(0, 12))
				ui.phase_actions.appendChild(actionBtn(label, () => {
					const hex = label
					trainReturnHexes = null
					send_action("return_trains", { formation: view.activeFormation, hex })
				}))
			ui.phase_actions.appendChild(actionBtn("取消", () => { trainReturnHexes = null; renderPhaseActions() }))
			return
		}
		if (view.formations.find(x => x.key === view.activeFormation && x.offMapTrains)) {
			ui.phase_actions.appendChild(actionBtn("运补队返回…", () => {
				if (typeof send_query === "function") send_query("return_trains_options")
				renderPhaseActions()
			}))
		}
		if (supplyRoutes) {
			ui.phase_actions.appendChild(el("div", "action_title", "选择补给路线"))
			if (!supplyRoutes.length) ui.phase_actions.appendChild(el("div", "hint", "没有可用路线。"))
			for (const route of supplyRoutes.slice(0, 8)) {
				const label = (route.optimal ? "最佳 · " : "") + (route.track ? "小路 · " : "") + route.head.join(" → ")
				ui.phase_actions.appendChild(actionBtn(label, () => {
					supplyRoutes = null
					send_action("set_supply_route", { formation: view.activeFormation, head: route.head })
				}))
			}
			ui.phase_actions.appendChild(actionBtn("取消", () => { supplyRoutes = null; renderPhaseActions() }))
			return
		}
		if (pendingOrder) {
			ui.phase_actions.appendChild(el("div", "action_title", pendingOrder.kind + " → " + pendingOrder.target))
			if (!orderOptions || !orderDraft) {
				ui.phase_actions.appendChild(el("div", "hint", "正在计算可选项目…"))
				ui.phase_actions.appendChild(actionBtn("取消", () => { pendingOrder = null; orderOptions = null; orderDraft = null; renderPhaseActions() }))
				return
			}
			const options = orderOptions
			const draft = orderDraft
			if ((options.targetUnits || []).length > 1 && draft.kind !== "侦察") {
				ui.phase_actions.appendChild(orderSelect("防守单位",
					options.targetUnits.map(u => ({ value: u.unit, label: u.display + " · 兵力 " + u.steps + "/" + u.maxSteps })),
					draft.defender, value => { draft.defender = value; previewData = null; renderPhaseActions() }))
			}
			const defenderInfo = (options.targetUnits || []).find(u => u.unit === draft.defender)
			if (defenderInfo && defenderInfo.prepared) {
				const label = el("label", "order_check")
				const box = document.createElement("input")
				box.type = "checkbox"
				box.checked = draft.usePreparedDefense !== false
				box.addEventListener("change", () => { draft.usePreparedDefense = box.checked; previewData = null; renderPhaseActions() })
				label.appendChild(box)
				label.appendChild(document.createTextNode("防御方采用防御准备"))
				ui.phase_actions.appendChild(label)
			}
			if (draft.kind === "常规攻击" && (options.assists || []).length) {
				ui.phase_actions.appendChild(orderSelect("助攻单位",
					[{ value: null, label: "无" }].concat(options.assists.map(a => ({ value: a.unit, label: a.display + " · " + a.hex }))),
					draft.assist, value => { draft.assist = value; if (!value) draft.advanceAssist = false; previewData = null; renderPhaseActions() }))
				if (draft.assist) {
					const label = el("label", "order_check")
					const box = document.createElement("input")
					box.type = "checkbox"
					box.checked = !!draft.advanceAssist
					box.addEventListener("change", () => { draft.advanceAssist = box.checked; previewData = null; renderPhaseActions() })
					label.appendChild(box)
					label.appendChild(document.createTextNode("助攻单位随同推进"))
					ui.phase_actions.appendChild(label)
				}
			}
			const isBarrageKind = draft.kind === "杀伤轰击" || draft.kind === "巴祖卡查理"
			const canBarrage = draft.kind === "常规攻击" || draft.kind === "冲击" || isBarrageKind
			if (canBarrage) {
				if (!isBarrageKind) {
					const modes = [{ value: "none", label: "不进行轰击" }]
					if ((options.suppressionAssets || []).length) modes.push({ value: "suppress", label: "压制轰击" })
					if ((options.destructionAssets || []).length) modes.push({ value: "destroy", label: "杀伤轰击" })
					ui.phase_actions.appendChild(orderSelect("轰击方式", modes, draft.barrageMode,
						value => { draft.barrageMode = value; previewData = null; renderPhaseActions() }))
				}
				const mode = draft.barrageMode || "none"
				if (mode !== "none") {
					const assets = mode === "suppress" ? options.suppressionAssets : options.destructionAssets
					if (assets && assets.length) {
						if (!assets.some(a => a.name === draft.asset)) draft.asset = assets[0].name
						ui.phase_actions.appendChild(orderSelect("轰击来源",
							assets.map(a => ({ value: a.name, label: a.name + "（余 " + a.points + " 点）" })),
							draft.asset, value => { draft.asset = value; previewData = null; renderPhaseActions() }))
						const asset = assets.find(a => a.name === draft.asset) || assets[0]
						if (mode === "destroy" && asset.maxDestruction > 1) {
							const points = []
							for (let i = 1; i <= asset.maxDestruction; i++) points.push({ value: i, label: i + " 点" })
							ui.phase_actions.appendChild(orderSelect("使用点数", points, draft.destructionPoints || 1,
								value => { draft.destructionPoints = value; previewData = null; renderPhaseActions() }))
						}
						if (draft.asset !== "巴祖卡查理") {
							const observers = options.observers || []
							if (!observers.some(o => o.unit === draft.observer)) draft.observer = observers[0] ? observers[0].unit : null
							ui.phase_actions.appendChild(orderSelect("观测单位",
								[{ value: null, label: "未选择" }].concat(observers.map(o => ({ value: o.unit, label: o.display + " · " + o.hex }))),
								draft.observer, value => { draft.observer = value; previewData = null; renderPhaseActions() }))
						}
					} else {
						ui.phase_actions.appendChild(el("div", "hint", "没有可用的轰击来源。"))
					}
				}
			}
			const needsObserver = draft.barrageMode && draft.barrageMode !== "none" && draft.asset !== "巴祖卡查理" && !draft.observer
			if (!previewData) {
				if (!needsObserver) {
					ui.phase_actions.appendChild(actionBtn("计算预览", () => {
						previewData = null
						const payload = orderPayload()
						previewQuerySignature = JSON.stringify(payload)
						if (typeof send_query === "function") send_query("preview", payload)
					}, true))
				} else {
					ui.phase_actions.appendChild(el("div", "hint", "请选择观测单位。"))
				}
			} else {
				const mods = previewData.modifiers || []
				if (mods.length) {
					const box = el("div", "preview_box")
					for (const [name, value] of mods)
						box.appendChild(el("div", null, name + " " + (value > 0 ? "+" : "") + value))
					ui.phase_actions.appendChild(box)
				}
				const damage = previewData.damage || []
				if (damage.length) {
					const box = el("div", "preview_box")
					for (const hit of damage)
						box.appendChild(el("div", null, (hit.piece && hit.piece.unit || "") + " · 命中 " + hit.value + "+"))
					ui.phase_actions.appendChild(box)
				}
				const outcomes = previewData.outcomes || {}
				const entries = Object.entries(outcomes).sort((a, b) => b[1] - a[1])
				if (entries.length) {
					const box = el("div", "preview_box")
					for (const [name, count] of entries)
						box.appendChild(el("div", null, name + " × " + count))
					ui.phase_actions.appendChild(box)
				}
			}
			if (previewData)
				ui.phase_actions.appendChild(actionBtn("确认执行", () => {
					const order = orderPayload()
					pendingOrder = null
					orderOptions = null
					orderDraft = null
					previewData = null
					send_action("order", order)
				}, true))
			ui.phase_actions.appendChild(actionBtn("取消", () => {
				pendingOrder = null
				orderOptions = null
				orderDraft = null
				previewData = null
				renderPhaseActions()
			}))
			return
		}
		const unit = selectedUnit ? view.units.find(u => u.id === selectedUnit) : null
		const own = unit && unit.side === view.activeSide && f && unitFormationKey(unit) === f.key
		const entry = view.entryAttack
		if (unit && entry && unit.label === entry.hex && unit.side !== view.activeSide && unit.kind === "战斗单位") {
			ui.phase_actions.appendChild(el("div", "action_title", "6.3 手工记录战果"))
			ui.phase_actions.appendChild(el("div", "hint", "原版为手工结算（完整 SNAFU，常规攻击 +2）：请记录防守方战损或溃退，清空后放置增援。"))
			ui.phase_actions.appendChild(el("div", "hint", unit.name + " · " + unit.label + " · 兵力 " + unit.steps + "/" + unit.maxSteps))
			ui.phase_actions.appendChild(actionBtn("记录战损 1 兵力", () => send_action("record_entry_loss", { unit: unit.id })))
			if (unit.canMove) {
				ui.phase_actions.appendChild(actionBtn("记录溃退落点…", () => {
					selectedReinforcement = null
					reinforcementPlacement = null
					selectedReturning = null
					replacementPick = null
					assemblePick = null
					rebuiltPick = null
					pendingMode = null
					pendingOrder = null
					entryRetreatPick = { unit: unit.id }
					renderReinforceHighlights()
					renderReplacementHighlights()
					renderPhaseActions()
				}))
				ui.phase_actions.appendChild(actionBtn("记录溃退离图，下回合返回", () => send_action("record_entry_exit", { unit: unit.id })))
			}
			if (entryRetreatPick) {
				ui.phase_actions.appendChild(el("div", "hint", "点击该单位的溃退终点（由服务器校验地形）。"))
				ui.phase_actions.appendChild(actionBtn("取消", () => { entryRetreatPick = null; renderPhaseActions() }))
			}
			return
		}
		if (!own) {
			ui.phase_actions.appendChild(el("div", "hint", view.commandResult === "失败"
				? "指控失败：仅可翻面、处理运补队，或由 HQ 主动溃退。"
				: "点击本方算子选择单位；然后移动、交火或冲击。"))
		} else {
			ui.phase_actions.appendChild(el("div", "hint", unit.name + " · " + unit.faceMark + " · 行动 " + unit.action + " · 装甲 " + unit.armor))
			if (pendingMode) {
				ui.phase_actions.appendChild(el("div", "hint", pendingMode === "move" ? "点击目标格移动" : pendingMode === "retreat" ? "点击撤退落点" : "点击敌方单位所在格"))
				ui.phase_actions.appendChild(actionBtn("取消", () => { pendingMode = null; renderPhaseActions() }))
			} else if (!unitOptions) {
				ui.phase_actions.appendChild(el("div", "hint", "正在计算可用行动…"))
			} else {
				const fireLeft = Math.max(0, 2 - (unit.fire || 0))
				ui.phase_actions.appendChild(el("div", "unit_action_stats",
					"剩余移动力 " + (unitOptions.movementLeft == null ? "—" : unitOptions.movementLeft)
					+ " · 火力行动 " + fireLeft + "/2"))
				const addUnitAction = (label, enabled, callback, primary) => {
					const button = actionBtn(label, callback, primary)
					button.disabled = !enabled
					if (!enabled) button.classList.add("disabled_action")
					ui.phase_actions.appendChild(button)
					return button
				}
				const canMove = actions.move_unit && (view.commandResult !== "失败" || unit.kind === "保障队")
					&& (((unitOptions.reachable || []).length) || (unitOptions.movementLeft || 0) > 0)
				addUnitAction("移动", canMove, () => { pendingMode = "move"; renderPhaseActions() })
				const orders = (unitOptions && unitOptions.orders) || {}
				for (const kind of ["射击", "交火", "常规攻击", "冲击", "侦察", "杀伤轰击"]) {
					addUnitAction(kind, !!orders[kind], () => { pendingMode = "order:" + kind; pendingOrder = null; previewData = null; orderOptions = null; orderDraft = null; renderPhaseActions() }, kind === "冲击")
				}
				addUnitAction("翻面", !!unitOptions.canFlip, () => send_action("flip_unit", { unit: selectedUnit }))
				addUnitAction("移动停止", !!(actions.stop_unit && unitOptions.canStop), () => send_action("stop_unit", { unit: selectedUnit }))
				addUnitAction("警戒", !!(actions.screen_unit && unitOptions.canScreen), () => send_action("screen_unit", { unit: selectedUnit }))
				addUnitAction("主动撤退", !!(actions.voluntary_retreat && ((unitOptions.voluntary || []).length || (unitOptions.hqRetreat || []).length)),
					() => { pendingMode = "retreat"; renderPhaseActions() })
				for (const edge of (unitOptions.exits || []))
					ui.phase_actions.appendChild(actionBtn("从" + edge + "离场", () => send_action("voluntary_exit", { unit: selectedUnit, edge })))
			}
		}
		return
	}
	if (view.phase === "增援" && view.reinforcementStep === "宣布") {
		ui.phase_actions.appendChild(el("div", "action_title", "装甲旅增援（可选）"))
		ui.phase_actions.appendChild(actionBtn("不投入，进入补员", () => send_action("announce_brigades", []), true))
		const options = view.announce_options || []
		const selected = []
		for (const brigade of options)
			ui.phase_actions.appendChild(actionBtn("宣布 " + brigade, () => send_action("announce_brigades", [brigade])))
		if (options.length > 1)
			ui.phase_actions.appendChild(actionBtn("两旅都宣布", () => send_action("announce_brigades", options)))
		return
	}
	if (view.phase === "增援" && view.reinforcementStep === "补员") {
		const axis = view.phaseSide === "Axis"
		const arm = axis ? view.replArmAxis : view.replArmAllied
		const inf = axis ? view.replInfAxis : view.replInfAllied
		ui.phase_actions.appendChild(el("div", "action_title", "补员：装甲 " + arm + " · 非装甲 " + inf))
		const list = view.replacement_candidates || []
		for (const c of list) {
			if (c.destroyed) {
				if ((c.hexes || []).length) {
					ui.phase_actions.appendChild(actionBtn("重建 " + c.display + "（点击地图选格）", () => {
						selectedReinforcement = null
						reinforcementPlacement = null
						selectedReturning = null
						assemblePick = null
						assembleRequest = null
						rebuiltPick = null
						entryRetreatPick = null
						pendingMode = null
						pendingOrder = null
						replacementPick = { unit: c.unit, hexes: c.hexes || [] }
						renderReinforceHighlights()
						renderReplacementHighlights()
						renderPhaseActions()
					}))
				} else {
					// C# GiveReplacement 无重建格时仍可记 1 点，在地图外等待重建入场。
					ui.phase_actions.appendChild(actionBtn("重建 " + c.display + "（无重建格，记 1 点等待）", () => send_action("give_replacement", { unit: c.unit })))
				}
			} else {
				ui.phase_actions.appendChild(actionBtn(c.display + "（" + c.kind + "）", () => send_action("give_replacement", { unit: c.unit })))
			}
		}
		if (replacementPick)
			ui.phase_actions.appendChild(el("div", "hint", "点击地图上的重建格"))
		if (replacementPick)
			ui.phase_actions.appendChild(actionBtn("取消重建选择", () => { replacementPick = null; renderReplacementHighlights(); renderPhaseActions() }))
		if (!list.length) ui.phase_actions.appendChild(el("div", "hint", "没有可补员单位。"))
		return
	}
	if (view.phase === "增援" && view.reinforcementStep === "入场") {
		appendReinforcementEntry(sideName(view.phaseSide), true)
		return
	}
	if (view.phase === "配属") {
		const f = view.formations.find(x => x.key === selectedFormation)
		ui.phase_actions.appendChild(el("div", "action_title", sideName(view.phaseSide) + " 配属"))
		for (const item of view.forced_recovery || []) {
			ui.phase_actions.appendChild(el("div", "hint", item.display + " 疲劳 3：保留疲劳只尝试二次激活，或结束激活并降到疲劳 2。"))
			ui.phase_actions.appendChild(actionBtn("保留疲劳，仅尝试二次激活", () => send_action("forced_recovery", { formation: item.key, keep: true })))
			ui.phase_actions.appendChild(actionBtn("结束激活，疲劳降到 2", () => send_action("forced_recovery", { formation: item.key, keep: false }), true))
		}
		if (!f) {
			ui.phase_actions.appendChild(el("div", "hint", "选择左侧本方编队。"))
			return
		}
		if (f.side !== view.phaseSide) {
			ui.phase_actions.appendChild(el("div", "hint", "这是对方编队，只能在你的配属阶段调整本方编队。"))
			return
		}
		if (!f.inPlay) {
			ui.phase_actions.appendChild(el("div", "hint", "该编队当前不在场，无法调整配属。"))
			return
		}
		const hq = formationInfo && formationInfo.key === f.key ? formationInfo.hq : null
		ui.phase_actions.appendChild(el("div", "hint", f.cn + "：可调整支援、独立单位与炮兵。"))
		const support = f.support || []
		if (support.length) {
			ui.phase_actions.appendChild(el("div", "hint", "支援中："))
			for (const key of support) {
				const item = (f.roster || []).find(x => x.unit === key)
				if (item && item.alwaysSupport) {
					ui.phase_actions.appendChild(el("div", "hint", unitLabel(key) + "：只有支援面 · 永久支援"))
					continue
				}
				if ((f.supportTouched || []).includes(key)) {
					ui.phase_actions.appendChild(el("div", "hint", unitLabel(key) + "：本回合已切换过支援状态"))
					continue
				}
				// 已配属独立单位的退出/解除由下方 attached 列表处理。
				if ((f.attached || []).includes(key)) continue
				ui.phase_actions.appendChild(actionBtn("退出支援并集结 " + unitLabel(key) + "…", () => {
					selectedReinforcement = null
					reinforcementPlacement = null
					selectedReturning = null
					replacementPick = null
					rebuiltPick = null
					assemblePick = null
					pendingMode = null
					pendingOrder = null
					const request = ++assembleRequestSeq
					assembleRequest = { kind: "support_exit", formation: f.key, unit: key, request }
					renderReinforceHighlights()
					renderReplacementHighlights()
					if (typeof send_query === "function") send_query("assembly_hexes", { formation: f.key, unit: key, request })
				}))
			}
		}
		const own = (view.units || []).filter(u => u.side === f.side && u.formation === f.id && u.canSupport
			&& !support.includes(u.id) && !(f.supportTouched || []).includes(u.id))
		if (own.length) {
			ui.phase_actions.appendChild(el("div", "hint", "可转入支援："))
			for (const unit of own.slice(0, 8))
				ui.phase_actions.appendChild(actionBtn("转入支援 " + unit.name, () => send_action("toggle_support", { formation: f.key, unit: unit.id, hex: hq || unit.label })))
		}
		const independents = (view.independent_units || []).filter(u => u.side === f.side && !u.commanded
			&& (!u.receive || u.receive[f.key]))
		if (independents.length) {
			ui.phase_actions.appendChild(el("div", "hint", "独立单位："))
			for (const unit of independents.slice(0, 8)) {
				// 永久支援单位只能以支援方式配属。
				if (!unit.alwaysSupport) {
					ui.phase_actions.appendChild(actionBtn("配属 " + unit.display + "（选集结格）", () => {
						selectedReinforcement = null
						reinforcementPlacement = null
						selectedReturning = null
						replacementPick = null
						rebuiltPick = null
						assemblePick = null
						pendingMode = null
						pendingOrder = null
						const request = ++assembleRequestSeq
						assembleRequest = { kind: "attach", formation: f.key, unit: unit.unit, request }
						renderReinforceHighlights()
						renderReplacementHighlights()
						if (typeof send_query === "function") send_query("assembly_hexes", { formation: f.key, unit: unit.unit, request })
					}))
				}
				if (unit.canSupport)
					ui.phase_actions.appendChild(actionBtn("配属并进入支援 " + unit.display, () => send_action("attach_unit", { formation: f.key, unit: unit.unit, support: true })))
				if (unit.canWait)
					ui.phase_actions.appendChild(actionBtn("退到地图外等待 " + unit.display, () => send_action("release_unassigned", { unit: unit.unit })))
			}
		}
		if ((f.attached || []).length) {
			ui.phase_actions.appendChild(el("div", "hint", "已配属："))
			for (const key of f.attached) {
				const attachedItem = (f.roster || []).find(x => x.unit === key)
				if (attachedItem && attachedItem.alwaysSupport) {
					// 永久支援单位不能退出支援，但仍可解除配属并移出地图（C# AddDetachOptions）。
					ui.phase_actions.appendChild(actionBtn("解除配属 " + unitLabel(key) + "（移出地图）", () => send_action("release_unit", { formation: f.key, unit: key, offMap: true })))
					continue
				}
				const supporting = support.includes(key)
				if (supporting) {
					if (!(f.supportTouched || []).includes(key))
						ui.phase_actions.appendChild(actionBtn("退出支援并集结 " + unitLabel(key) + "…", () => {
							selectedReinforcement = null
							reinforcementPlacement = null
							selectedReturning = null
							replacementPick = null
							rebuiltPick = null
							assemblePick = null
							pendingMode = null
							pendingOrder = null
							const request = ++assembleRequestSeq
							assembleRequest = { kind: "release", formation: f.key, unit: key, request }
							renderReinforceHighlights()
							renderReplacementHighlights()
							if (typeof send_query === "function") send_query("assembly_hexes", { formation: f.key, unit: key, request })
						}))
					ui.phase_actions.appendChild(actionBtn("解除配属 " + unitLabel(key) + "（移出地图）", () => send_action("release_unit", { formation: f.key, unit: key, offMap: true })))
				} else {
					// 已配属的独立单位原 formation 是“独立”，不在上面的本单位列表里。
					const ind = (view.independent_units || []).find(x => x.unit === key)
					const onMap = (view.units || []).find(x => x.id === key)
					if (ind && ind.canSupport && !(f.supportTouched || []).includes(key))
						ui.phase_actions.appendChild(actionBtn("转入支援 " + unitLabel(key), () => send_action("toggle_support", { formation: f.key, unit: key, hex: hq || (onMap && onMap.label) })))
					ui.phase_actions.appendChild(actionBtn("解除配属 " + unitLabel(key) + "（留在原格）", () => send_action("release_unit", { formation: f.key, unit: key, offMap: false })))
				}
				ui.phase_actions.appendChild(actionBtn("解除配属 " + unitLabel(key) + "（移出地图）", () => send_action("release_unit", { formation: f.key, unit: key, offMap: true })))
			}
		}
		if (assemblePick)
			ui.phase_actions.appendChild(el("div", "hint", "点击地图上的高亮集结格（" + unitLabel(assemblePick.unit) + "）"))
		if (assemblePick)
			ui.phase_actions.appendChild(actionBtn("取消集结选择", () => { assemblePick = null; renderOptionHighlights(); renderReinforceHighlights(); renderPhaseActions() }))
		ui.phase_actions.appendChild(el("div", "hint", "炮兵：编队 " + f.arty + " + 配属 " + (f.extraArty || 0) + " · 可用 " + (view.artyAvailable || 0)))
		if ((view.artyAvailable || 0) > 0)
			ui.phase_actions.appendChild(actionBtn("炮兵 +1", () => send_action("assign_arty", { formation: f.key })))
		if ((f.extraArty || 0) > 0)
			ui.phase_actions.appendChild(actionBtn("炮兵 -1", () => send_action("release_arty", { formation: f.key })))
		return
	}
	if (view.phase === "激活") {
		const f = view.formations.find(x => x.key === selectedFormation)
		ui.phase_actions.appendChild(el("div", "action_title", "激活阶段 · " + sideName(view.activeSide)))
		if (!f) {
			ui.phase_actions.appendChild(el("div", "hint", "选择左侧编队查看激活选项。"))
		} else if (f.active) {
			ui.phase_actions.appendChild(el("div", "hint", f.cn + " 正在激活。"))
		} else if (f.activatable && f.side === view.activeSide) {
			ui.phase_actions.appendChild(el("div", "hint", "对 " + f.cn + " 执行激活："))
			const preview = commandPreview && commandPreview.formation === f.key ? commandPreview : null
			ui.phase_actions.appendChild(actionBtn("显示指挥修正与概率", () => {
				commandPreview = null
				if (typeof send_query === "function") send_query("command_preview", { formation: f.key })
			}))
			if (preview) {
				const box = el("div", "preview_box")
				for (const [name, value] of preview.modifiers || [])
					box.appendChild(el("div", null, name + " " + (value > 0 ? "+" : "") + value))
				if (!(preview.modifiers || []).length) box.appendChild(el("div", "muted", "没有修正"))
				box.appendChild(el("div", null, "总修正 " + (preview.total > 0 ? "+" : "") + preview.total))
				box.appendChild(el("div", null, "完全 " + Math.round((preview.counts[0] || 0) * 100 / 36) + "% · 部分 "
					+ Math.round((preview.counts[1] || 0) * 100 / 36) + "% · 失败 "
					+ Math.round((preview.counts[2] || 0) * 100 / 36) + "%"))
				ui.phase_actions.appendChild(box)
			}
			ui.phase_actions.appendChild(actionBtn("常规激活", () => send_action("activate", { formation: f.key, mode: "常规激活" }), true))
			const prepare = actionBtn("防御准备", () => send_action("activate", { formation: f.key, mode: "防御准备" }))
			if (preview && !preview.canPrepare) prepare.disabled = true
			ui.phase_actions.appendChild(prepare)
			const recover = actionBtn("疲劳恢复", () => send_action("activate", { formation: f.key, mode: "疲劳恢复" }))
			if (preview && !preview.canRecover) recover.disabled = true
			ui.phase_actions.appendChild(recover)
		} else {
			ui.phase_actions.appendChild(el("div", "hint", f.cn + " 本回合不可激活" + (f.side !== view.activeSide ? "（等待对方）" : "") + "。"))
		}
		return
	}
	ui.phase_actions.appendChild(el("div", "hint", view.prompt || ""))
}

function ensureFormationSelection() {
	const clearUnitIfOtherFormation = () => {
		if (!selectedUnit) return
		const unit = view.units.find(u => u.id === selectedUnit)
		if (!unit) {
			selectedUnit = null
			return
		}
		// 6.3 手工记录时，选中的是敌方单位；不能因为编队切换而清掉。
		const entry = view.entryAttack
		if (entry && unit.label === entry.hex && unit.side !== view.activeSide && unit.kind === "战斗单位")
			return
		const formationKey = unitFormationKey(unit)
		if (formationKey && formationKey !== selectedFormation) selectedUnit = null
	}
	const own = viewerSide()
	const activeDef = view.activeFormation
		? view.formations.find(f => f.key === view.activeFormation)
		: null
	if (activeDef && (!own || activeDef.side === own)) {
		formationSelectionCleared = false
		// 激活中的编队必须保留在左侧可用；但玩家仍可点选其他编队查看资料。
		if (!selectedFormation || !view.formations.some(f => f.key === selectedFormation))
			selectedFormation = view.activeFormation
		clearUnitIfOtherFormation()
		return
	}
	// 玩家主动点掉选中编队后保持“无选中”，不要每次刷新又自动选回来。
	if (formationSelectionCleared) return
	const side = own || view.active || "Axis"
	const current = selectedFormation && view.formations.find(f => f.key === selectedFormation)
	if (current && current.side === side && current.inPlay) {
		clearUnitIfOtherFormation()
		return
	}
	const pool = own ? view.formations.filter(f => f.side === own) : view.formations
	const first = pool.find(f => f.inPlay && f.hasHq)
		|| pool.find(f => f.hasHq)
		|| pool[0]
	selectedFormation = first ? first.key : null
	clearUnitIfOtherFormation()
}

function toggle_historical_weather() {
	if (!view || !view.actions || !view.actions.toggle_historical_weather) return
	send_action("toggle_historical_weather")
}

function request_free_placement() {
	if (!view || !view.actions || !view.actions.request_free_placement) return
	if (view.pending && view.pending.type === "free_placement_request") return
	send_action("request_free_placement")
}

function toggle_stack_detail() {
	stackDetailEnabled = !stackDetailEnabled
	localStorage.setItem("bcs-chir/stack-detail", stackDetailEnabled ? "1" : "0")
	const menu = document.getElementById("stack_detail_menu")
	if (menu) {
		menu.classList.toggle("checked", stackDetailEnabled)
		menu.classList.toggle("unchecked", !stackDetailEnabled)
	}
	if (!stackDetailEnabled) hideStackTooltip()
}

function showStackTooltip(tile, hexEl) {
	if (!stackDetailEnabled || !view) return
	const units = (view.units || []).filter(u => u.label === tile.label)
	const tip = ui.stack_tooltip
	if (!tip) return
	tip.replaceChildren()
	const title = el("div", "stack_title")
	title.appendChild(el("b", null, "格 " + tile.label))
	title.appendChild(el("span", "stack_terrain", tile.terrain || ""))
	title.appendChild(el("span", "stack_count", units.length ? "堆叠 " + units.length : "无单位"))
	tip.appendChild(title)
	if (!units.length) tip.appendChild(el("div", "stack_empty", "该格没有单位。"))
	for (const unit of units) {
		const row = el("div", "stack_unit_row " + (unit.side === "Axis" ? "axis" : "allied"))
		if (unit.image) {
			const img = document.createElement("img")
			img.src = unit.image
			img.alt = unit.name || ""
			row.appendChild(img)
		} else {
			row.appendChild(el("div", "stack_unit_noimg", "无图"))
		}
		const info = el("div", "stack_unit_info")
		const nameRow = el("div", "stack_unit_name")
		nameRow.appendChild(el("span", "stack_unit_name_text", unit.name || unit.display || ""))
		nameRow.appendChild(el("span", "stack_side_tag", sideName(unit.side)))
		info.appendChild(nameRow)
		const face = [unit.faceName, unit.faceMark].filter(Boolean).join(" ")
		if (face) info.appendChild(el("div", "stack_unit_meta", face))
		info.appendChild(el("div", "stack_stats", "兵力 " + unit.steps + "/" + unit.maxSteps
			+ " · 行动 " + unit.action
			+ " · 装甲 " + unit.armor + (unit.armorType && unit.armor > 0 ? " " + unit.armorType : "")))
		info.appendChild(el("div", "stack_stats", "强度 " + unit.strength
			+ " · 射程 " + unit.range
			+ " · 移动 " + unit.move + (unit.moveType ? " " + unit.moveType : "")))
		row.appendChild(info)
		tip.appendChild(row)
	}
	const terrain = mapData && mapData.terrainTypes ? mapData.terrainTypes[tile.terrain] : null
	if (terrain) {
		const flags = []
		if (terrain.combat) flags.push("战斗")
		if (terrain.block) flags.push("阻挡")
		if (terrain.vital) flags.push("关键")
		tip.appendChild(el("div", "stack_terrain_stats", "地形效果：徒步 " + (terrain.leg || "—")
			+ " · 战术 " + (terrain.tac || "—")
			+ " · 卡车 " + (terrain.truck || "—")
			+ (flags.length ? " · " + flags.join("/") : "")))
	}
	tip.hidden = false
}

function hideStackTooltip() {
	if (ui.stack_tooltip) ui.stack_tooltip.hidden = true
}

function onHexClick(tile) {
	if (!view) return
	selectedHex = tile
	const readonly = !view.actions || view.finished || player === "Observer"
	if (readonly) {
		const unitsHere = view.units.filter(u => u.label === tile.label)
		if (unitsHere.length) {
			selectUnit(unitsHere[unitsHere.length - 1].id)
		} else if (selectedUnit) {
			selectedUnit = null
			unitOptions = null
			renderOptionHighlights()
			renderUnits()
			renderPhaseActions()
			renderFormationCard()
		}
		renderHexStatus(tile, false)
		return
	}
	if (entryRetreatPick) {
		const unit = entryRetreatPick.unit
		entryRetreatPick = null
		renderPhaseActions()
		send_action("record_entry_retreat", { unit, hex: tile.label })
		return
	}
	// 自由摆棋申请等待答复期间，双方都不能进行任何摆棋/常规操作，只允许查看。
	if (view.pending && view.pending.type === "free_placement_request") {
		const unitsHere = view.units.filter(u => u.label === tile.label)
		if (unitsHere.length) {
			selectUnit(unitsHere[unitsHere.length - 1].id)
		} else if (selectedUnit) {
			selectedUnit = null
			unitOptions = null
			renderOptionHighlights()
			renderUnits()
			renderPhaseActions()
			renderFormationCard()
		}
		renderHexStatus(tile, false)
		return
	}
	if (view.freePlacement) {
		if (freeAddPick) {
			const unit = freeAddPick
			freeAddPick = null
			send_action("free_add_piece", { unit, hex: tile.label })
			renderPhaseActions()
			return
		}
		const unitsHere = view.units.filter(u => u.label === tile.label)
		if (unitsHere.length) {
			const index = unitsHere.findIndex(u => u.id === selectedUnit)
			const next = index >= 0 ? unitsHere[(index + 1) % unitsHere.length] : unitsHere[unitsHere.length - 1]
			selectUnit(next.id)
			return
		}
		if (selectedUnit) {
			send_action("free_place_piece", { unit: selectedUnit, hex: tile.label })
			return
		}
		return
	}
	if (objectivePick && objectiveChoices.includes(tile.label) && !objectivePick.picked.includes(tile.label)) {
		objectivePick.picked.push(tile.label)
		if (objectivePick.doubled || objectivePick.picked.length >= objectivePick.count) {
			const hexes = objectivePick.doubled ? [tile.label, tile.label] : objectivePick.picked.slice()
			objectivePick = null
			objectiveChoices = []
			renderObjectiveHighlights()
			send_action("set_objectives", { hexes })
		} else {
			renderPhaseActions()
		}
		return
	}
	if (pendingMode && selectedUnit && !selectedReinforcement && !selectedReturning
		&& !replacementPick && !assemblePick && !rebuiltPick && !entryRetreatPick) {
		const unit = view.units.find(u => u.id === selectedUnit)
		if (pendingMode === "move") {
			if (unitOptions && unitOptions.reachable && !unitOptions.reachable.includes(tile.label)) {
				if (ui.hex_status) ui.hex_status.textContent = "该格不可到达"
				return
			}
			send_action("move_unit", { unit: selectedUnit, hex: tile.label })
			pendingMode = null
			renderPhaseActions()
			return
		}
		if (pendingMode === "retreat") {
			if (unitOptions && unitOptions.voluntary && !unitOptions.voluntary.includes(tile.label)) {
				if (ui.hex_status) ui.hex_status.textContent = "该格不是合法的主动撤退落点"
				return
			}
			send_action("voluntary_retreat", { unit: selectedUnit, hex: tile.label })
			pendingMode = null
			renderPhaseActions()
			return
		}
		if (pendingMode.startsWith("order:")) {
			const kind = pendingMode.slice(6)
			const legal = unitOptions && unitOptions.targets && (unitOptions.targets[kind] || []).includes(tile.label)
			if (unitOptions && !legal) {
				if (ui.hex_status) ui.hex_status.textContent = "该格不是合法的" + kind + "目标"
				return
			}
			const enemy = (view.units || []).find(u => u.label === tile.label && u.side !== unit.side && u.kind === "战斗单位")
			if (kind !== "侦察" && !enemy) {
				if (ui.hex_status) ui.hex_status.textContent = "目标格没有敌方战斗单位"
				return
			}
			pendingOrder = { kind, actor: selectedUnit, target: tile.label, defender: enemy ? enemy.id : null }
			previewData = null
			orderOptions = null
			orderDraft = null
			pendingMode = null
			if (typeof send_query === "function")
				send_query("order_options", { actor: selectedUnit, kind, target: tile.label, defender: enemy ? enemy.id : null })
			renderPhaseActions()
			return
		}
	}
	if (assemblePick) {
		if ((assemblePick.hexes || []).includes(tile.label)) {
			const request = assemblePick
			assemblePick = null
			renderReinforceHighlights()
			if (request.kind === "attach")
				send_action("attach_unit", { formation: request.formation, unit: request.unit, hex: tile.label })
			else if (request.kind === "support_exit")
				send_action("toggle_support", { formation: request.formation, unit: request.unit, hex: tile.label })
			else
				send_action("release_unit", { formation: request.formation, unit: request.unit, offMap: false, hex: tile.label })
			return
		}
		assemblePick = null
		renderOptionHighlights()
		renderReinforceHighlights()
	}
	if (rebuiltPick) {
		if ((rebuiltPick.hexes || []).includes(tile.label)) {
			const unit = rebuiltPick.unit
			rebuiltPick = null
			renderReinforceHighlights()
			send_action("return_rebuilt", { unit, hex: tile.label })
			return
		}
		rebuiltPick = null
		renderOptionHighlights()
		renderReinforceHighlights()
	}
	if (selectedReturning) {
		const item = (view.returning_pending || []).find(p => p.unit === selectedReturning)
		if (item && item.hexes.includes(tile.label)) {
			send_action("return_retreated", { unit: selectedReturning, hex: tile.label })
			selectedReturning = null
			renderReinforceHighlights()
			return
		}
	}
	if (replacementPick && replacementPick.hexes.includes(tile.label)) {
		send_action("give_replacement", { unit: replacementPick.unit, hex: tile.label })
		replacementPick = null
		renderReplacementHighlights()
		return
	}
	if (selectedReinforcement) {
		const pending = (view.reinforcements_pending || []).find(p => p.unit === selectedReinforcement)
		if (!pending) {
			selectedReinforcement = null
			reinforcementPlacement = null
			renderReinforceHighlights()
			return
		}
		const hexes = reinforcementPlacement && reinforcementPlacement.unit === pending.unit
			? reinforcementPlacement.hexes
			: pending.hexes
		if (hexes.includes(tile.label)) {
			send_action("place_reinforcement", {
				unit: pending.unit,
				hex: tile.label,
				face: reinforcementFace == null ? pending.face : reinforcementFace,
				support: reinforcementSupport,
			})
			selectedReinforcement = null
			reinforcementPlacement = null
			renderReinforceHighlights()
			return
		}
	}
	if (!pendingMode && view.actions.move_unit && selectedUnit && unitOptions
		&& (unitOptions.reachable || []).includes(tile.label)
		&& !selectedReinforcement && !selectedReturning && !replacementPick
		&& !assemblePick && !rebuiltPick && !entryRetreatPick
		&& !view.units.some(u => u.label === tile.label)) {
		send_action("move_unit", { unit: selectedUnit, hex: tile.label })
		return
	}
	for (const hexEl of Object.values(hexEls)) hexEl.classList.remove("selected")
	const hexEl = hexEls[tile.label]
	if (hexEl) hexEl.classList.add("selected")
	const unitsHere = view.units.filter(u => u.label === tile.label)
	if (unitsHere.length) {
		const index = unitsHere.findIndex(u => u.id === selectedUnit)
		const next = index >= 0 ? unitsHere[(index + 1) % unitsHere.length] : unitsHere[unitsHere.length - 1]
		selectUnit(next.id)
	} else if (selectedUnit) {
		selectedUnit = null
		unitOptions = null
		renderOptionHighlights()
		renderUnits()
		renderPhaseActions()
		renderFormationCard()
	}
	renderHexStatus(tile, !!view.actions && !!view.actions.clear_screen)
}

function renderHexStatus(tile, allowActions) {
	if (!ui.hex_status || !view) return
	ui.hex_status.replaceChildren()
	const marks = (tile.marks || []).join("、") || "无"
	ui.hex_status.appendChild(el("div", "hex_title", "格 " + tile.label + " · " + tile.terrain + " · " + marks))
	const units = view.units.filter(u => u.label === tile.label)
	for (const unit of units) {
		const button = el("button", "hex_unit", unit.name + " · " + sideName(unit.side) + " · " + unit.faceMark)
		button.addEventListener("click", () => selectUnit(unit.id))
		ui.hex_status.appendChild(button)
		if (allowActions && unit.screening && unit.side === player) {
			const clear = el("button", "hex_unit", "解除警戒 " + unit.name)
			clear.addEventListener("click", () => send_action("clear_screen", { unit: unit.id }))
			ui.hex_status.appendChild(clear)
		}
		if (view.actions && view.actions.mark_destroyed) {
			const kill = el("button", "hex_unit", "标记歼灭 " + unit.name)
			kill.addEventListener("click", () => {
				if (!confirm("确定将 " + unit.name + " 标记为歼灭并移出地图？")) return
				send_action("mark_destroyed", { unit: unit.id })
			})
			ui.hex_status.appendChild(kill)
		}
		if (view.actions && view.actions.manual_step_loss && unit.maxSteps > 0) {
			const loss = el("button", "hex_unit", "损失 1 兵力 " + unit.name + "（" + unit.steps + "/" + unit.maxSteps + "）")
			loss.addEventListener("click", () => send_action("manual_step_loss", { unit: unit.id }))
			ui.hex_status.appendChild(loss)
		}
	}
}

function el(tag, cls, text) {
	const node = document.createElement(tag)
	if (cls) node.className = cls
	if (text != null) node.textContent = text
	return node
}

function formationStatus(f) {
	if (f.destroyedByLosses) return "编队摧毁"
	if (f.keepingCommandForArrival) return "等待增援"
	if (f.closed) return "结束"
	if (f.active) return "激活中"
	if (f.done) return "已使用"
	return "未激活"
}

function formationStatusClass(f) {
	if (f.destroyedByLosses) return "destroyed"
	if (f.keepingCommandForArrival) return "awaiting"
	if (f.closed) return "closed"
	if (f.active) return "active"
	if (f.done) return "done"
	return "ready"
}

function armorBadge(mark) {
	const badge = el("span", "fc_armor_badge kind-" + mark.kind)
	badge.appendChild(document.createTextNode(String(mark.value)))
	if (mark.range > 1) {
		const sup = document.createElement("sup")
		sup.textContent = String(mark.range)
		badge.appendChild(sup)
	}
	const names = { "受限": "受限装甲", "红": "红色装甲", "拒止": "拒止装甲" }
	badge.title = (names[mark.kind] || mark.kind) + " " + mark.value + (mark.range > 1 ? " · 射程 " + mark.range : "")
	return badge
}

function renderFormationList() {
	if (!ui.formation_list || !view) return
	ui.formation_list.replaceChildren()
	const own = viewerSide()
	const active = view.active && view.active !== "None" ? view.active : (view.phaseSide || "Axis")
	const side = own || active
	const headerText = view.finished
		? "剧本结束 · 仅供查看"
		: own
			? sideName(own) + " 我方编队" + (view.active === own ? " · 当前行动" : " · 等待" + sideName(active) + "行动")
			: "当前行动：" + sideName(active) + (view.phase ? " · " + view.phase + "阶段" : "")
	const header = el("div", "formation_side_header", headerText)
	header.style.color = side === "Axis" ? "var(--axis)" : "var(--allied)"
	ui.formation_list.appendChild(header)
	ui.formation_list.appendChild(el("div", "formation_legend", "左侧色条＝编队识别色　·　右侧徽章＝激活状态"))
	const list = view.formations.filter(f => f.side === side && (f.inPlay || f.awaitingReturn))
	if (!list.length) {
		ui.formation_list.appendChild(el("div", "formation_empty", "本阶段没有在场编队。"))
		return
	}
	for (const f of list) {
		const card = el("div", "formation_card" + (f.active ? " active" : "") + (f.reinforcePending ? " reinforce" : "") + (selectedFormation === f.key ? " selected" : ""))
		card.style.background = selectedFormation === f.key ? "#e2ece0" : (f.reinforcePending ? "#e3f1db" : "#fcfaf4")
		card.style.setProperty("--formation-color", f.color || (side === "Axis" ? "#52606a" : "#b02a1f"))
		card.title = f.cn + "　" + (f.arm || "") + (f.hasHq ? "　指挥半径 " + f.radius + "　效率 " + f.efficiency + "　队属炮兵 " + f.arty : "") + "　｜　左侧色条为编队识别色；点击打开/关闭详情，悬停高亮"
		card.addEventListener("click", () => {
			if (ui.formation_dialog && ui.formation_dialog.open && formationDialogKey === f.key) {
				close_dialog("formation_dialog")
				return
			}
			if (selectedFormation !== f.key) selectFormation(f.key)
			formationDialogKey = f.key
			openFormationDialog(f.key)
		})
		card.addEventListener("contextmenu", event => { event.preventDefault(); openFormationDialog(f.key) })
		card.addEventListener("mouseenter", () => { hoverFormation = f.key; renderUnits() })
		card.addEventListener("mouseleave", () => { hoverFormation = null; renderUnits() })

		const head = el("div", "fc_head")
		head.appendChild(el("div", "fc_name", f.cn))
		const status = el("div", "fc_status " + formationStatusClass(f), formationStatus(f))
		status.title = "激活状态：" + formationStatus(f)
		head.appendChild(status)
		const armor = el("div", "fc_armor")
		for (const mark of f.armorMarks || []) armor.appendChild(armorBadge(mark))
		head.appendChild(armor)
		card.appendChild(head)

		const body = el("div", "fc_body")
		if (f.insignia) {
			const img = document.createElement("img")
			img.className = "fc_insignia"
			img.src = f.insignia
			img.alt = ""
			img.onerror = () => { img.style.display = "none" }
			body.appendChild(img)
		} else {
			body.appendChild(el("div", "fc_insignia fc_no_icon", f.arm || "—"))
		}
		const stats = el("div", "fc_stats")
		const fatigue = el("div", "fc_fatigue", "疲劳: " + f.fatigueText)
		if (f.fatigue >= 3) fatigue.classList.add("danger")
		stats.appendChild(fatigue)
		if (f.artyTotal > 0) {
			const arty = el("div", "fc_arty", "炮兵: " + f.artyAvailable + "/" + f.artyTotal)
			if (f.artyAvailable === 0 && f.artyTotal > 0) arty.classList.add("danger")
			stats.appendChild(arty)
		}
		if (f.hasHq)
			stats.appendChild(el("div", "fc_eff", "效率: " + f.efficiency))
		else
			stats.appendChild(el("div", "fc_eff", f.arm === "炮兵" ? "可自由配属的炮兵资产" : "不参与编队激活"))
		const flags = el("div", "fc_flags")
		if (f.destroyedByLosses) flags.appendChild(el("span", "fc_flag danger", "编队摧毁 · 指挥所离场"))
		if (f.keepingCommandForArrival) flags.appendChild(el("span", "fc_flag danger", "编队摧毁 · 指挥所留场接收增援"))
		if (f.prepared) flags.appendChild(el("span", "fc_flag", "防御准备"))
		if (f.coordinated) flags.appendChild(el("span", "fc_flag", "协调"))
		if (f.supplyBlocked > 0) flags.appendChild(el("span", "fc_flag danger", "主补给线受阻 " + f.supplyBlocked + " 级"))
		if (f.reinforcePending) flags.appendChild(el("span", "fc_flag", "增援待入场"))
		if (flags.childNodes.length) stats.appendChild(flags)
		body.appendChild(stats)
		card.appendChild(body)
		ui.formation_list.appendChild(card)
	}
}

function renderFormationCard() {
	if (!ui.formation_card || !view) return
	ui.formation_card.replaceChildren()
	const f = view.formations.find(x => x.key === selectedFormation)
	if (!f) {
		ui.formation_card.appendChild(el("div", "muted", "点击左侧编队卡片打开详情弹窗；点击地图上的算子查看单位。"))
		return
	}
	const titleRow = el("div", "card_title_row")
	titleRow.appendChild(el("div", "card_title", f.cn + " · " + f.display))
	const detail = el("button", "card_button", "详情")
	detail.title = "打开/关闭编队详情弹窗"
	detail.addEventListener("click", () => toggleFormationDialog(f.key))
	titleRow.appendChild(detail)
	const locate = el("button", "card_button", "定位")
	locate.title = "定位到该编队当前选中单位或指挥所"
	locate.addEventListener("click", () => locateFormation(f))
	titleRow.appendChild(locate)
	ui.formation_card.appendChild(titleRow)
	ui.formation_card.appendChild(el("div", "card_sub", sideName(f.side) + " / " + (f.arm || "—") + (f.hasHq ? " · 指挥半径 " + f.radius : "")))
	ui.formation_card.appendChild(el("div", "muted", "编队详情在弹窗中查看；再次点击左侧编队卡片或弹窗 ✕ 可关闭。"))

	if (selectedUnit) {
		const unit = view.units.find(u => u.id === selectedUnit)
		if (unit) {
			const block = el("div", "unit_block")
			block.appendChild(el("div", "card_title", unit.name))
			const faceText = unit.faceName && unit.faceName === unit.faceMark
				? unit.faceName
				: [unit.faceName, unit.faceMark].filter(Boolean).join(" ")
			block.appendChild(el("div", null, "面 " + faceText + " · 行动 " + unit.action + " · 装甲 " + unit.armor + (unit.armorType ? " " + unit.armorType : "") + " · 强度 " + unit.strength + (unit.strengthType ? " " + unit.strengthType : "")))
			block.appendChild(el("div", null, "射程 " + unit.range + " · 移动 " + unit.move + " " + (unit.moveType || "")))
			block.appendChild(el("div", null, "兵力 " + unit.steps + " / " + unit.maxSteps + " · 位置 " + unit.label + " · " + terrainName(unit.label)))
			ui.formation_card.appendChild(block)
		}
	}
}

function terrainName(label) {
	const tile = mapData && mapData.tiles.find(t => t.label === label)
	return tile ? tile.terrain : ""
}

function unitLabel(key) {
	const parts = String(key).split("|")
	return parts.length === 3 ? parts[1] + " " + parts[2] : key
}

// 单位所属的“可行动编队”：独立单位配属后由 command 字段给出，不能只看 unit.formation。
function unitFormationKey(unit) {
	if (!unit) return null
	if (unit.command) return unit.command
	if (unit.formation && unit.formation !== "独立") return unit.side + "|" + unit.formation
	return null
}

function sideName(side) {
	return side === "Axis" ? "轴心" : side === "Allied" ? "苏军" : side
}

// 玩家视角的阵营；观战/回放未指定视角时返回 null（使用当前行动方）。
function viewerSide() {
	return typeof player !== "undefined" && (player === "Axis" || player === "Allied") ? player : null
}

function renderHud() {
	if (!view) return
	if (ui.axis_stat) ui.axis_stat.textContent = "编队 " + view.formations.filter(f => f.side === "Axis" && f.hasHq && f.done).length + " / " + view.formations.filter(f => f.side === "Axis" && f.hasHq).length
	if (ui.allied_stat) ui.allied_stat.textContent = "编队 " + view.formations.filter(f => f.side === "Allied" && f.hasHq && f.done).length + " / " + view.formations.filter(f => f.side === "Allied" && f.hasHq).length
	const roleAxis = document.getElementById("role_Axis")
	const roleAllied = document.getElementById("role_Allied")
	if (roleAxis) roleAxis.classList.toggle("active", view.active === "Axis")
	if (roleAllied) roleAllied.classList.toggle("active", view.active === "Allied")
	const header = document.querySelector("header")
	if (header) {
		header.classList.toggle("active-axis", view.active === "Axis")
		header.classList.toggle("active-allied", view.active === "Allied")
	}
	if (ui.turn_info) {
		ui.turn_info.replaceChildren()
		const current = view.finished || view.active === "None"
			? "剧本结束"
			: "当前行动：" + sideName(view.active)
		ui.turn_info.appendChild(el("div", "current_player", current))
		ui.turn_info.appendChild(el("div", null, "第 " + view.turn + " 回合 · " + (view.turnDate || "") + " · " + (view.phase || "")))
		ui.turn_info.appendChild(el("div", "weather", "天气 " + (view.weather || "") + " · 空军 苏军 " + (view.airTotal - view.airUsed) + "/" + view.airTotal + " · 轴心 " + ((view.axisAir || 0) - (view.axisAirUsed || 0)) + "/" + (view.axisAir || 0)))
	}
	if (ui.prompt) ui.prompt.textContent = view.prompt || ""
	if (ui.phase_button) {
		const canEndActivation = !!view.actions?.end_activation
		const canEndPhase = !!view.actions?.end_phase
		ui.phase_button.disabled = !(canEndActivation || canEndPhase)
		ui.phase_button.textContent = view.freePlacement ? "自由摆棋中"
			: (view.pending && view.pending.type === "free_placement_request") ? "等待申请答复"
				: canEndActivation ? "结束激活" : canEndPhase ? "结束阶段" : "等待"
	}
}

function toggle_formation_panel() {
	const panel = document.getElementById("formation_panel")
	if (!panel) return
	if (window.matchMedia("(max-width: 900px)").matches)
		panel.classList.toggle("open")
	else
		document.body.classList.toggle("hide_formations")
}

function toggle_log_panel() {
	const aside = document.querySelector("aside")
	if (!aside) return
	if (window.matchMedia("(max-width: 900px)").matches) {
		aside.hidden = false
		aside.classList.toggle("open")
	} else {
		aside.hidden = false
		document.body.classList.toggle("hide_log")
	}
}

function toggle_grid() {
	gridVisible = !gridVisible
	if (ui.hex_layer) ui.hex_layer.classList.toggle("no-grid", !gridVisible)
	const menu = document.getElementById("grid_menu")
	if (menu) {
		menu.classList.toggle("checked", gridVisible)
		menu.classList.toggle("unchecked", !gridVisible)
	}
}

function toggle_roads() {
	roadsVisible = !roadsVisible
	if (ui.road_layer) ui.road_layer.style.display = roadsVisible ? "" : "none"
	const menu = document.getElementById("roads_menu")
	if (menu) {
		menu.classList.toggle("checked", roadsVisible)
		menu.classList.toggle("unchecked", !roadsVisible)
	}
}

function toggle_msr() {
	msrVisible = !msrVisible
	if (ui.msr_layer) ui.msr_layer.style.display = msrVisible ? "" : "none"
	const menu = document.getElementById("msr_menu")
	if (menu) {
		menu.classList.toggle("checked", msrVisible)
		menu.classList.toggle("unchecked", !msrVisible)
	}
	if (msrVisible) drawMsr()
}

function toggle_out_of_command() {
	outOfCommandVisible = !outOfCommandVisible
	renderUnits()
	const menu = document.getElementById("out_of_command_menu")
	if (menu) {
		menu.classList.toggle("checked", outOfCommandVisible)
		menu.classList.toggle("unchecked", !outOfCommandVisible)
	}
}

function toggle_safe_path() {
	safePathVisible = !safePathVisible
	renderUnits()
	const menu = document.getElementById("safe_path_menu")
	if (menu) {
		menu.classList.toggle("checked", safePathVisible)
		menu.classList.toggle("unchecked", !safePathVisible)
	}
}

function on_update() {
	if (!ensureMap()) return
	if (!ui.map) cacheUi()
	const phaseKey = (view.phase || "") + "|" + (view.reinforcementStep || "") + "|" + (view.phaseSide || "") + "|" + (view.activeSide || "")
	if (lastPhaseKey !== null && lastPhaseKey !== phaseKey) {
		selectedReinforcement = null
		reinforcementPlacement = null
		selectedReturning = null
		replacementPick = null
		assemblePick = null
		assembleRequest = null
		rebuiltPick = null
		entryRetreatPick = null
		trainReturnHexes = null
		supplyRoutes = null
		pendingMode = null
		pendingOrder = null
		previewData = null
		orderOptions = null
		orderDraft = null
		objectivePick = null
		objectiveChoices = []
		selectedUnit = null
		unitOptions = null
		formationInfo = null
		commandPreview = null
	}
	lastPhaseKey = phaseKey
	if (lastActiveFormation !== view.activeFormation) {
		lastActiveFormation = view.activeFormation
		pendingMode = null
		pendingOrder = null
		previewData = null
		orderOptions = null
		orderDraft = null
		selectedUnit = null
		unitOptions = null
		objectivePick = null
		objectiveChoices = []
		formationInfo = null
		commandPreview = null
		if (view.activeFormation) selectedFormation = view.activeFormation
	}
	if (!view.actions || view.finished) {
		// 回放/终局是只读的：清掉上一个实时状态的半途选择、预览与高亮状态。
		pendingMode = null
		pendingOrder = null
		previewData = null
		orderOptions = null
		orderDraft = null
		objectivePick = null
		objectiveChoices = []
		assemblePick = null
		assembleRequest = null
		selectedReinforcement = null
		reinforcementPlacement = null
		selectedReturning = null
		replacementPick = null
		rebuiltPick = null
		entryRetreatPick = null
		trainReturnHexes = null
		supplyRoutes = null
		selectedUnit = null
		unitOptions = null
		freeAddPick = null
		formationInfo = null
		commandPreview = null
	}
	if (!view.freePlacement) freeAddPick = null
	else if (freeAddPick && !(view.freeTray || []).some(item => item.unit === freeAddPick))
		freeAddPick = null
	if (view.pending && view.pending.type === "free_placement_request") {
		// 申请等待答复期间双方都不能操作，清掉所有半途的选择状态。
		pendingMode = null
		pendingOrder = null
		previewData = null
		orderOptions = null
		orderDraft = null
		objectivePick = null
		objectiveChoices = []
		freeAddPick = null
		entryRetreatPick = null
		trainReturnHexes = null
		supplyRoutes = null
	}
	if (selectedUnit && !(view.units || []).some(u => u.id === selectedUnit)) {
		selectedUnit = null
		unitOptions = null
	}
	if (selectedReinforcement && !(view.reinforcements_pending || []).some(p => p.unit === selectedReinforcement)) {
		selectedReinforcement = null
		reinforcementPlacement = null
	}
	if (replacementPick && !(view.replacement_candidates || []).some(c => c.unit === replacementPick.unit)) {
		replacementPick = null
	}
	if (selectedReturning && !(view.returning_pending || []).some(p => p.unit === selectedReturning))
		selectedReturning = null
	if (entryRetreatPick && (!view.entryAttack || !(view.units || []).some(u => u.id === entryRetreatPick.unit)))
		entryRetreatPick = null
	if (assemblePick && (assemblePick.formation !== selectedFormation || !(view.formations || []).some(f => f.key === assemblePick.formation)))
		assemblePick = null
	if (assembleRequest && assembleRequest.formation !== selectedFormation)
		assembleRequest = null
	if (rebuiltPick && !(view.rebuilt_pending || []).some(p => p.unit === rebuiltPick.unit))
		rebuiltPick = null
	if (view.objectivesChosen && objectivePick) {
		objectivePick = null
		objectiveChoices = []
	}
	if (!view.activeFormation) {
		pendingMode = null
		pendingOrder = null
		previewData = null
		orderOptions = null
		orderDraft = null
	}
	ensureFormationSelection()
	if (selectedUnit) {
		// 状态更新后旧的单位选项可能已过期；等本次 query 回复再显示动作。
		unitOptions = null
		const unit = (view.units || []).find(u => u.id === selectedUnit)
		const tile = unit && mapData ? mapData.tiles.find(t => t.label === unit.label) : null
		if (tile) selectedHex = tile
	}
	renderUnits()
	renderTrafficHighlights()
	drawMsr()
	drawObjectiveOutlines()
	renderHud()
	renderFormationList()
	renderFormationCard()
	renderPhaseActions()
	renderHeaderActions()
	renderOptionHighlights()
	renderReinforceHighlights()
	renderReplacementHighlights()
	renderObjectiveHighlights()
	renderOpenDialogs()
	renderChoiceDialog()
	syncMenuToggles()
	syncHeaderHeight()
	hideStackTooltip()
	if (selectedUnit && view.activeFormation) querySelectedUnit()
	if (selectedFormation) querySelectedFormation()
	if (selectedReinforcement) {
		reinforcementPlacement = null
		queryReinforcement(reinforcementFace, reinforcementSupport)
	}
	if (selectedHex) renderHexStatus(selectedHex, !!view.actions && !!view.actions.clear_screen)
}

function inferLogPrefix(text) {
	if (/^第\s*\d+\s*回合/.test(text)) return ".h1 " + text
	if (/^(阶段[:：]|进入.+阶段)/.test(text)) return ".h2 " + text
	if (/^(激活\s|.+激活|冲击|交火|常规攻击|杀伤轰击|巴祖卡查理|射击|侦察|战斗结算)/.test(text)) return ".h3 " + text
	if (/^(事件[:：]|.*(损失|阵亡|溃退|溃散|孤立|阻挡|失败))/.test(text)) return "!" + text
	if (/^(天气|空军|先手|补员|.*指控检定|.*指挥修正|.*补给|.*入场|.*配属|.*结束|剧本)/.test(text)) return ">" + text
	return text
}

function on_log(text, ix) {
	// PoG-style structured log: prefixes select hierarchy/group styling.
	const div = document.createElement("div")
	if (typeof text !== "string") text = String(text)
	if (!/^[>*.!#]/.test(text)) text = inferLogPrefix(text)
	if (text.startsWith(">")) {
		text = text.substring(1)
		div.classList.add("i")
	}
	if (text.startsWith("*")) {
		text = text.substring(1)
		div.classList.add("bold")
	}
	if (text.startsWith("!")) {
		text = "❗ " + text.substring(1)
		div.classList.add("alert")
	} else if (text.startsWith("#ax")) {
		text = text.substring(4)
		div.classList.add("h4", "axis")
		logGroup = "axis"
	} else if (text.startsWith("#al")) {
		text = text.substring(4)
		div.classList.add("h4", "allied")
		logGroup = "allied"
	} else if (text.startsWith(".h1")) {
		text = text.substring(4)
		div.classList.add("h1")
		logGroup = null
	} else if (text.startsWith(".h2")) {
		text = text.substring(4)
		div.classList.add("h2")
		logGroup = null
	} else if (text.startsWith(".h3ax")) {
		text = text.substring(6)
		div.classList.add("h3", "axis")
		logGroup = "axis"
	} else if (text.startsWith(".h3al")) {
		text = text.substring(6)
		div.classList.add("h3", "allied")
		logGroup = "allied"
	} else if (text.startsWith(".h3")) {
		text = text.substring(4)
		div.classList.add("h3")
	} else if (text === "") {
		logGroup = null
	}
	if (logGroup)
		div.classList.add("group", logGroup)
	div.textContent = text
	return div
}

/* ---------- auxiliary tables (top toolbar dialogs) ---------- */

function installDialogBackdrops() {
	for (const id of ["turn_dialog", "reinforce_dialog", "replace_dialog", "terrain_dialog", "victory_dialog", "loss_dialog", "formation_dialog", "reinforce_tray_dialog"]) {
		const dialog = document.getElementById(id)
		if (!dialog) continue
		dialog.addEventListener("click", event => {
			if (event.target === dialog) dialog.close()
		})
	}
	if (!document.body.dataset.formationDialogOutside) {
		document.body.dataset.formationDialogOutside = "1"
		document.addEventListener("pointerdown", event => {
			const dialog = document.getElementById("formation_dialog")
			if (!dialog || !dialog.open) return
			if (dialog.contains(event.target)) return
			// 编队卡片/详情按钮自己负责打开或关闭，避免先关后开
			if (event.target.closest && event.target.closest("#formation_list .formation_card, #formation_card .card_button")) return
			dialog.close()
		})
	}
}

function renderChoiceDialog() {
	const dialog = ui.choice_dialog
	const body = ui.choice_dialog_body
	if (!dialog || !body) return
	if (!view || !view.actions) {
		if (dialog.open) dialog.close()
		return
	}
	if (!dialog.dataset.cancelBound) {
		dialog.dataset.cancelBound = "1"
		dialog.addEventListener("cancel", event => {
			event.preventDefault()
			renderChoiceDialog()
		})
	}
	const pending = view && view.pending
	const supported = pending && (pending.type === "combat_choice" || pending.type === "move_choice" || pending.type === "supply_choice" || pending.type === "free_placement_request")
	if (!supported || pending.side !== player) {
		if (dialog.open) dialog.close()
		return
	}
	body.replaceChildren()
	body.appendChild(el("p", "hint", (pending.orderSummary || "") + " · 等待你选择"))
	const titles = {
		prepared: "防守方是否采用防御准备？",
		defender: "选择防守单位",
		loss: "选择承受损失的单位",
		retreat: "选择撤退落点",
		supply: "选择主补给线",
		free_placement: pending.enter ? "对手申请进入自由摆棋" : "对手申请结束自由摆棋",
	}
	body.appendChild(el("div", "action_title", titles[pending.stage] || pending.stage))
	for (const option of pending.options || []) {
		const button = el("button", "choice_option", option.label)
		button.addEventListener("click", () => {
			if (pending.type === "supply_choice")
				send_action("choose_supply_route", { head: option.value })
			else if (pending.type === "free_placement_request")
				send_action("answer_free_placement", { choice: !!option.value })
			else
				send_action("choose_combat", { choice: option.value })
		})
		body.appendChild(button)
	}
	if (!dialog.open) {
		if (typeof dialog.showModal === "function") dialog.showModal()
		else dialog.setAttribute("open", "")
	}
}

function open_dialog(id) {
	const dialog = document.getElementById(id)
	if (!dialog || dialog.open) return
	renderDialog(id)
	if (typeof dialog.showModal === "function") dialog.showModal()
	else dialog.setAttribute("open", "")
}

function close_dialog(id) {
	const dialog = document.getElementById(id)
	if (dialog) dialog.close ? dialog.close() : dialog.removeAttribute("open")
}

function renderOpenDialogs() {
	for (const id of ["turn_dialog", "reinforce_dialog", "replace_dialog", "terrain_dialog", "victory_dialog", "loss_dialog", "formation_dialog", "reinforce_tray_dialog"]) {
		const dialog = document.getElementById(id)
		if (dialog && dialog.open) renderDialog(id)
	}
}

function renderDialog(id) {
	if (id === "turn_dialog") renderTurnDialog()
	else if (id === "reinforce_dialog") renderReinforceDialog()
	else if (id === "replace_dialog") renderReplaceDialog()
	else if (id === "terrain_dialog") renderTerrainDialog()
	else if (id === "victory_dialog") renderVictoryDialog()
	else if (id === "loss_dialog") renderLossDialog()
	else if (id === "formation_dialog") renderFormationDialog()
	else if (id === "reinforce_tray_dialog") renderReinforceTrayDialog()
}

function table(headers, rows, currentIndex) {
	const t = el("table", "bcs_table")
	const thead = el("thead")
	const tr = el("tr")
	for (const h of headers) tr.appendChild(el("th", null, h))
	thead.appendChild(tr)
	t.appendChild(thead)
	const tbody = el("tbody")
	rows.forEach((row, index) => {
		const r = el("tr", index === currentIndex ? "current" : "")
		for (const cell of row) {
			const td = el("td", null, cell)
			r.appendChild(td)
		}
		tbody.appendChild(r)
	})
	t.appendChild(tbody)
	return t
}

function scenarioStatic() {
	if (!static_view) return { turns: [], reinforcements: [], replacements: [] }
	if (static_view.scenarios && view && static_view.scenarios[view.scenario])
		return static_view.scenarios[view.scenario]
	return static_view
}

function turnDef(turn) {
	return (scenarioStatic().turns || []).find(t => t.turn === turn) || null
}

function arrivalsForTurn(turn) {
	return (scenarioStatic().reinforcements || []).filter(r => r.turn === turn)
}

function arrivalStats(r) {
	const maxSteps = r.maxSteps || 0
	const steps = r.initialSteps != null ? r.initialSteps : (r.steps || maxSteps)
	const line1 = "兵力 " + (maxSteps > 0 ? steps + "/" + maxSteps : "—")
		+ " · 行动 " + (r.action || 0)
		+ " · 装甲 " + (r.armor || 0) + (r.armorType && r.armor > 0 ? " " + r.armorType : "")
	const line2 = "强度 " + (r.strength || 0) + (r.strengthType && r.strength > 0 ? " " + r.strengthType : "")
		+ " · 射程 " + (r.range || 0)
		+ " · 移动 " + (r.move || 0) + (r.moveType ? " " + r.moveType : "")
	return [line1, line2]
}

function arrivalCard(r) {
	const card = el("div", "arrival_card")
	card.title = r.note || ""
	if (r.image) {
		const img = document.createElement("img")
		img.src = r.image
		img.alt = r.display || unitLabel(r.unit)
		card.appendChild(img)
	} else {
		card.appendChild(el("div", "arrival_no_image", "无图"))
	}
	const info = el("div", "arrival_info")
	info.appendChild(el("div", "arrival_name", r.display || unitLabel(r.unit)))
	info.appendChild(el("div", "arrival_meta", (r.formationCn || r.formation || "")
		+ " · " + sideName(r.side)
		+ " · " + (r.entry === "HQ" ? "HQ 处抵达" : "入场区 " + (r.entry || "—"))))
	const [line1, line2] = arrivalStats(r)
	info.appendChild(el("div", "arrival_stats", line1))
	info.appendChild(el("div", "arrival_stats", line2))
	card.appendChild(info)
	return card
}

function turnWeatherText(t) {
	if (view && t.turn === view.turn && view.weather)
		return view.weather + (view.weatherRoll ? "（掷骰 " + view.weatherRoll + "）" : "")
	if (t.weather) return t.weather
	if (t.turn < (view ? view.turn : 0)) return "已判定"
	return "掷骰"
}

function renderTurnDialog() {
	if (!ui.turn_dialog_body) return
	const previousList = ui.turn_dialog_body.querySelector(".turn_track_list")
	const previousScroll = previousList ? previousList.scrollTop : 0
	ui.turn_dialog_body.replaceChildren()
	const turns = scenarioStatic().turns || []
	if (!turns.length) {
		ui.turn_dialog_body.appendChild(el("div", "muted", "没有回合数据。"))
		return
	}
	if (!turnDialogSelected || !turns.some(t => t.turn === turnDialogSelected))
		turnDialogSelected = view ? view.turn : turns[0].turn
	const wrap = el("div", "turn_track")
	const list = el("div", "turn_track_list")
	list.appendChild(el("div", "turn_track_head", "1944 年 9 月 · 点击回合查看增援"))
	for (const t of turns) {
		const arrivals = arrivalsForTurn(t.turn)
		const axisCount = arrivals.filter(a => a.side === "Axis").length
		const alliedCount = arrivals.filter(a => a.side === "Allied").length
		const current = view && t.turn === view.turn
		const row = el("button", "turn_row"
			+ (current ? " current" : "")
			+ (t.turn === turnDialogSelected ? " selected" : "")
			+ (view && t.turn < view.turn ? " past" : ""))
		row.type = "button"
		row.addEventListener("click", () => {
			turnDialogSelected = t.turn
			renderTurnDialog()
		})
		row.appendChild(el("span", "turn_day", String(t.date || "").split("-").pop() || String(t.turn)))
		const main = el("span", "turn_row_main")
		main.appendChild(el("span", "turn_row_title", "第 " + t.turn + " 回合 · " + (t.date || "")))
		const thumbs = el("span", "turn_row_thumbs")
		for (const arrival of arrivals.slice(0, 4)) {
			if (!arrival.image) continue
			const img = document.createElement("img")
			img.src = arrival.image
			img.alt = arrival.display || ""
			img.title = arrival.display || ""
			thumbs.appendChild(img)
		}
		if (arrivals.length > 4) thumbs.appendChild(el("span", "turn_more", "+" + (arrivals.length - 4)))
		if (!arrivals.length) thumbs.appendChild(el("span", "turn_more", "无增援"))
		main.appendChild(thumbs)
		row.appendChild(main)
		const counts = el("span", "turn_row_counts")
		if (axisCount) counts.appendChild(el("b", "axis", "轴 " + axisCount))
		if (alliedCount) counts.appendChild(el("b", "allied", "苏 " + alliedCount))
		if (!axisCount && !alliedCount) counts.appendChild(el("span", "muted", "—"))
		row.appendChild(counts)
		list.appendChild(row)
	}
	wrap.appendChild(list)

	const t = turnDef(turnDialogSelected)
	const detail = el("div", "turn_detail")
	if (t) {
		const arrivals = arrivalsForTurn(t.turn)
		const axisCount = arrivals.filter(a => a.side === "Axis").length
		const alliedCount = arrivals.filter(a => a.side === "Allied").length
		const head = el("div", "turn_detail_head")
		const titleWrap = el("div")
		const title = el("div", "turn_detail_title", (t.date ? t.date.replace("-", "月") + "日" : "第 " + t.turn + " 回合"))
		if (view && t.turn === view.turn) title.appendChild(el("span", "turn_current_chip", "本回合"))
		titleWrap.appendChild(title)
		const first = t.first ? sideName(t.first) : (t.turn === view.turn && view.firstSide ? sideName(view.firstSide) : "掷骰")
		titleWrap.appendChild(el("div", "turn_detail_meta", "天气 " + turnWeatherText(t)
			+ " · 历史 " + (t.historical || "—")
			+ " · 先手 " + first
			+ " · 第 " + t.turn + " 回合"))
		head.appendChild(titleWrap)
		const counts = el("div", "turn_detail_counts")
		counts.appendChild(el("b", "axis", "轴心 " + axisCount))
		counts.appendChild(el("b", "allied", "苏军 " + alliedCount))
		head.appendChild(counts)
		detail.appendChild(head)
		if (t.note) detail.appendChild(el("div", "turn_note", "事件：" + t.note))
		if (arrivals.length) {
			const grid = el("div", "arrival_grid")
			for (const arrival of arrivals) grid.appendChild(arrivalCard(arrival))
			detail.appendChild(grid)
		} else {
			detail.appendChild(el("div", "turn_detail_empty", "本回合没有增援。"))
		}
	}
	wrap.appendChild(detail)
	ui.turn_dialog_body.appendChild(wrap)
	list.scrollTop = previousScroll
}

function renderReinforceDialog() {
	if (!ui.reinforce_dialog_body) return
	ui.reinforce_dialog_body.replaceChildren()
	const list = scenarioStatic().reinforcements || []
	if (!list.length) {
		ui.reinforce_dialog_body.appendChild(el("div", "muted", "没有增援数据。"))
		return
	}
	const grouped = new Map()
	for (const r of list) {
		if (!grouped.has(r.turn)) grouped.set(r.turn, [])
		grouped.get(r.turn).push(r)
	}
	for (const turn of [...grouped.keys()].sort((a, b) => a - b)) {
		const arrivals = grouped.get(turn)
		const t = turnDef(turn)
		const axisCount = arrivals.filter(a => a.side === "Axis").length
		const alliedCount = arrivals.filter(a => a.side === "Allied").length
		const group = el("div", "arrival_group" + (view && turn === view.turn ? " current" : ""))
		const head = el("div", "arrival_group_head")
		head.appendChild(el("span", "arrival_group_title", "第 " + turn + " 回合 · " + (t && t.date ? t.date : "")))
		if (view && turn === view.turn) head.appendChild(el("span", "turn_current_chip", "本回合"))
		const counts = el("span", "turn_row_counts")
		counts.appendChild(el("b", "axis", "轴心 " + axisCount))
		counts.appendChild(el("b", "allied", "苏军 " + alliedCount))
		head.appendChild(counts)
		group.appendChild(head)
		if (t && t.note) group.appendChild(el("div", "arrival_group_note", "事件：" + t.note))
		const grid = el("div", "arrival_grid")
		for (const arrival of arrivals) grid.appendChild(arrivalCard(arrival))
		group.appendChild(grid)
		ui.reinforce_dialog_body.appendChild(group)
	}
}

function renderReplaceDialog() {
	if (!ui.replace_dialog_body) return
	ui.replace_dialog_body.replaceChildren()
	const list = static_view && static_view.replacements || []
	if (!list.length) {
		ui.replace_dialog_body.appendChild(el("div", "muted", "没有补员数据。"))
		return
	}
	const current = view || {}
	const summary = el("div", "repl_summary")
	for (const side of ["Axis", "Allied"]) {
		const arm = side === "Axis" ? current.replArmAxis : current.replArmAllied
		const inf = side === "Axis" ? current.replInfAxis : current.replInfAllied
		const chip = el("div", "repl_side " + (side === "Axis" ? "axis" : "allied"))
		chip.appendChild(el("span", "side_dot"))
		chip.appendChild(el("b", null, sideName(side)))
		chip.appendChild(el("span", null, "装甲 " + (arm || 0) + " 点 · 非装甲 " + (inf || 0) + " 点"))
		summary.appendChild(chip)
	}
	ui.replace_dialog_body.appendChild(summary)
	ui.replace_dialog_body.appendChild(el("div", "hint", "本回合补员点数；下表为掷出对应骰点时可补的兵力（步）。"))
	const tableEl = el("table", "bcs_table repl_table")
	const thead = el("thead")
	const hr = el("tr")
	for (const h of ["阵营", "类型", "骰点 1", "骰点 2", "骰点 3", "骰点 4", "骰点 5", "骰点 6"])
		hr.appendChild(el("th", null, h))
	thead.appendChild(hr)
	tableEl.appendChild(thead)
	const tbody = el("tbody")
	for (const r of list) {
		const tr = el("tr", r.side === "Axis" ? "axis" : "allied")
		const sideCell = el("td")
		const dot = el("span", "side_dot " + (r.side === "Axis" ? "axis" : "allied"))
		sideCell.appendChild(dot)
		sideCell.appendChild(document.createTextNode(sideName(r.side)))
		tr.appendChild(sideCell)
		tr.appendChild(el("td", null, r.kind))
		for (const value of r.values) {
			const td = el("td", "repl_cell")
			if (value > 0) {
				td.appendChild(el("b", null, String(value)))
				td.appendChild(el("span", "repl_unit", "步"))
			} else {
				td.appendChild(el("span", "repl_zero", "0"))
			}
			tr.appendChild(td)
		}
		tbody.appendChild(tr)
	}
	tableEl.appendChild(tbody)
	ui.replace_dialog_body.appendChild(tableEl)
}

function mapCropStyle(tile, size, zoom) {
	if (!mapData || !tile || !mapContent) return null
	const g = geom || mapData.geometry
	if (!g) return null
	const z = zoom || 1
	const src = size * z
	const scale = 1 / z
	const cx = g.x0 + (tile.q + (tile.r & 1) * 0.5) * g.dx
	const cy = g.y0 + tile.r * g.dy
	const ox = mapContent.ox + cx
	const oy = mapContent.oy + cy
	return {
		backgroundImage: "url(" + (mapData.image || "map.png") + ")",
		backgroundSize: (mapData.width * scale) + "px " + (mapData.height * scale) + "px",
		backgroundPosition: (-(ox - src / 2) * scale) + "px " + (-(oy - src / 2) * scale) + "px",
	}
}

function mapThumb(tile, size, className, zoom) {
	const thumb = el("div", className || "map_thumb")
	const style = mapCropStyle(tile, size, zoom)
	if (style) {
		thumb.style.width = size + "px"
		thumb.style.height = size + "px"
		thumb.style.backgroundImage = style.backgroundImage
		thumb.style.backgroundSize = style.backgroundSize
		thumb.style.backgroundPosition = style.backgroundPosition
		thumb.title = tile ? "地图样本 " + tile.label : ""
	} else {
		thumb.classList.add("map_thumb_empty")
		thumb.textContent = "无图"
	}
	return thumb
}

function renderTerrainDialog() {
	if (!ui.terrain_dialog_body) return
	ui.terrain_dialog_body.replaceChildren()
	const types = static_view && static_view.map && static_view.map.terrainTypes || {}
	const rows = Object.values(types)
	if (!rows.length) {
		ui.terrain_dialog_body.appendChild(el("div", "muted", "没有地形数据。"))
		return
	}
	const sampleTiles = new Map()
	for (const tile of (mapData && mapData.tiles) || []) {
		if (!sampleTiles.has(tile.terrain)) sampleTiles.set(tile.terrain, tile)
	}
	const tableEl = el("table", "bcs_table terrain_table")
	const thead = el("thead")
	const hr = el("tr")
	for (const h of ["地形（地图样本）", "徒步", "战术", "卡车", "战斗", "阻挡", "关键"])
		hr.appendChild(el("th", null, h))
	thead.appendChild(hr)
	tableEl.appendChild(thead)
	const tbody = el("tbody")
	for (const t of rows) {
		const tr = el("tr")
		const cell = el("td")
		const nameWrap = el("div", "terrain_name_cell")
		nameWrap.appendChild(mapThumb(sampleTiles.get(t.cn), 44, "terrain_thumb", 2))
		const text = el("div", "terrain_name_text")
		text.appendChild(el("div", "terrain_cn", t.cn))
		text.appendChild(el("div", "terrain_en", t.en || ""))
		nameWrap.appendChild(text)
		cell.appendChild(nameWrap)
		tr.appendChild(cell)
		for (const value of [t.leg, t.tac, t.truck])
			tr.appendChild(el("td", "terrain_cost", value == null || value === "" ? "—" : String(value)))
		for (const flag of [t.combat, t.block, t.vital]) {
			const td = el("td", null)
			if (flag) td.appendChild(el("span", "terrain_flag", "是"))
			else td.appendChild(el("span", "muted", "—"))
			tr.appendChild(td)
		}
		tbody.appendChild(tr)
	}
	tableEl.appendChild(tbody)
	ui.terrain_dialog_body.appendChild(tableEl)
}

function renderLossDialog() {
	if (!ui.loss_dialog_body) return
	ui.loss_dialog_body.replaceChildren()
	const losses = (view && view.losses) || []
	const sides = ["Axis", "Allied"]
	const formations = ((view && view.formations) || []).slice()
	const filterLabel = el("label", "loss_filter")
	const filterBox = document.createElement("input")
	filterBox.type = "checkbox"
	filterBox.checked = lossDialogFilter
	filterBox.addEventListener("change", () => {
		lossDialogFilter = filterBox.checked
		renderLossDialog()
	})
	filterLabel.appendChild(filterBox)
	filterLabel.appendChild(document.createTextNode(" 仅统计所选编队"))
	ui.loss_dialog_body.appendChild(filterLabel)

	if (lossDialogFilter) {
		const choices = el("div", "loss_choices")
		for (const f of formations) {
			const label = el("label", "loss_choice")
			const box = document.createElement("input")
			box.type = "checkbox"
			box.checked = lossDialogSelected.has(f.key)
			box.addEventListener("change", () => {
				if (box.checked) lossDialogSelected.add(f.key)
				else lossDialogSelected.delete(f.key)
				renderLossDialog()
			})
			label.appendChild(box)
			label.appendChild(document.createTextNode(" " + sideName(f.side) + " · " + f.cn))
			choices.appendChild(label)
		}
		ui.loss_dialog_body.appendChild(choices)
	}

	const filtered = lossDialogFilter
		? losses.filter(loss => lossDialogSelected.has(loss.formation))
		: losses
	const totals = {}
	for (const side of sides)
		totals[side] = filtered.filter(loss => loss.side === side).reduce((sum, loss) => sum + (loss.steps || 0), 0)
	const ratio = totals.Axis === 0 && totals.Allied === 0 ? "—"
		: (totals.Allied === 0 ? "1 ∶ 0" : (totals.Axis / totals.Allied).toFixed(2).replace(/\.?0+$/, "") + " ∶ 1")
	const summary = el("div", "loss_summary",
		"轴心损失 " + totals.Axis + "　苏军损失 " + totals.Allied + "　交换比（轴心 ∶ 苏军） " + ratio)
	ui.loss_dialog_body.appendChild(summary)
	if (lossDialogFilter && lossDialogSelected.size === 0)
		summary.appendChild(el("div", "hint", "请在上方勾选要统计的编队。"))
	else if (view && view.lossHistoryFrom > 0)
		summary.appendChild(el("div", "hint", "旧存档从第 " + view.lossHistoryFrom + " 回合读入时起记录。"))

	const charts = el("div", "loss_charts")
	const totalChart = el("div", "loss_chart")
	totalChart.appendChild(el("div", "loss_chart_title", "累计损失"))
	const maxTotal = Math.max(1, totals.Axis, totals.Allied)
	for (const side of sides) {
		const row = el("div", "loss_total_row")
		row.appendChild(el("span", "loss_side", sideName(side)))
		const track = el("div", "loss_bar_track")
		const fill = el("div", "loss_bar_fill " + (side === "Axis" ? "axis" : "allied"))
		fill.style.width = Math.round(totals[side] / maxTotal * 100) + "%"
		track.appendChild(fill)
		row.appendChild(track)
		row.appendChild(el("b", "loss_value", String(totals[side])))
		totalChart.appendChild(row)
	}
	charts.appendChild(totalChart)

	const turnChart = el("div", "loss_chart")
	turnChart.appendChild(el("div", "loss_chart_title", "每回合损失"))
	const turns = el("div", "loss_turns")
	const start = Math.max(1, (view && view.lossHistoryFrom) || 1)
	const end = Math.max(start, (view && view.turn) || start)
	let peak = 1
	const turnTotals = []
	for (let turn = start; turn <= end; turn++) {
		const values = {}
		for (const side of sides)
			values[side] = filtered.filter(loss => loss.side === side && loss.turn === turn)
				.reduce((sum, loss) => sum + (loss.steps || 0), 0)
		peak = Math.max(peak, values.Axis, values.Allied)
		turnTotals.push({ turn, values })
	}
	for (const item of turnTotals) {
		const group = el("div", "loss_turn_group")
		const bars = el("div", "loss_turn_bars")
		for (const side of sides) {
			const bar = el("div", "loss_turn_bar " + (side === "Axis" ? "axis" : "allied"))
			bar.style.height = Math.round(item.values[side] / peak * 100) + "%"
			bar.title = "第 " + item.turn + " 回合 · " + sideName(side) + "损失 " + item.values[side] + " 兵力"
			bars.appendChild(bar)
		}
		group.appendChild(bars)
		group.appendChild(el("div", "loss_turn_label", String(item.turn)))
		turns.appendChild(group)
	}
	turnChart.appendChild(turns)
	charts.appendChild(turnChart)
	ui.loss_dialog_body.appendChild(charts)
}

function renderVictoryDialog() {
	if (!ui.victory_dialog_body) return
	ui.victory_dialog_body.replaceChildren()
	const control = view && view.victory || {}
	const grid = el("div", "victory_grid")
	const sites = (view && view.victorySites) || []
	for (const site of sites) {
		const hex = site.label
		const name = site.name
		const tile = mapData && mapData.tiles.find(t => t.label === hex)
		const owner = control[hex] || site.owner
		const card = el("div", "victory_card " + (owner === "Axis" ? "axis" : owner === "Allied" ? "allied" : "neutral"))
		const head = el("div", "victory_head")
		head.appendChild(el("div", "victory_name", name))
		head.appendChild(el("div", "victory_hex", "格号 " + hex))
		card.appendChild(head)
		const body = el("div", "victory_body")
		body.appendChild(mapThumb(tile, 104, "victory_thumb", 2.2))
		const info = el("div", "victory_info")
		const ownerRow = el("div", "victory_owner")
		ownerRow.appendChild(el("span", "side_dot"))
		ownerRow.appendChild(el("b", null, "控制方：" + (owner ? sideName(owner) : "未占领")))
		info.appendChild(ownerRow)
		const units = ((view && view.units) || []).filter(u => u.label === hex)
		info.appendChild(el("div", "victory_units_title", "格内单位（" + units.length + "）"))
		if (units.length) {
			for (const unit of units) {
				const chip = el("div", "victory_unit " + (unit.side === "Axis" ? "axis" : "allied"))
				if (unit.image) {
					const img = document.createElement("img")
					img.src = unit.image
					img.alt = unit.name || ""
					chip.appendChild(img)
				}
				const text = el("span")
				text.appendChild(el("b", null, unit.name || unit.display))
				text.appendChild(el("span", null, " " + (unit.steps == null ? "—" : unit.steps + "/" + unit.maxSteps)))
				chip.appendChild(text)
				info.appendChild(chip)
			}
		} else {
			info.appendChild(el("div", "muted", "该格没有单位"))
		}
		body.appendChild(info)
		card.appendChild(body)
		grid.appendChild(card)
	}
	ui.victory_dialog_body.appendChild(grid)
	const note = el("p", "muted", view && view.scenario === "5.2" ? "剧本 5.2：苏军控制 3 个胜利点获胜，2 个为平局。详细计分按剧本规则。" : "剧本胜利条件：按苏军控制的胜利点数量判定大胜/小胜/平局。详细计分按剧本规则。")
	ui.victory_dialog_body.appendChild(note)
}

function formationDialogSide() {
	return viewerSide() || (view && view.active && view.active !== "None" ? view.active : (view && view.phaseSide) || "Axis")
}

let formationDialogPos = null
let formationDialogDrag = null

function clampFormationDialogPos(left, top) {
	const dialog = ui.formation_dialog
	const width = (dialog && dialog.offsetWidth) || 320
	const maxLeft = Math.max(4, window.innerWidth - width - 4)
	const maxTop = Math.max(4, window.innerHeight - 48)
	return {
		left: Math.max(4, Math.min(left, maxLeft)),
		top: Math.max(4, Math.min(top, maxTop)),
	}
}

function moveFormationDialog(left, top) {
	const dialog = ui.formation_dialog
	if (!dialog) return
	const pos = clampFormationDialogPos(left, top)
	dialog.style.left = pos.left + "px"
	dialog.style.top = pos.top + "px"
	dialog.style.right = "auto"
	dialog.style.bottom = "auto"
	dialog.style.margin = "0"
	formationDialogPos = pos
}

function installFormationDialogDrag() {
	const dialog = ui.formation_dialog
	if (!dialog || dialog.dataset.dragBound) return
	dialog.dataset.dragBound = "1"
	const head = dialog.querySelector(".dialog_head")
	if (!head) return
	head.addEventListener("pointerdown", event => {
		if (event.button !== 0 || event.target.closest("button")) return
		const rect = dialog.getBoundingClientRect()
		formationDialogDrag = { dx: event.clientX - rect.left, dy: event.clientY - rect.top }
		dialog.classList.add("dragging")
		event.preventDefault()
		const onMove = moveEvent => {
			if (!formationDialogDrag) return
			moveFormationDialog(moveEvent.clientX - formationDialogDrag.dx, moveEvent.clientY - formationDialogDrag.dy)
		}
		const onUp = () => {
			formationDialogDrag = null
			dialog.classList.remove("dragging")
			window.removeEventListener("pointermove", onMove)
			window.removeEventListener("pointerup", onUp)
			window.removeEventListener("pointercancel", onUp)
		}
		window.addEventListener("pointermove", onMove)
		window.addEventListener("pointerup", onUp)
		window.addEventListener("pointercancel", onUp)
	})
}

function toggleFormationDialog(key) {
	const dialog = ui.formation_dialog
	if (!dialog) return
	if (dialog.open && formationDialogKey === key) {
		close_dialog("formation_dialog")
		return
	}
	formationDialogKey = key
	openFormationDialog(key)
}

function openFormationDialog(key) {
	formationDialogKey = key || formationDialogKey
	const dialog = ui.formation_dialog
	if (!dialog) return
	installFormationDialogDrag()
	renderFormationDialog()
	if (formationDialogPos) moveFormationDialog(formationDialogPos.left, formationDialogPos.top)
	if (!dialog.open) {
		if (typeof dialog.show === "function") dialog.show()
		else dialog.setAttribute("open", "")
	}
}

function renderFormationDialog() {
	const tabs = ui.formation_tabs
	const body = ui.formation_dialog_body
	if (!tabs || !body || !view) return
	tabs.replaceChildren()
	body.replaceChildren()
	const side = formationDialogSide()
	const formations = view.formations.filter(f => f.side === side && (f.inPlay || f.awaitingReturn))
	const independents = (view.independent_units || []).filter(u => u.side === side)
	const validKeys = formations.map(f => f.key)
	if (formationDialogKey !== "独立单位" && !validKeys.includes(formationDialogKey))
		formationDialogKey = (selectedFormation && validKeys.includes(selectedFormation) ? selectedFormation : validKeys[0]) || (independents.length ? "独立单位" : null)
	const addTab = (key, label) => {
		const button = el("button", "fd_tab" + (formationDialogKey === key ? " selected" : ""), label)
		button.addEventListener("click", () => { formationDialogKey = key; renderFormationDialog() })
		tabs.appendChild(button)
	}
	for (const f of formations) addTab(f.key, f.cn)
	if (independents.length) addTab("独立单位", "独立单位")
	if (!formationDialogKey) {
		body.appendChild(el("div", "muted", "当前没有可查看的编队。"))
		return
	}
	if (formationDialogKey === "独立单位") {
		body.appendChild(el("div", "action_title", "独立单位"))
		const grid = el("div", "fd_grid")
		const targetFormation = selectedFormation && view.formations.some(f => f.key === selectedFormation && f.side === side)
			? selectedFormation : null
		for (const u of independents) grid.appendChild(formationUnitCard({
			...u,
			display: u.display,
			unit: u.unit,
			kind: "战斗单位",
			onMap: !!u.deployed,
			attached: !!u.commanded,
			support: !!u.supporting,
			label: null,
		}, targetFormation))
		body.appendChild(grid)
		return
	}
	const f = formations.find(x => x.key === formationDialogKey)
	if (!f) return
	body.appendChild(el("div", "fd_title", f.cn + " · " + f.display))
	const status = f.destroyedByLosses ? "编队摧毁" : f.keepingCommandForArrival ? "指挥所留场等待增援"
		: f.active ? "激活中" : f.done ? "已使用" : f.closed ? "结束" : "未激活"
	body.appendChild(el("div", "fd_summary", sideName(f.side) + " / " + (f.arm || "—")
		+ (f.hasHq ? " · 指挥半径 " + f.radius : "")
		+ " · 状态 " + status
		+ " · 疲劳 " + f.fatigueText + (f.prepared ? " · 防御准备" : "")
		+ " · 协调 " + (f.coordinated ? "是" : "否")
		+ " · 效率 " + f.efficiency + " · 二次激活 " + f.eff
		+ " · 队属炮兵 " + f.arty + " + 配属 " + (f.extraArty || 0)))
	const info = formationInfo && formationInfo.key === f.key ? formationInfo : null
	const logistics = [
		"主补给线 " + (info
			? (info.inPlay ? (info.supplyOk ? "完整" : "中断") : "不在场")
			: (f.supplyBlocked ? "受阻 " + f.supplyBlocked + " 级" : "未检查")),
		"路线 " + (f.routePending ? "待重建" : ((f.supplyRoute || []).length ? "已建立 · " + f.supplyRoute.length + " 格" : "未建立")),
	]
	if (info) {
		logistics.push("HQ " + (info.hq || "不在图"))
		logistics.push("运补队 " + (info.trains || "不在图") + (f.offMapTrains ? "（地图外）" : ""))
		const plan = info.supply
		if (plan && plan.tail && plan.tail.length) {
			const last = plan.tail[plan.tail.length - 1]
			logistics.push("补给源 " + hexLabel(last.q, last.r) + (plan.optimal ? " · 最佳距离" : "") + (plan.track ? " · 小路" : ""))
		}
	}
	body.appendChild(el("div", "fd_summary", logistics.join(" · ")))
	if (f.prepared && f.side === player && view.actions.leave_prepared) {
		const button = el("button", "fd_action", "取消防御准备")
		button.addEventListener("click", event => {
			event.stopPropagation()
			send_action("leave_prepared", { formation: f.key })
		})
		body.appendChild(button)
	}
	const support = f.support || []
	const attached = f.attached || []
	if (support.length || attached.length) {
		const chips = el("div", "fd_chips")
		for (const key of support) chips.appendChild(el("span", "chip", "支援 " + unitLabel(key)))
		for (const key of attached) if (!support.includes(key)) chips.appendChild(el("span", "chip", "配属 " + unitLabel(key)))
		body.appendChild(chips)
	}
	const grid = el("div", "fd_grid")
	for (const item of f.roster || []) grid.appendChild(formationUnitCard(item, f.key))
	if (!(f.roster || []).length) grid.appendChild(el("div", "muted", "没有单位记录。"))
	body.appendChild(grid)
}

function renderReinforceTrayDialog() {
	const body = ui.reinforce_tray_dialog_body
	if (!body || !view) return
	body.replaceChildren()
	const groups = view.reinforcement_tray || []
	if (!groups.length) {
		body.appendChild(el("div", "muted", "没有增援托盘数据。"))
		return
	}
	for (const group of groups) {
		const units = group.units || []
		const entered = units.filter(u => u.status === "entered").length
		const available = units.filter(u => u.status === "available" || u.status === "rebuilt").length
		const wrap = el("div", "tray_group")
		wrap.appendChild(el("div", "tray_head", group.display + "　已入场 " + entered + " / " + units.length + "　可入场 " + available))
		const grid = el("div", "tray_grid")
		for (const unit of units) {
			const card = el("div", "fd_unit tray_unit status-" + unit.status)
			if (unit.image) {
				const img = document.createElement("img")
				img.src = unit.image
				img.alt = unit.display || ""
				card.appendChild(img)
			}
			card.appendChild(el("div", "fd_name", unit.display || unitLabel(unit.unit)))
			card.appendChild(el("div", "fd_status", unit.statusLabel + (unit.label ? " · " + unit.label : "")))
			card.appendChild(el("div", "fd_stats", "兵力 " + (unit.steps == null ? "—" : unit.steps + "/" + unit.maxSteps)
				+ " · 行动 " + (unit.action || 0) + " · 装甲 " + (unit.armor || 0)))
			if (unit.date && unit.status === "future")
				card.appendChild(el("div", "fd_stats", unit.date))
			grid.appendChild(card)
		}
		wrap.appendChild(grid)
		body.appendChild(wrap)
	}
}

function formationUnitCard(item, formationKey) {
	const card = el("div", "fd_unit" + (item.destroyed ? " destroyed" : "") + (item.support ? " support" : ""))
	if (item.onMap) card.title = "点击定位到地图并高亮 3 秒"
	if (item.image) {
		const img = document.createElement("img")
		img.src = item.image
		img.alt = item.display || item.unit || ""
		card.appendChild(img)
	} else {
		const placeholder = el("div", "fd_no_image", "无图")
		card.appendChild(placeholder)
	}
	card.appendChild(el("div", "fd_name", item.display || unitLabel(item.unit || "")))
	let status
	if (item.destroyed) status = item.atReturn ? "回归 · 第 " + item.atReturn + " 回合" : (item.rebuilt ? "已重建 · 待入场" : "歼灭")
	else if (item.support) status = "支援 @" + (item.label || "HQ")
	else if (item.onMap) status = "@" + (item.label || "?")
	else if (item.waiting) status = "地图外等待"
	else if (item.pending) status = "待入场"
	else status = "未入场"
	card.appendChild(el("div", "fd_status", status))
	const strength = item.maxSteps > 0 && item.steps != null ? item.steps + "/" + item.maxSteps : "—"
	card.appendChild(el("div", "fd_stats", "兵力 " + strength + " · 行动 " + (item.action || 0) + " · 装甲 " + (item.armor || 0)))
	card.appendChild(el("div", "fd_stats", "强度 " + (item.strength || 0) + " · 射程 " + (item.range || 0) + " · 移动 " + (item.move || 0) + (item.breakthrough ? " · 突破" : "")))
	const candidate = (view.replacement_candidates || []).find(c => c.unit === item.unit)
	if (view.phase === "增援" && view.reinforcementStep === "补员" && candidate) {
		const button = el("button", "fd_action", candidate.destroyed && (candidate.hexes || []).length ? "补员（选重建格）" : "补员 1 兵力")
		button.addEventListener("click", event => {
			event.stopPropagation()
			if (candidate.destroyed && (candidate.hexes || []).length) {
				close_dialog("formation_dialog")
				if (formationKey) selectFormation(formationKey)
				replacementPick = { unit: candidate.unit, hexes: candidate.hexes || [] }
				renderReplacementHighlights()
				renderPhaseActions()
			} else {
				send_action("give_replacement", { unit: candidate.unit })
			}
		})
		card.appendChild(button)
	}
	const addFdAction = (label, callback) => {
		const button = el("button", "fd_action", label)
		button.addEventListener("click", event => { event.stopPropagation(); callback() })
		card.appendChild(button)
	}
	if (view.phase === "配属" && formationKey) {
		const formation = view.formations.find(x => x.key === formationKey)
		if (item.receive && item.receive[formationKey] && !item.commanded) {
			const request = ++assembleRequestSeq
			addFdAction("配属（选集结格）", () => {
				close_dialog("formation_dialog")
				selectFormation(formationKey)
				assembleRequest = { kind: "attach", formation: formationKey, unit: item.unit, request }
				if (typeof send_query === "function") send_query("assembly_hexes", { formation: formationKey, unit: item.unit, request })
				renderPhaseActions()
			})
			if (item.canSupport)
				addFdAction("配属并进入支援", () => send_action("attach_unit", { formation: formationKey, unit: item.unit, support: true }))
		} else if (formation && item.attached) {
			if (item.support) {
				addFdAction("退出支援并集结…", () => {
					close_dialog("formation_dialog")
					selectFormation(formationKey)
					assembleRequest = { kind: "release", formation: formationKey, unit: item.unit }
					if (typeof send_query === "function") send_query("assembly_hexes", { formation: formationKey, unit: item.unit })
					renderPhaseActions()
				})
			} else {
				addFdAction("解除配属", () => send_action("release_unit", { formation: formationKey, unit: item.unit, offMap: false }))
			}
		} else if (item.support && !item.attached) {
			addFdAction("退出支援并集结…", () => {
				const request = ++assembleRequestSeq
				assembleRequest = { kind: "support_exit", formation: formationKey, unit: item.unit, request }
				close_dialog("formation_dialog")
				selectFormation(formationKey)
				if (typeof send_query === "function") send_query("assembly_hexes", { formation: formationKey, unit: item.unit, request })
				renderPhaseActions()
			})
		} else if (item.onMap && item.canSupport && (!item.independent || item.attached)) {
			addFdAction("设为支援", () => send_action("toggle_support", { formation: formationKey, unit: item.unit, hex: item.label }))
		}
	}
	card.addEventListener("click", () => {
		if (item.onMap) {
			close_dialog("formation_dialog")
			locateUnit(item.unit, item.label)
		} else if (formationKey) {
			close_dialog("formation_dialog")
			selectFormation(formationKey)
		}
	})
	return card
}

document.addEventListener("DOMContentLoaded", () => {
	cacheUi()
	syncHeaderHeight()
	if (mapData) renderMap()
})

window.addEventListener("resize", syncHeaderHeight)
window.addEventListener("resize", () => {
	if (formationDialogPos && ui.formation_dialog && ui.formation_dialog.open)
		moveFormationDialog(formationDialogPos.left, formationDialogPos.top)
})

// 移动端抽屉：点击地图收起步进式面板，避免遮住 header 与地图。
document.addEventListener("DOMContentLoaded", () => {
	const main = document.querySelector("main")
	if (!main) return
	main.addEventListener("pointerdown", () => {
		if (window.innerWidth > 900) return
		document.getElementById("formation_panel")?.classList.remove("open")
		document.querySelector("aside")?.classList.remove("open")
	})
})
