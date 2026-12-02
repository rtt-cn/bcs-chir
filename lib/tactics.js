"use strict"

// Port of Tactics.cs (BCS Arracourt). Rules engine only: no ComputerPlayer,
// hotseat or UI code. Method names and structure follow the decompiled C#
// source, adapted to the camelCase state used by lib/state.js.
//
// Conventions:
//  - A hex is a plain { q, r } object (see lib/hex.js).
//  - A piece is an entry of state.pieces.
//  - A formation is the definition object returned by D.formation(side|id).
//  - Tactical orders are plain objects:
//      { kind, actor, target, defender, asset, observer, assist,
//        suppression, destructionPoints, advanceAssist, usePreparedDefense }
//    Missing fields default to the C# TacticalOrder defaults
//    (asset "炮兵", usePreparedDefense true, all booleans false).
//  - Optional chooser callbacks are synchronous:
//      choose = (side, units, landings) => landing            // retreat
//      choose = { retreat, defender, loss }                   // object form
//    When no callback is supplied the C# default (first legal item) is used
//    and the choice is recorded in state.pending for a later web UI pass.

const H = require("./hex.js")
const D = require("./data.js")
const S = require("./state.js")
const { FieldRules } = require("./field.js")
const A = require("./activation.js")
const DEST = require("./destruction.js")

const MAP_EDGES = ["北侧", "南侧", "西侧", "东侧"]
const VICTORY_POINTS = ["17.12", "34.09", "4.10"]
const OPPOSITE = { Axis: "Allied", Allied: "Axis" }

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function ensureArray(state, key) {
	if (!Array.isArray(state[key])) state[key] = []
	return state[key]
}

function ensureObject(state, key) {
	if (!state[key] || typeof state[key] !== "object" || Array.isArray(state[key])) state[key] = {}
	return state[key]
}

function hexFrom(value) {
	if (value == null) return null
	if (typeof value === "string") return H.fromLabel(value)
	if (typeof value === "object" && Number.isFinite(value.q) && Number.isFinite(value.r))
		return { q: value.q, r: value.r }
	return null
}

function labelOf(hex) {
	if (!hex || !Number.isFinite(hex.q) || !Number.isFinite(hex.r)) return null
	return H.label(hex.q, hex.r)
}

function keyOf(hex) {
	if (!hex || !Number.isFinite(hex.q) || !Number.isFinite(hex.r)) return null
	return H.key(hex.q, hex.r)
}

function hexFromKey(key) {
	const parts = String(key).split(",")
	return { q: Number(parts[0]), r: Number(parts[1]) }
}

function sameHex(a, b) {
	return !!a && !!b && a.q === b.q && a.r === b.r
}

function sameFormation(a, b) {
	if (!a || !b) return false
	return a.side === b.side && a.id === b.id
}

function formationKeyOf(f) {
	if (!f) return null
	if (typeof f === "string") return f
	if (f.key) return f.key
	if (f.side && f.id) return f.side + "|" + f.id
	return null
}

function formationFrom(state, value) {
	if (value == null) return null
	if (typeof value === "string") {
		const byFormation = D.formation(value)
		if (byFormation) return byFormation
		const unit = D.unit(value)
		return unit ? S.commandOf(state, unit) : null
	}
	if (typeof value === "object") {
		if (value.key && D.unit(value.key)) return S.commandOf(state, D.unit(value.key))
		if (value.unit) {
			const unit = D.unit(value.unit)
			if (unit) return S.commandOf(state, unit)
		}
		if (value.side && value.id) return D.formation(value.side + "|" + value.id) || value
		if (value.key) return D.formation(value.key)
	}
	return null
}

function firstHqFormation(side) {
	return D.formationsOfSide(side).find(f => f.hasHq) || null
}

function oppositeSide(side) {
	return OPPOSITE[side] || null
}

function pieceFrom(state, value) {
	if (!value) return null
	if (typeof value === "string") return state.pieces.find(p => p.unit === value) || null
	if (value.unit) return state.pieces.find(p => p.unit === value.unit) || value
	return null
}

function unitOf(piece) {
	return piece ? D.unit(piece.unit) : null
}

function faceOf(piece) {
	const unit = unitOf(piece)
	if (!unit) return null
	return D.face(unit, piece.face)
}

let CELLS = null
function mapHexes() {
	if (!CELLS) {
		CELLS = Object.keys(D.TERRAIN)
			.map(H.fromLabel)
			.filter(Boolean)
			.map(h => ({ q: h.q, r: h.r }))
	}
	return CELLS
}

function visibilityOf(state) {
	const weather = S.weatherByName(state.weather)
	return weather ? weather.visibility : S.WEATHER.晴.visibility
}

function emptyPreview() {
	return { modifiers: [], outcomes: {}, damage: [], success: 0, totalDice: 0, total: 0 }
}

// Record an automatic choice so a later UI can inspect/redo it. Unlike the C#
// version the web UI is not in the middle of the call stack, so this is only
// an audit trail and never blocks resolution.
function noteChoice(state, entry) {
	if (state.pending && state.pending.type && state.pending.type !== "tactics") {
		if (!Array.isArray(state.pending.tacticsChoices)) state.pending.tacticsChoices = []
		state.pending.tacticsChoices.push(entry)
		return state.pending
	}
	if (!state.pending || state.pending.type !== "tactics" || !Array.isArray(state.pending.choices))
		state.pending = { type: "tactics", choices: [] }
	state.pending.choices.push(entry)
	return state.pending
}

function serializeLanding(landing) {
	if (!landing) return null
	return {
		hex: landing.hex ? { q: landing.hex.q, r: landing.hex.r } : null,
		edge: landing.edge || null,
		controlLosses: landing.controlLosses || 0,
	}
}

function normalizeChooser(choose) {
	if (!choose) return { retreat: null, defender: null, loss: null }
	if (typeof choose === "function") return { retreat: choose, defender: null, loss: null }
	return {
		retreat: choose.retreat || choose.chooseRetreat || null,
		defender: choose.defender || choose.chooseDefender || null,
		loss: choose.loss || choose.chooseLoss || null,
	}
}

// Pick one piece from a list, mirroring C# chooseDefender/chooseLoss. When no
// callback is available the first legal piece is used and the choice is
// recorded in state.pending.
function choosePiece(state, list, callback, kind) {
	if (!list.length) return null
	if (!callback) {
		noteChoice(state, { kind, units: list.map(p => p.unit), chosen: list[0].unit, automatic: true })
		return list[0]
	}
	let picked
	try {
		picked = callback(list)
	} catch (error) {
		if (error && (error.name === "NeedChoice" || /选择顺序不一致/.test(error.message))) throw error
		noteChoice(state, { kind, units: list.map(p => p.unit), error: String(error && error.message || error) })
		return list[0]
	}
	if (picked && typeof picked.then === "function") {
		noteChoice(state, { kind, units: list.map(p => p.unit), chosen: list[0].unit, asyncUnsupported: true })
		return list[0]
	}
	if (typeof picked === "string") picked = list.find(p => p.unit === picked) || null
	else if (picked && picked.unit) picked = list.find(p => p.unit === picked.unit) || null
	if (picked && list.includes(picked)) return picked
	noteChoice(state, { kind, units: list.map(p => p.unit), chosen: list[0].unit, invalidChoice: true })
	return list[0]
}

function normalizeOrder(state, order) {
	if (!order || typeof order !== "object") return null
	if (order.kind == null && order.Kind != null) order.kind = order.Kind
	if (order.target == null && order.Target != null) order.target = order.Target
	if (order.defender == null && order.Defender != null) order.defender = order.Defender
	if (order.actor == null && order.Actor != null) order.actor = order.Actor
	if (order.assist == null && order.Assist != null) order.assist = order.Assist
	if (order.observer == null && order.Observer != null) order.observer = order.Observer
	if (order.suppression == null && order.Suppression != null) order.suppression = order.Suppression
	if (order.destructionPoints == null && order.DestructionPoints != null) order.destructionPoints = order.DestructionPoints
	if (order.advanceAssist == null && order.AdvanceAssist != null) order.advanceAssist = order.AdvanceAssist
	if (order.usePreparedDefense == null && order.UsePreparedDefense != null) order.usePreparedDefense = order.UsePreparedDefense
	if (order.asset == null && order.Asset != null) order.asset = order.Asset

	if (!order.kind) return null
	order.actor = pieceFrom(state, order.actor)
	order.defender = pieceFrom(state, order.defender)
	order.assist = pieceFrom(state, order.assist)
	order.observer = pieceFrom(state, order.observer)
	const target = hexFrom(order.target)
	if (!target) return null
	order.target = target
	if (order.asset == null) order.asset = "炮兵"
	if (order.suppression == null) order.suppression = false
	if (order.destructionPoints == null) order.destructionPoints = 0
	if (order.advanceAssist == null) order.advanceAssist = false
	if (order.usePreparedDefense == null) order.usePreparedDefense = true
	return order
}

function attackLoss(value, prepared) {
	if (value > 4) {
		if (value > 8 && (value > 10 || !prepared)) return 0
		return 1
	}
	return 2
}

// HexGrid.Corners for the game geometry. C# uses float (PointF); use
// Math.fround at each step so boundary/vertex cases match the desktop build.
function cornersOf(c) {
	const f = Math.fround
	const half = f(D.GEOM.side / 2)
	const dx = f(D.GEOM.dx / 2)
	return [
		{ x: c.x, y: f(c.y - f(D.GEOM.side)) },
		{ x: f(c.x + dx), y: f(c.y - half) },
		{ x: f(c.x + dx), y: f(c.y + half) },
		{ x: c.x, y: f(c.y + f(D.GEOM.side)) },
		{ x: f(c.x - dx), y: f(c.y + half) },
		{ x: f(c.x - dx), y: f(c.y - half) },
	]
}

// HexGrid.Center with C# float arithmetic (PointF).
function sightCenter(hex) {
	const f = Math.fround
	const r = f(hex.r)
	const col = f(f(hex.q) + f(f(hex.r & 1) * 0.5))
	return {
		x: f(f(1.7119) + f(col * f(134.3579))),
		y: f(f(-37.5541) + f(r * f(116.3355))),
	}
}

// Port of Tactics.CrossesHex.
function crossesHex(from, to, corners, nx, ny) {
	const f = Math.fround
	let lo = 0
	let hi = 1
	for (let i = 0; i < corners.length; i++) {
		const a = corners[i]
		const b = corners[(i + 1) % corners.length]
		const dx = f(b.x - a.x)
		const dy = f(b.y - a.y)
		const side = dx * f(f(from.y + ny) - a.y) - dy * f(f(from.x + nx) - a.x)
		const den = dx * f(to.y - from.y) - dy * f(to.x - from.x)
		if (Math.abs(den) < 0.001) {
			if (side < 0) return false
			continue
		}
		const t = (-side) / den
		if (den > 0) lo = Math.max(lo, t)
		else hi = Math.min(hi, t)
		if (lo >= hi) return false
	}
	return true
}

// Port of Tactics.Sight: true when the line of sight is clear.
function sightClear(from, to) {
	const dist = H.distance(from, to)
	if (dist <= 1) return true
	const a = sightCenter(from)
	const b = sightCenter(to)
	const polygons = []
	for (let r = Math.min(from.r, to.r) - 1; r <= Math.max(from.r, to.r) + 1; r++) {
		for (let q = Math.min(from.q, to.q) - 1; q <= Math.max(from.q, to.q) + 1; q++) {
			const hex = { q, r }
			if (!H.onBoard(q, r) || sameHex(hex, from) || sameHex(hex, to)) continue
			const type = D.typeOf(hex)
			if (type && type.block) polygons.push(cornersOf(sightCenter(hex)))
		}
	}
	if (!polygons.length) return true
	const f = Math.fround
	const nx = f(f(f(b.y - a.y) / f(dist)) / f(1500))
	const ny = f(f(f(a.x - b.x) / f(dist)) / f(1500))
	if (polygons.some(poly => crossesHex(a, b, poly, nx, ny)))
		return !polygons.some(poly => crossesHex(a, b, poly, -nx, -ny))
	return true
}

// Port of Tactics.TerrainCost (map-only; no state needed).
function terrainCost(from, to, move, remaining) {
	let stop = false
	const type = D.typeOf(to)
	if (!type || type.cn === "湖泊") return { cost: -1, stop }
	const roads = D.roadTypes(from, to) || []
	const edges = D.edgeTypes(from, to) || []
	const waterCrossing = edges.includes("水域障碍")
	const special = H.pairKey(H.label(from.q, from.r), H.label(to.q, to.r)) === "22.15|22.16"
		&& roads.includes("小路")
	if (waterCrossing && !special) return { cost: -1, stop }
	if (roads.length) {
		if (roads.includes("主要道路")) return { cost: move === "卡车" ? 1 : 2, stop }
		if (roads.includes("次要道路")) return { cost: 2, stop }
		if (roads.includes("小路")) return { cost: move !== "徒步" ? 4 : 2, stop }
		if (roads.includes("铁路") && !waterCrossing) return { cost: move !== "徒步" ? 8 : 4, stop }
	}
	if (waterCrossing || (type.cn === "沼泽" && move !== "徒步")) return { cost: -1, stop }
	let cost
	if (type.cn !== "丘陵") cost = move === "卡车" ? 8 : 4
	else cost = move === "徒步" ? 4 : move === "战术" ? 8 : 12
	if (type.cn === "树林" && move !== "徒步") {
		cost = 16
		stop = true
	}
	if (type.cn === "沼泽") {
		cost = remaining
		stop = true
	}
	if (edges.includes("河流")) {
		if (move !== "徒步") return { cost: -1, stop }
		cost += 8
	}
	if (edges.includes("溪流")) cost += move === "卡车" ? 16 : 4
	return { cost, stop }
}

function supportTerrain(hex) {
	const type = D.typeOf(hex)
	if (!type || type.cn === "湖泊") return false
	return type.tac !== "P"
}

function inScreenRange(from, to) {
	return !!from && !!to && H.distance(from, to) <= 3
}

const ACTION_DEFAULTS = () => ({
	spent: 0,
	fire: 0,
	started: false,
	flipped: false,
	finished: false,
	stopped: false,
	blockingEngagement: false,
	armorStop: false,
	hardStop: false,
	triedBlockingEngagement: false,
	movementStarted: false,
	movementReleased: false,
	fireClosed: false,
	screenChanged: false,
	lastShot: null,
})

function action(state, piece, create) {
	if (!piece) return ACTION_DEFAULTS()
	ensureObject(state, "unitActions")
	const found = state.unitActions[piece.unit]
	if (found) return found
	const value = ACTION_DEFAULTS()
	if (create) state.unitActions[piece.unit] = value
	return value
}

function closePreviousFire(state, next) {
	for (const key of Object.keys(state.unitActions || {})) {
		if (key !== next.unit && state.unitActions[key].movementReleased)
			state.unitActions[key].fireClosed = true
	}
}

function beginAction(state, piece) {
	if (!piece) return null
	closePreviousFire(state, piece)
	state.actingUnit = piece.unit
	const value = action(state, piece, true)
	value.started = true
	return value
}

function finishAction(state, piece) {
	if (!piece) return
	const value = action(state, piece, true)
	value.stopped = true
	value.finished = true
	if (state.actingUnit === piece.unit) state.actingUnit = null
}

function movementLeft(state, piece) {
	if (!piece) return 0
	const face = faceOf(piece)
	if (!face) return 0
	const full = state.commandResult === "完全通过"
	return Math.max(0, face.move * (full ? 4 : 2) - (action(state, piece).spent || 0))
}

function isPrepared(state, formationOrKey) {
	const f = formationFrom(state, formationOrKey)
	if (!f) return false
	return A.isPrepared(state, f)
}

function canUsePreparedDefense(state, piece) {
	if (!piece) return false
	const unit = unitOf(piece)
	if (!unit || unit.kind !== "战斗单位") return false
	const face = D.face(unit, piece.face)
	if (!face || face.faceMark !== "D" || face.armorType === "无备") return false
	const command = S.commandOf(state, unit)
	if (!command || !isPrepared(state, command)) return false
	const hqKey = formationKeyOf(command) + "|HQ"
	const hq = state.pieces.find(p => p.unit === hqKey)
	if (!hq) return false
	return H.distance(piece, hq) <= command.radius
}

// Port of Tactics.RefreshSupportLoss (static).
function refreshSupportLoss(state, cleanup) {
	const rulesBySide = new Map()
	const withDeployed = new Set()
	const newlyDeployed = new Set()
	for (const f of D.FORMATIONS) {
		if (!f.hasHq) continue
		const status = S.formationState(state, f)
		const deployed = (status.support || []).some(key => S.deployed(state, status, key))
		if (deployed) {
			withDeployed.add(formationKeyOf(f))
			if (status.hadDeployedSupport === false) newlyDeployed.add(formationKeyOf(f))
		}
		status.hadDeployedSupport = deployed
	}

	const live = new Set(state.pieces.map(p => p.unit))
	state.droppedSupport = ensureArray(state, "droppedSupport").filter(key => live.has(key))
	state.temporaryDroppedSupport = ensureArray(state, "temporaryDroppedSupport").filter(key => live.has(key))

	for (const piece of state.pieces) {
		const unit = unitOf(piece)
		if (!unit) continue
		const formation = S.commandOf(state, unit)
		const dropped = state.droppedSupport.includes(unit.key)
		const temporary = state.temporaryDroppedSupport.includes(unit.key)
		if (!formation || !formation.hasHq) {
			if (dropped) state.droppedSupport = state.droppedSupport.filter(k => k !== unit.key)
			if (temporary) state.temporaryDroppedSupport = state.temporaryDroppedSupport.filter(k => k !== unit.key)
			continue
		}
		const freshSupport = newlyDeployed.has(formationKeyOf(formation))
			&& (unit.faces || []).some(face => D.canUseArmorSupport(unit, face))
		if (!dropped && !temporary && !freshSupport) continue
		let field = rulesBySide.get(unit.side)
		if (!field) {
			field = new FieldRules(state, unit.side)
			rulesBySide.set(unit.side, field)
		}
		const safe = supportTerrain(piece) && field.safePath(piece, field.hq(formation), formation, "战术")
		if (dropped && safe && withDeployed.has(formationKeyOf(formation)))
			state.droppedSupport = state.droppedSupport.filter(k => k !== unit.key)
		if (!dropped && !safe && (temporary || freshSupport)
			&& !state.droppedSupport.includes(unit.key))
			state.droppedSupport.push(unit.key)
		if (temporary && (!safe || cleanup))
			state.temporaryDroppedSupport = state.temporaryDroppedSupport.filter(k => k !== unit.key)
	}

	return {
		withDeployedSupport: Array.from(withDeployed),
		droppedSupport: state.droppedSupport.slice(),
		temporaryDroppedSupport: state.temporaryDroppedSupport.slice(),
	}
}

function clearStackedScreens(state, hex) {
	const stack = state.pieces.filter(p => sameHex(p, hex))
	if (stack.length <= 1) return
	const screening = ensureArray(state, "screening")
	for (const piece of stack) {
		const i = screening.indexOf(piece.unit)
		if (i >= 0) screening.splice(i, 1)
	}
}

function noteEntryControl(state, side, hex) {
	const marks = D.markList(hex)
	if (marks.some(m => m.startsWith("入场区 "))) {
		ensureObject(state, "entryControl")
		state.entryControl[labelOf(hex)] = side
	}
}

function contextFormation(state, piece) {
	if (state.activeFormation) {
		const active = D.formation(state.activeFormation)
		if (active) return active
	}
	if (piece) return S.commandOf(state, unitOf(piece))
	return null
}

// ---------------------------------------------------------------------------
// Tactics
// ---------------------------------------------------------------------------

class Tactics {
	constructor(state, formation) {
		this.state = state
		this.formation = formationFrom(state, formation)
		this.side = this.formation ? this.formation.side : null
		this.rules = new FieldRules(state, this.side)
		this.visibility = visibilityOf(state)
		const side = this.side
		this.enemies = side
			? state.pieces.filter(p => {
				const unit = D.unit(p.unit)
				return !!unit && unit.side !== side && unit.kind !== "炮兵资产"
			})
			: []
		this.hostileControl = new Set()
		this.hostileArmor = new Set()
		this.realArmor = new Set()
		this.mandatory = new Set()
		this.engagementZone = new Set()
		this.screenZone = new Set()
	}

	get full() {
		return this.state.commandResult === "完全通过"
	}

	get failed() {
		return this.state.commandResult === "失败"
	}

	get artillery() {
		if (!this.formation) return 0
		const capacity = (this.formation.arty || 0) + A.assignedPoints(this.status(this.formation))
		return classicArtyAvailable(this.state, capacity)
	}

	get air() {
		if (!this.formation || this.failed) return 0
		if (this.formation.side === "Axis")
			return Math.max(0, (this.state.axisAir || 0) - (this.state.axisAirUsed || 0))
		return Math.max(0, (this.state.airTotal || 0) - (this.state.airUsed || 0))
	}

	get charlieAvailable() {
		return false
	}

	unit(piece) {
		return unitOf(piece)
	}

	face(piece) {
		return faceOf(piece)
	}

	command(piece) {
		return piece ? S.commandOf(this.state, unitOf(piece)) : null
	}

	status(formation) {
		return formation ? S.formationState(this.state, formation) : null
	}

	screened(piece) {
		return !!piece && ensureArray(this.state, "screening").includes(piece.unit)
	}

	combat(piece) {
		const unit = this.unit(piece)
		return !!unit && unit.kind === "战斗单位"
	}

	static canAttack(face) {
		if (!face) return false
		if (!face.dual) return face.armorType === "突击箭头"
		return true
	}

	static canFire(face) {
		if (!face) return false
		if (face.armor > 0 && face.armorType !== "轻型") return face.range > 0
		return false
	}

	isRecon(piece) {
		const face = this.face(piece)
		if (!face) return false
		if (face.strengthType === "侦察") return face.armorType !== "无备"
		return false
	}

	prepared(piece) {
		return canUsePreparedDefense(this.state, piece)
	}

	action(piece, create) {
		return action(this.state, piece, create)
	}

	canSelect(piece) {
		if (!piece || !this.state.objectivesChosen || !this.state.pieces.includes(piece)) return false
		if (!sameFormation(this.command(piece), this.formation)) return false
		if (action(this.state, piece).finished) return false
		if (this.state.actingUnit != null) return this.state.actingUnit === piece.unit
		return true
	}

	begin(piece) {
		return beginAction(this.state, piece)
	}

	stopMovement(piece) {
		if (!piece || !this.canSelect(piece) || this.state.actingUnit !== piece.unit) return false
		const unitState = action(this.state, piece, true)
		if (unitState.blockingEngagement && !unitState.triedBlockingEngagement && this.targets(piece, "交火").length > 0)
			return false
		unitState.movementReleased = true
		unitState.hardStop = true
		unitState.stopped = true
		this.state.actingUnit = null
		return true
	}

	finish(piece) {
		finishAction(this.state, piece)
	}

	movementLeft(piece) {
		return movementLeft(this.state, piece)
	}

	canFlip(piece) {
		if (!piece || !this.canSelect(piece)) return false
		const unit = this.unit(piece)
		if (!unit || (unit.faces || []).length < 2 || unit.kind === "保障队") return false
		const unitState = action(this.state, piece)
		if (unitState.started || unitState.flipped || unitState.movementReleased) return false
		const next = (piece.face + 1) % unit.faces.length
		const counter = D.face(unit, next)
		const current = this.face(piece)
		if (counter.faceMark === "S"
			|| (current.moveType === "徒步" && counter.moveType !== "徒步"
				&& !this.rules.safePath(piece, this.rules.hq(this.formation), this.formation, FieldRules.movement(counter))))
			return false
		return true
	}

	flip(piece) {
		if (!this.canFlip(piece)) return false
		const unit = this.unit(piece)
		const next = (piece.face + 1) % unit.faces.length
		piece.face = next
		this.state.screening = ensureArray(this.state, "screening").filter(k => k !== piece.unit)
		closePreviousFire(this.state, piece)
		this.state.actingUnit = piece.unit
		action(this.state, piece, true).flipped = true
		return true
	}

	canScreen(piece) {
		if (!piece) return false
		if (!this.screened(piece)) {
			if (this.canSelect(piece) && this.isRecon(piece) && this.effectiveArmor(piece)
				&& this.state.activationNumber === 1
				&& this.face(piece).faceMark === "M" && !action(this.state, piece).started)
				return this.state.pieces.filter(p => sameHex(p, piece)).length === 1
			return false
		}
		return true
	}

	screen(piece) {
		if (!piece) return false
		const screening = ensureArray(this.state, "screening")
		const index = screening.indexOf(piece.unit)
		if (index >= 0) {
			screening.splice(index, 1)
			action(this.state, piece, true).screenChanged = true
			return true
		}
		if (!this.canScreen(piece)) return false
		screening.push(piece.unit)
		action(this.state, piece, true).screenChanged = true
		S.log(this.state, this.unit(piece).display + " 进入警戒")
		return true
	}

	// ------------------------------------------------------------------
	// Voluntary retreat
	// ------------------------------------------------------------------

	canVoluntarilyRetreat(piece) {
		if (!piece || !this.canSelect(piece)) return false
		const unitState = action(this.state, piece)
		if (unitState.movementStarted || unitState.stopped || unitState.blockingEngagement) return false
		const unit = this.unit(piece)
		if (!unit) return false
		if (unit.kind !== "指挥所") {
			if (this.combat(piece) && !this.failed) return this.face(piece).move > 0
			return false
		}
		return true
	}

	voluntaryRetreatLandings(piece) {
		if (!this.canVoluntarilyRetreat(piece)) return []
		const unit = this.unit(piece)
		if (unit.kind === "指挥所")
			return this.hqRetreatHexes(piece, true).map(hex => ({ hex, edge: null, controlLosses: 0 }))
		return this.combatRetreatLandings([piece], piece, null, null).concat(this.voluntaryExits(piece))
	}

	voluntaryRetreatHexes(piece) {
		return this.voluntaryRetreatLandings(piece).filter(l => l.hex).map(l => ({ q: l.hex.q, r: l.hex.r }))
	}

	voluntaryRetreat(piece, hex) {
		const target = hexFrom(hex)
		if (!target || !this.voluntaryRetreatHexes(piece).some(h => sameHex(h, target))) return false
		const unit = this.unit(piece)
		if (unit.kind === "指挥所") {
			this.relocateHq(piece, target, true)
		} else {
			this.controlZones()
			S.stepChange(this.state, piece, unit, -1)
			if (this.state.pieces.includes(piece)) this.landCombat(piece, target, this)
		}
		this.finish(piece)
		S.log(this.state, unit.display + " 主动溃退")
		return true
	}

	voluntaryExits(piece) {
		if (!this.canVoluntarilyRetreat(piece) || !this.combat(piece)) return []
		return this.exitEdges(piece).map(edge => ({ hex: null, edge }))
	}

	voluntaryExit(piece, edge) {
		const exits = this.voluntaryExits(piece)
		if (!exits.some(x => x.edge === edge)) return false
		const unit = this.unit(piece)
		S.stepChange(this.state, piece, unit, -1)
		if (this.state.pieces.includes(piece)) this.withdrawOffMap(piece, edge)
		this.finish(piece)
		return true
	}

	// ------------------------------------------------------------------
	// HQ retreat
	// ------------------------------------------------------------------

	hqRetreatHexes(piece, voluntary) {
		const formation = this.command(piece)
		if (!formation) return []
		const trains = this.rules.trains(formation)
		const origin = { q: piece.q, r: piece.r }
		this.controlZones()
		const source = mapHexes().filter(h => {
			if (sameHex(h, origin)) return false
			if (!this.hasRoad(h)) return false
			if (this.engagementZone.has(keyOf(h))) return false
			if (!this.rules.legalHqRetreatHex(formation, h)) return false
			if (!this.rules.canOccupy(h, "卡车")) return false
			if (voluntary && trains && !(H.distance(h, trains) < H.distance(origin, trains))) return false
			return true
		})
		const preferred = source.filter(h => H.distance(h, origin) >= 3 && trains
			&& this.rules.canSupply(formation, h, trains, false))
		if (preferred.length) return preferred
		return source.filter(h => this.state.pieces.some(x => x !== piece && sameHex(x, h)
			&& this.unit(x) && this.combat(x) && sameFormation(this.command(x), formation)))
	}

	relocateHq(piece, hex, voluntary) {
		const formation = this.command(piece)
		if (!formation) return
		const status = this.status(formation)
		status.prepared = false
		status.coordinated = true
		status.routePending = true
		status.routeDeferred = !!voluntary
		status.supplyRoute = []
		if (voluntary) {
			status.fatigue = Math.min(4, status.fatigue + 1)
			this.state.activationHqRetreated = true
			S.log(this.state, formation.display + " 指挥所主动溃退，疲劳升至 " + S.fatigueText(status.fatigue))
		}
		const trains = this.rules.trains(formation)
		if (trains) trains.face = 1
		this.moveOnMap(piece, hex)
		S.log(this.state, formation.display + " 指挥所溃退至 " + labelOf(hex))
	}

	// ------------------------------------------------------------------
	// Retreat resolution
	// ------------------------------------------------------------------

	retreatFace(piece) {
		const unit = this.unit(piece)
		if (!this.screened(piece)) return D.face(unit, D.moveFaceOf(unit))
		return this.face(piece)
	}

	retreatMovement(piece) {
		return FieldRules.movement(this.retreatFace(piece))
	}

	retreatOutcome(piece, field, automatic, stand) {
		const formation = this.command(piece)
		const movement = this.retreatMovement(piece)
		if (stand || (movement !== "战术" && !field.safePath(piece, field.hq(formation), formation, movement)))
			return "extraLoss"
		if (this.retreatFace(piece).move <= 0) return "destroyed"
		if (!automatic || movement !== "战术" || formation == null) return "threeHexes"
		return "headquarters"
	}

	retreat(location, threat, automatic, holdTerrain, usePreparedDefense, chooser) {
		const members = this.defenders(location).filter(p => this.state.pieces.includes(p))
		const local = []
		const refuges = new Map()
		for (const item of members) {
			const formation = this.command(item)
			const unit = this.unit(item)
			if (!unit) continue
			const field = new FieldRules(this.state, unit.side)
			const outcome = this.retreatOutcome(item, field, automatic, holdTerrain || usePreparedDefense)
			if (outcome === "extraLoss") {
				S.log(this.state, unit.display + ((holdTerrain || usePreparedDefense) ? " 固守阵地" : " 无安全路径") + "，额外损失 1 兵力")
				S.stepChange(this.state, item, unit, -1)
			} else if (outcome === "destroyed") {
				S.stepChange(this.state, item, unit, -unit.maxSteps)
			} else if (outcome === "headquarters") {
				const key = formationKeyOf(formation) || "(none)"
				if (!refuges.has(key)) refuges.set(key, { formation, stack: [] })
				refuges.get(key).stack.push(item)
			} else {
				local.push(item)
			}
		}
		this.retreatStack(local, location, threat, null, chooser)
		for (const group of refuges.values())
			this.retreatStack(group.stack, location, threat, group.formation, chooser)
	}

	retreatStack(stack, origin, threat, refuge, chooser) {
		if (!stack.length) return
		const side = this.unit(stack[0]).side
		const formation = refuge || this.command(stack[0]) || firstHqFormation(side)
		const defender = new Tactics(this.state, formation)
		let landings = defender.combatRetreatLandings(stack, origin, threat, refuge)
		if (refuge && stack.length > 1 && landings.length === 0) {
			const groups = new Map()
			for (const piece of stack) {
				const movement = this.retreatMovement(piece)
				if (!groups.has(movement)) groups.set(movement, [])
				groups.get(movement).push(piece)
			}
			if (groups.size > 1) {
				for (const group of groups.values()) this.retreatStack(group, origin, threat, refuge, chooser)
				return
			}
		}
		if (!refuge) {
			for (const edge of this.exitEdges(origin))
				landings.push({ hex: null, edge, controlLosses: 0 })
		}
		const selected = this.pickRetreat(stack, landings, chooser)
		for (const item of stack) {
			if (selected && selected.hex) {
				this.landCombat(item, selected.hex, defender)
				continue
			}
			if (selected || refuge) {
				this.withdrawOffMap(item, selected ? selected.edge : null)
				continue
			}
			S.stepChange(this.state, item, this.unit(item), -1)
			if (this.state.pieces.includes(item))
				S.log(this.state, this.unit(item).display + " 无合法溃退格，留在原地")
		}
	}

	combatRetreatLandings(stack, origin, threat, refuge) {
		this.controlZones()
		const field = this.rules
		const formation = refuge || this.command(stack[0])
		const hq = field.hq(formation)
		const trains = field.trains(formation)
		let lastSource = null
		if (formation && !field.completeMsr(formation)) {
			const status = this.status(formation)
			if (status && status.lastSupplySource) lastSource = H.fromLabel(status.lastSupplySource)
		}
		const supplySide = oppositeSide(this.unit(stack[0]).side)
		const supply = new FieldRules(this.state, supplySide)
		const enemyRoutes = new Map()
		for (const f of D.FORMATIONS) {
			if (!f.hasHq || f.side === this.unit(stack[0]).side) continue
			const plan = supply.currentSupply(f)
			if (!plan) continue
			const route = new Set()
			for (const h of plan.head.concat(plan.tail)) route.add(keyOf(h))
			enemyRoutes.set(f, route)
		}
		const nearbyEnemies = this.enemies
			.filter(p => H.distance(p, origin) <= 5)
			.map(p => ({ q: p.q, r: p.r }))
		const source = refuge == null
			? mapHexes().filter(h => H.distance(h, origin) === 3)
			: (hq == null ? [] : [{ q: hq.q, r: hq.r }].concat(H.neighbors(hq)).filter(h => H.distance(h, origin) >= 3))
		const landings = []
		for (const h of source) {
			if (!stack.every(p => field.canRetreatTo(h, this.retreatMovement(p)))) continue
			if (this.cutsEnemySupply(stack, h, enemyRoutes)) continue
			landings.push({
				hex: { q: h.q, r: h.r },
				edge: null,
				controlLosses: stack.filter(p => this.retreatLossZone(this.retreatMovement(p)).has(keyOf(h))).length,
			})
		}
		const nearbyDistance = h => nearbyEnemies.length
			? nearbyEnemies.reduce((min, e) => Math.min(min, H.distance(e, h)), Infinity)
			: 0
		const onRoute = h => {
			for (const route of enemyRoutes.values())
				if (route.has(keyOf(h))) return true
			return false
		}
		landings.sort((a, b) => {
			let d
			if ((d = (threat ? H.distance(a.hex, threat) : 0) - (threat ? H.distance(b.hex, threat) : 0))) return -d
			if ((d = (nearbyEnemies.length ? nearbyDistance(a.hex) : 0) - (nearbyEnemies.length ? nearbyDistance(b.hex) : 0))) return -d
			if ((d = a.controlLosses - b.controlLosses)) return d
			if ((d = ((D.typeOf(a.hex) || {}).combat ? 1 : 0) - ((D.typeOf(b.hex) || {}).combat ? 1 : 0))) return -d
			if ((d = (hq ? H.distance(a.hex, hq) : 0) - (hq ? H.distance(b.hex, hq) : 0))) return d
			if ((d = Number(onRoute(a.hex)) - Number(onRoute(b.hex)))) return d
			if ((d = (trains ? H.distance(a.hex, trains) : 0) - (trains ? H.distance(b.hex, trains) : 0))) return d
			if ((d = (lastSource ? H.distance(a.hex, lastSource) : 0) - (lastSource ? H.distance(b.hex, lastSource) : 0))) return d
			if ((d = a.hex.r - b.hex.r)) return d
			return a.hex.q - b.hex.q
		})
		return landings
	}

	cutsEnemySupply(stack, landing, enemyRoutes) {
		const entries = []
		for (const [formation, route] of enemyRoutes) {
			for (const key of route) {
				if (H.distance(hexFromKey(key), landing) <= 1) {
					entries.push([formation, route])
					break
				}
			}
		}
		if (!entries.length) return false
		const positions = this.state.pieces
			.filter(p => !stack.includes(p))
			.concat(stack.map(p => ({
				unit: p.unit,
				face: this.screened(p) ? p.face : D.moveFaceOf(this.unit(p)),
				q: landing.q,
				r: landing.r,
				steps: p.steps,
			})))
		const projected = new FieldRules(this.state, entries[0][0].side, positions)
		return entries.some(([formation]) => {
			if (projected.completeMsr(formation)) return false
			const hq = projected.hq(formation)
			const trains = projected.trains(formation)
			if (!hq || !trains) return true
			return !projected.canSupply(formation, hq, trains, false)
		})
	}

	exitEdges(origin) {
		const cells = mapHexes()
		return MAP_EDGES.filter(edge => cells.some(h => FieldRules.atEdge(h, edge) && H.distance(h, origin) < 3))
	}

	pickRetreat(stack, choices, chooser) {
		if (!choices || !choices.length) return null
		const side = this.unit(stack[0]).side
		const units = stack.map(p => this.unit(p).display).join("、")
		const retreat = chooser && chooser.retreat ? chooser.retreat : null
		if (!retreat) {
			const selected = choices[0]
			noteChoice(this.state, {
				kind: "retreat",
				side,
				units,
				options: choices.map(serializeLanding),
				chosen: serializeLanding(selected),
				automatic: true,
			})
			return selected
		}
		let picked
		try {
			picked = retreat(side, units, choices)
		} catch (error) {
			if (error && (error.name === "NeedChoice" || /选择顺序不一致/.test(error.message))) throw error
			noteChoice(this.state, { kind: "retreat", side, units, error: String(error && error.message || error) })
			return choices[0]
		}
		if (picked && typeof picked.then === "function") {
			noteChoice(this.state, {
				kind: "retreat",
				side,
				units,
				options: choices.map(serializeLanding),
				chosen: serializeLanding(choices[0]),
				asyncUnsupported: true,
			})
			return choices[0]
		}
		const match = this.matchLanding(picked, choices)
		if (match) return match
		noteChoice(this.state, {
			kind: "retreat",
			side,
			units,
			options: choices.map(serializeLanding),
			chosen: serializeLanding(choices[0]),
			invalidChoice: picked == null ? null : serializeLanding(picked),
		})
		return choices[0]
	}

	matchLanding(picked, choices) {
		if (!picked) return null
		if (typeof picked === "string")
			return choices.find(c => (c.edge && c.edge === picked) || (c.hex && labelOf(c.hex) === picked)) || null
		if (picked.hex) {
			const hex = hexFrom(picked.hex)
			if (hex) {
				const found = choices.find(c => c.hex && sameHex(c.hex, hex))
				if (found) return found
			}
		}
		if (picked.edge) {
			const found = choices.find(c => c.edge === picked.edge)
			if (found) return found
		}
		const hex = hexFrom(picked)
		if (hex) return choices.find(c => c.hex && sameHex(c.hex, hex)) || null
		return null
	}

	retreatLossZone(movement) {
		return movement === "战术" ? this.realArmor : this.hostileControl
	}

	landCombat(piece, target, defender) {
		const movement = this.retreatMovement(piece)
		if (!this.screened(piece)) piece.face = D.moveFaceOf(this.unit(piece))
		this.moveOnMap(piece, target)
		const formation = this.command(piece)
		if (formation && formation.hasHq)
			A.markCoordination(this.state, defender.rules, formation)
		if (defender.retreatLossZone(movement).has(keyOf(target)))
			S.stepChange(this.state, piece, this.unit(piece), -1)
		S.log(this.state, this.unit(piece).display + " 溃退至 " + labelOf(target))
	}

	withdrawOffMap(piece, edge) {
		piece.face = D.moveFaceOf(this.unit(piece))
		this.state.pieces = this.state.pieces.filter(p => p !== piece)
		ensureArray(this.state, "retreating").push(piece)
		ensureObject(this.state, "retreatReady")[piece.unit] = (this.state.turn || 0) + 1
		ensureObject(this.state, "retreatEdges")
		if (edge != null) this.state.retreatEdges[piece.unit] = edge
		else delete this.state.retreatEdges[piece.unit]
		S.log(this.state, this.unit(piece).display
			+ (edge == null ? " 无指挥所避难格，溃散离图" : (" 从" + edge + "撤离地图"))
			+ "，下回合可返回")
	}

	// ------------------------------------------------------------------
	// Assets / barrage
	// ------------------------------------------------------------------

	assetPoints(asset) {
		if (asset === "空军") return this.air
		if (asset === "巴祖卡查理") return this.charlieAvailable ? 1 : 0
		if (asset === "炮兵") return this.artillery
		return 0
	}

	barrageAssets(order, allowCharlie) {
		const allowed = []
		if (ensureArray(this.state, "barragedHexes").includes(labelOf(order.target))) return allowed
		if (this.inZone(order.target) && this.observers(order.target).length > 0) {
			for (const asset of ["炮兵", "空军"])
				if (this.assetPoints(asset) > 0) allowed.push(asset)
		}
		if (allowCharlie && this.charlieAvailable
			&& this.targetUnits(order.actor, order.target, "巴祖卡查理").length > 0)
			allowed.push("巴祖卡查理")
		return allowed
	}

	maxDestruction(order) {
		const max = order.kind === "常规攻击" ? 3 : 1
		return Math.min(max, this.assetPoints(order.asset))
	}

	targetUnits(actor, target, kind) {
		const source = this.defenders(target)
		if (kind === "巴祖卡查理")
			return source.filter(x => !this.screened(x) && this.face(x).armor > 0)
		if (kind !== "交火")
			return source.filter(x => !this.screened(x))
		const armored = source.filter(x => this.face(x).armor > 0 && this.fireRange(actor, x))
		if (armored.length) {
			const armor = Math.max(...armored.map(x => this.face(x).armor))
			const range = Math.max(...armored.map(x => this.face(x).range))
			return armored.filter(x => this.face(x).armor === armor || this.face(x).range === range)
		}
		const supported = source.filter(x => this.fireRange(actor, x) && this.supports(x).length > 0)
		if (!supported.length) return supported
		const multiple = supported.some(x => this.supports(x).length > 1)
		const pool = supported.filter(x => !multiple || this.supports(x).length > 1)
		const bestArmor = Math.max(...pool.map(x => this.bestSupport(x).face.armor))
		const bestRange = Math.max(...pool.map(x => this.bestSupport(x).face.range))
		return pool.filter(x => {
			const support = this.bestSupport(x)
			return support.face.armor === bestArmor || support.face.range === bestRange
		})
	}

	fireRange(actor, target) {
		if (!actor || !target) return false
		const type = D.typeOf(target)
		const face = this.face(actor)
		if (!face) return false
		const prepared = this.prepared(target)
		const value = ((type && type.combat) || prepared) ? 1 : face.range
		return this.withinSight(actor, target, Math.min(value, face.range))
	}

	targets(piece, kind) {
		if (!piece || !this.canOrder(piece, kind)) return []
		const enemies = this.enemies
		if (kind === "巴祖卡查理") {
			const seen = new Set()
			const result = []
			for (const x of enemies) {
				if (!this.combat(x) || !this.state.pieces.includes(x)) continue
				const key = keyOf(x)
				if (seen.has(key)) continue
				seen.add(key)
				const hex = { q: x.q, r: x.r }
				if (ensureArray(this.state, "barragedHexes").includes(labelOf(hex))) continue
				if (this.targetUnits(piece, hex, "巴祖卡查理").length > 0) result.push(hex)
			}
			return result
		}
		if (kind === "侦察") {
			return this.objectiveChoices().filter(h => !ensureArray(this.state, "activationTargets").includes(labelOf(h))
				&& H.distance(piece, h) <= 2)
		}
		if (kind === "交火") {
			const unitState = action(this.state, piece)
			const seen = new Set()
			const result = []
			for (const x of enemies) {
				if (!this.combat(x) || !this.state.pieces.includes(x)) continue
				const key = keyOf(x)
				if (seen.has(key)) continue
				seen.add(key)
				const hex = { q: x.q, r: x.r }
				if (this.targetUnits(piece, hex, kind).length === 0) continue
				if (unitState.blockingEngagement) {
					if (!H.adjacent(hex, piece)) continue
					const defenders = this.defenders(hex)
					if (!defenders.some(y => !this.screened(y)
						&& (this.face(y).armor > 0 || this.supports(y).some(s => s.face.armorType === "拒止"))))
						continue
				}
				result.push(hex)
			}
			return result
		}
		const source = []
		const seen = new Set()
		for (const x of enemies) {
			if (!this.combat(x) || this.screened(x) || !this.state.pieces.includes(x)) continue
			const key = keyOf(x)
			if (seen.has(key)) continue
			seen.add(key)
			const hex = { q: x.q, r: x.r }
			if (!this.inZone(hex)) continue
			source.push(hex)
		}
		if (kind === "杀伤轰击") {
			return source.filter(h => !ensureArray(this.state, "barragedHexes").includes(labelOf(h))
				&& this.observers(h).length > 0)
		}
		const adjacent = source.filter(h => H.adjacent(piece, h))
		if (kind === "射击") {
			return adjacent.filter(h => !this.defenders(h).some(x => this.effectiveArmor(x)))
		}
		return adjacent.filter(h => {
			const cost = terrainCost(piece, h, FieldRules.movement(this.face(piece)), this.movementLeft(piece))
			if (cost.cost < 0) return false
			if (kind !== "常规攻击")
				return cost.cost <= 12 && !this.defenders(h).some(x => this.effectiveArmor(x))
			return !ensureArray(this.state, "attackedHexes").includes(labelOf(h))
		})
	}

	observers(target) {
		return this.state.pieces.filter(p => {
			const unit = this.unit(p)
			if (!unit) return false
			return ensureArray(this.state, "spottingUnits").includes(p.unit)
				&& sameFormation(this.command(p), this.formation)
				&& this.withinSight(p, target, 4)
		})
	}

	assists(attacker, target) {
		return this.state.pieces.filter(p => {
			if (p === attacker) return false
			const unit = this.unit(p)
			if (!unit || !this.combat(p)) return false
			if (!sameFormation(this.command(p), this.formation)) return false
			if (!H.adjacent(p, target) || H.distance(p, attacker) > 1) return false
			const unitState = action(this.state, p)
			if (unitState.finished) return false
			if (unitState.blockingEngagement && !unitState.triedBlockingEngagement) return false
			if (this.overstacked(p) || this.screened(p)) return false
			const face = this.face(p)
			return Tactics.canAttack(face) || face.armor > 0
		})
	}

	bestSupport(piece) {
		const list = this.supports(piece)
		if (!list.length) return null
		list.sort((a, b) => b.face.armor - a.face.armor || b.face.range - a.face.range)
		return list[0]
	}

	canOrder(piece, kind) {
		if (this.failed || !this.state.objectivesChosen || !piece || !this.state.pieces.includes(piece))
			return false
		if (!sameFormation(this.command(piece), this.formation)) return false
		if (kind === "巴祖卡查理") return this.charlieAvailable
		if (kind === "杀伤轰击") return this.artillery > 0 || this.air > 0
		if (!this.canSelect(piece) || !this.combat(piece) || this.overstacked(piece)) return false
		const a = action(this.state, piece)
		const face = this.face(piece)
		if (a.blockingEngagement && !a.triedBlockingEngagement && kind !== "交火") return false
		if (a.fireClosed && kind !== "常规攻击") return false
		if (kind === "侦察") {
			if (this.isRecon(piece) && !a.stopped) return a.fire < 2
			return false
		}
		if (this.screened(piece)) return false
		if (kind === "交火" || kind === "射击") {
			if (Tactics.canFire(face)) return a.fire < 2
			return false
		}
		if (kind === "常规攻击") {
			if (Tactics.canAttack(face)) return face.move > 0
			return false
		}
		if (kind === "冲击") {
			if (face.moveType === "战术"
				&& (Tactics.canAttack(face) || face.armorType === "红色" || face.armorType === "轻型" || face.breakthrough)
				&& !a.stopped && a.fire < 2 && this.movementLeft(piece) >= 4)
				return this.state.pieces.filter(p => sameHex(p, piece)).length === 1
			return false
		}
		return false
	}

	// ------------------------------------------------------------------
	// Preview
	// ------------------------------------------------------------------

	preview(order) {
		const normalized = normalizeOrder(this.state, order)
		if (!normalized) return emptyPreview()
		const kind = order.kind
		const actor = order.actor
		if (!actor) return emptyPreview()
		if (kind === "侦察") {
			return {
				modifiers: [],
				outcomes: {},
				damage: [],
				success: Math.min(6, this.face(actor).action),
				totalDice: 6,
				total: 0,
			}
		}
		if (kind === "射击" || kind === "杀伤轰击" || kind === "巴祖卡查理") {
			return {
				modifiers: [],
				outcomes: {},
				damage: this.barrageDamage(order),
				success: 0,
				totalDice: 6,
				total: 0,
			}
		}
		const defender = order.defender
		if (!defender) return emptyPreview()
		const attackerFace = this.face(actor)
		const defenderFace = this.face(defender)
		const armorSupport = this.bestSupport(defender)
		const supportOnly = defenderFace.armor === 0 && armorSupport != null
		const preparedDefender = this.prepared(defender)
			&& (kind === "交火" || order.usePreparedDefense)
		const modifiers = []
		const add = (key, value) => {
			if (value) modifiers.push([key, value])
		}
		if (kind === "交火") {
			add("开火方行动值与装甲", attackerFace.action + attackerFace.armor)
			add("目标行动值与装甲", -(defenderFace.action + (supportOnly ? armorSupport.face.armor : defenderFace.armor)))
			if (this.doubleZone(order.target)) add("双目标区", 1)
			if (attackerFace.armorType === "受限") add("开火方受限装甲", -1)
			const distance = H.distance(actor, order.target)
			if (preparedDefender
				|| (supportOnly && this.supports(defender).filter(x => x.face.range >= distance).length > 1))
				add("目标防御准备／多重支援", -1)
			if (!supportOnly && defenderFace.armorType === "拒止") add("目标拒止装甲", -1)
		} else {
			add("攻击方行动值", attackerFace.action)
			add("防御方行动值", -defenderFace.action)
			if (attackerFace.dual || this.supports(actor).some(s => s.face.armorType === "红色"))
				add("攻击方双重／支援", 1)
			if (defenderFace.dual || armorSupport != null) add("防御方双重／支援", -1)
			const attackerStatus = this.status(this.formation)
			if (attackerStatus && attackerStatus.supplyBlocked > 0) add("攻击方补给受阻", -1)
			const defenderFormation = this.command(defender)
			const defenderStatus = defenderFormation ? this.status(defenderFormation) : null
			if (defenderStatus && defenderStatus.supplyBlocked > 0) add("防御方补给受阻", 1)
			if (this.doubleZone(order.target)) add("双目标区", 1)
			if (isPrepared(this.state, this.formation)) add("攻击方防御准备", -1)
			if (preparedDefender) add("防御方防御准备", -1)
			if (order.assist != null) add("助攻单位", 1)
			if (order.suppression) add("压制轰击", kind === "冲击" ? 1 : 2)
			if (kind === "冲击") {
				if (action(this.state, actor).lastShot === labelOf(order.target)) add("紧接本单位射击", 1)
				if (attackerFace.breakthrough) add("突破装甲", 2)
				else if (attackerFace.armorType === "红色" && attackerFace.strengthType === "硬") add("红色硬单位", 1)
			}
			const count = this.defenders(order.target).length
			if (count === 2) add("防御方两单位堆叠", -1)
			if (count > 2) add("防御方超堆叠", 2)
			const edges = D.edgeTypes(actor, order.target) || []
			if (edges.includes("河流") || edges.includes("溪流")) add("防御格边地形", -1)
			const type = D.typeOf(order.target)
			if (type) {
				if (defenderFace.dual || defenderFace.armor === 0 || defenderFace.armorType === "拒止")
					add("防御格地形", type.cn === "城市" || type.cn === "城区" ? -2 : (type.combat ? -1 : 0))
				if (type.cn === "城区" && defenderFace.armor > 0
					&& (defenderFace.armorType !== "拒止" || defenderFace.faceMark !== "D"))
					add("城区装甲防御", 3)
				if (type.cn === "开阔" && defenderFace.armorType === "红色" && defenderFace.strengthType === "硬"
					&& !defenderFace.dual && !preparedDefender)
					add("开阔地红色硬防御单位", -2)
			}
		}
		const total = modifiers.reduce((sum, m) => sum + m[1], 0)
		const outcomes = {}
		for (let a = 1; a <= 6; a++) {
			for (let b = 1; b <= 6; b++) {
				const key = this.outcome(order, a + b + total)
				outcomes[key] = (outcomes[key] || 0) + 1
			}
		}
		return { modifiers, outcomes, damage: [], success: 0, totalDice: 36, total }
	}

	barrageDamage(order) {
		const kind = (order.kind === "巴祖卡查理" || order.asset === "巴祖卡查理") ? "巴祖卡查理" : order.kind
		return this.targetUnits(order.actor, order.target, kind).map(p => ({
			piece: p,
			unit: p.unit,
			value: 7 - this.hitAt(p, order.kind === "射击"),
		}))
	}

	hitAt(piece, shot) {
		const face = this.face(piece)
		const type = D.typeOf(piece)
		if (face.strengthType === "硬"
			|| (face.armorType === "拒止" && face.faceMark === "D")
			|| (type && type.cn === "城区"))
			return 6
		if (type && type.cn === "城市") return shot ? 6 : 5
		if (this.prepared(piece) || (type && type.combat)) return shot ? 5 : 4
		return shot ? 4 : 3
	}

	counterfire(order, support) {
		if (!order.actor) return false
		let range = support ? support.face.range : this.face(order.defender).range
		const type = D.typeOf(order.actor)
		if ((type && type.combat) || this.prepared(order.actor)) range = Math.min(1, range)
		return this.withinSight(order.target, order.actor, range)
	}

	outcome(order, value) {
		if (order.kind === "交火") {
			const armorSupport = this.face(order.defender).armor === 0 ? this.bestSupport(order.defender) : null
			const counter = this.counterfire(order, armorSupport)
			if (armorSupport != null) {
				if (value <= 3) return counter ? "开火方损失 1 兵力、堵塞" : "无效果"
				if (value <= 5) return "无效果"
				if (value <= 10) return "目标失去支援"
				return "支援损失 1 兵力、目标失去支援"
			}
			if (value <= 5) return counter ? "开火方损失 1 兵力、堵塞" : "无效果"
			if (value <= 8) {
				if (!this.screened(order.defender))
					return counter ? "双方各损失 1 兵力" : "目标损失 1 兵力"
				const text = this.describeRetreat(this.defenders(order.target), false, false)
				return text === "退却 3 格" ? "目标溃退 3 格" : text
			}
			const members = this.defenders(order.target).filter(p => {
				if (p !== order.defender) return true
				return S.stepCurrent(p, this.unit(p)) > 1
			})
			const text = this.describeRetreat(members, false, false)
			return "目标损失 1 兵力、" + (text === "退却 3 格" ? "溃退 3 格" : text)
		}
		const prepared = order.usePreparedDefense && this.prepared(order.defender)
		const losses = attackLoss(value, prepared)
		const attackerText = losses === 0 ? "" : "攻击方损失 " + losses + " 兵力"
		if (value < 7 || S.stepCurrent(order.actor, this.unit(order.actor)) <= losses)
			return attackerText
		const defenderLoss = value >= 13 ? 2 : (value >= 11 ? 1 : 0)
		const defenderText = defenderLoss === 0 ? "" : "防御方损失 " + defenderLoss + " 兵力"
		let members = this.defenders(order.target).filter(p => {
			if (p !== order.defender) return true
			return defenderLoss === 0 || S.stepCurrent(p, this.unit(p)) > 1
		})
		const totalSteps = this.defenders(order.target)
			.reduce((sum, p) => sum + S.stepCurrent(p, this.unit(p)), 0)
		if (defenderLoss > 0 && totalSteps <= defenderLoss) members = []
		const stand = value <= 10 && (prepared || this.isKeyTerrain(order.actor, order.target))
		const retreatText = this.describeRetreat(members, value >= 11, stand)
		return [attackerText, defenderText, retreatText].filter(x => x.length > 0).join("、")
	}

	describeRetreat(members, automatic, stand) {
		if (!members.length) return "守军歼灭"
		const side = this.unit(members[0]).side
		const field = new FieldRules(this.state, side)
		const effects = new Set()
		for (const piece of members)
			effects.add(this.retreatOutcome(piece, field, automatic, stand))
		const parts = []
		if (effects.has("extraLoss")) parts.push(stand ? "固守者各损失 1 兵力" : "无安全路径者各损失 1 兵力")
		if (effects.has("destroyed")) parts.push("无移动力者歼灭")
		if (effects.has("threeHexes")) parts.push(automatic ? "溃退 3 格" : "退却 3 格")
		if (effects.has("headquarters")) parts.push("溃退至指挥所附近，无法抵达则溃散")
		return parts.join("、")
	}

	// ------------------------------------------------------------------
	// Resolve
	// ------------------------------------------------------------------

	resolve(order, choose) {
		const normalized = normalizeOrder(this.state, order)
		if (!normalized) return false
		const chooser = normalizeChooser(choose)
		if (!order.actor) return false
		if (!this.targets(order.actor, order.kind).some(h => sameHex(h, order.target))) return false
		const attack = order.kind === "常规攻击" || order.kind === "冲击"
		const barrage = order.kind === "杀伤轰击" || order.kind === "巴祖卡查理"
		if (order.kind === "巴祖卡查理") order.asset = "巴祖卡查理"
		const destruction = barrage ? 1 : (order.destructionPoints || 0)
		if ((attack || order.kind === "交火")
			&& !this.targetUnits(order.actor, order.target, order.kind).includes(order.defender))
			return false
		if (order.assist != null && (order.kind !== "常规攻击" || !this.assists(order.actor, order.target).includes(order.assist)))
			return false
		if (destruction < 0
			|| (order.suppression && (!attack || destruction > 0))
			|| (destruction > 0 && !barrage && !attack))
			return false
		if ((destruction > 0 || order.suppression)
			&& (!this.barrageAssets(order, !order.suppression).includes(order.asset)
				|| destruction > this.maxDestruction(order)
				|| (order.asset !== "巴祖卡查理" && !this.observers(order.target).includes(order.observer))))
			return false

		const actor = order.actor
		if (order.suppression || destruction > 0) {
			const points = order.suppression ? 1 : destruction
			if (order.asset === "空军") {
				if (this.formation && this.formation.side === "Axis") this.state.axisAirUsed = (this.state.axisAirUsed || 0) + points
				else this.state.airUsed = (this.state.airUsed || 0) + points
			}
			else this.state.activationArtySpent = (this.state.activationArtySpent || 0) + points
			ensureArray(this.state, "barragedHexes").push(labelOf(order.target))
		}
		if (barrage && order.asset !== "巴祖卡查理") {
			if (order.observer) {
				const observerState = action(this.state, order.observer, true)
				observerState.hardStop = true
				observerState.stopped = true
				observerState.started = true
			}
		} else if (!barrage) {
			const actionState = this.begin(actor)
			if (order.kind !== "常规攻击" && ++actionState.fire >= 2) actionState.stopped = true
			if (order.kind !== "射击") actionState.lastShot = null
			else actionState.lastShot = labelOf(order.target)
		}

		if (order.kind === "侦察") {
			const preview = this.preview(order)
			const roll = S.die(this.state)
			if (roll <= preview.success) {
				ensureArray(this.state, "activationTargets").push(labelOf(order.target))
				this.state.activationObjective = true
			}
			S.log(this.state, this.unit(actor).display + " 侦察 " + labelOf(order.target) + " 掷 " + roll
				+ (roll <= preview.success ? "，生成目标" : "，失败"))
		} else if (barrage || order.kind === "射击") {
			this.applyBarrage(order, barrage ? order.asset : "射击", 1)
			if (!barrage) this.state.activationCombat = Math.max(this.state.activationCombat || 0, 2)
		} else {
			if (attack && destruction > 0) {
				this.applyBarrage(order, order.asset, destruction)
				let survivors = this.targetUnits(actor, order.target, order.kind)
				if (this.defenders(order.target).length === 0) {
					this.state.activationCombat = 3
					if (order.kind === "常规攻击")
						ensureArray(this.state, "attackedHexes").push(labelOf(order.target))
					S.log(this.state, order.kind + " " + labelOf(order.target) + "：杀伤轰击歼灭守军，直接结算战后推进")
					DEST.sweep(this.state)
					this.advanceAfterAttack(order, false, chooser)
					this.finish(actor)
					if (order.assist) this.finish(order.assist)
					return true
				}
				if (!survivors.includes(order.defender)) {
					if (!survivors.length) survivors = this.defenders(order.target)
					if (!order.originalDefender) order.originalDefender = order.defender
					order.defender = survivors.length > 1
						? choosePiece(this.state, survivors, chooser.defender, "defender")
						: survivors[0]
				}
			}
			const preview = this.preview(order)
			const roll = S.die(this.state) + S.die(this.state)
			const value = roll + preview.total
			S.log(this.state, order.kind + " " + labelOf(order.target) + "：" + roll + " "
				+ A.signed(preview.total) + " · " + this.outcome(order, value))
			if (!attack) this.applyEngagement(order, value, chooser)
			else this.applyAttack(order, value, chooser, chooser.loss)
		}

		if (!this.state.pieces.includes(actor) && this.state.actingUnit === actor.unit)
			this.state.actingUnit = null
		DEST.sweep(this.state)
		return true
	}

	applyBarrage(order, name, points) {
		for (const hit of this.barrageDamage(order)) {
			const rolls = []
			let hits = 0
			for (let i = 0; i < points; i++) {
				const roll = S.die(this.state)
				rolls.push(roll)
				if (roll > 6 - hit.value) hits++
			}
			S.log(this.state, name + " " + this.unit(hit.piece).display + " 掷 " + rolls.join("、")
				+ (hits === 0 ? "，未命中" : "，命中 " + hits + " 次"))
			if (hits > 0) S.stepChange(this.state, hit.piece, this.unit(hit.piece), -hits)
		}
	}

	applyEngagement(order, value, chooser) {
		this.state.activationCombat = Math.max(this.state.activationCombat || 0, 2)
		const actor = order.actor
		const defender = order.defender
		const support = this.face(defender).armor === 0 ? this.bestSupport(defender) : null
		const counter = this.counterfire(order, support)
		if (support != null) {
			if (value <= 3 && counter) this.damageFirer(actor, true)
			if (value >= 6) {
				const temporary = ensureArray(this.state, "temporaryDroppedSupport")
				for (const item of this.defenders(defender)) {
					if (!temporary.includes(item.unit)) temporary.push(item.unit)
					this.endScreenAfterEngagement(item)
				}
			}
			if (value >= 11) {
				const held = support.state.holdSteps[support.unit.key]
				const current = held == null ? (support.unit.maxSteps || 0) : held
				const next = current - 1
				require("./step-loss.js").record(this.state, support.unit, 1)
				if (next > 0) support.state.holdSteps[support.unit.key] = next
				else {
					delete support.state.holdSteps[support.unit.key]
					delete support.state.hold[support.unit.key]
					ensureArray(this.state, "destroyed").push(support.unit.key)
					require("./chir-returns.js").schedule(this.state, support.unit)
				}
			}
		} else if (value <= 5) {
			if (counter) this.damageFirer(actor, true)
		} else if (value <= 8) {
			if (this.screened(defender)) {
				this.retreat(order.target, { q: actor.q, r: actor.r }, false, false, false, chooser)
			} else {
				if (counter) this.damageFirer(actor, false)
				S.stepChange(this.state, defender, this.unit(defender), -1)
			}
		} else {
			this.endScreenAfterEngagement(defender)
			S.stepChange(this.state, defender, this.unit(defender), -1)
			this.retreat(order.target, { q: actor.q, r: actor.r }, false, false, false, chooser)
		}
		const unitState = action(this.state, actor)
		if (unitState.armorStop && this.state.pieces.includes(actor)) {
			if (unitState.blockingEngagement) unitState.triedBlockingEngagement = true
			const tactics = new Tactics(this.state, this.formation)
			tactics.controlZones()
			unitState.blockingEngagement = tactics.mandatory.has(keyOf(actor))
			unitState.armorStop = tactics.hostileArmor.has(keyOf(actor))
			unitState.stopped = unitState.armorStop || unitState.hardStop || unitState.fire >= 2
		}
	}

	damageFirer(actor, traffic) {
		S.stepChange(this.state, actor, this.unit(actor), -1)
		if (traffic) this.setTraffic({ q: actor.q, r: actor.r })
	}

	setTraffic(hex) {
		const label = labelOf(hex)
		const traffic = ensureArray(this.state, "trafficHexes")
		if (!traffic.includes(label)) traffic.push(label)
		for (const piece of this.state.pieces.filter(p => sameHex(p, hex))) {
			const unitState = action(this.state, piece, true)
			unitState.hardStop = true
			unitState.stopped = true
		}
	}

	applyAttack(order, value, chooser, chooseLoss) {
		this.state.activationCombat = 3
		const regular = order.kind === "常规攻击"
		const actor = order.actor
		if (regular) ensureArray(this.state, "attackedHexes").push(labelOf(order.target))
		const origin = { q: actor.q, r: actor.r }
		const defender = order.defender
		const prepared = order.usePreparedDefense && this.prepared(defender)
		const losses = attackLoss(value, prepared)
		if (losses > 0) S.stepChange(this.state, actor, this.unit(actor), -losses)
		if (value >= 11) {
			S.stepChange(this.state, defender, this.unit(defender), -1)
			if (value >= 13) {
				const list = this.defenders(order.target)
				const target = list.length > 1
					? choosePiece(this.state, list, chooseLoss, "loss")
					: list[0]
				if (target) S.stepChange(this.state, target, this.unit(target), -1)
			}
		}
		if (this.state.pieces.includes(actor) && value >= 7) {
			this.retreat(order.target, origin, value >= 11,
				value <= 10 && this.isKeyTerrain(origin, order.target),
				value <= 10 && prepared, chooser)
			DEST.sweep(this.state)
			this.advanceAfterAttack(order, value <= 10, chooser)
		}
		if (regular) this.finish(actor)
		if (order.assist) this.finish(order.assist)
	}

	advanceAfterAttack(order, traffic, chooser) {
		const actor = order.actor
		const origin = { q: actor.q, r: actor.r }
		if (!this.displace(actor, order.target, false, chooser)) return
		this.moveOnMap(actor, order.target)
		if (order.advanceAssist && order.assist && sameHex(order.assist, origin)
			&& terrainCost(origin, order.target, FieldRules.movement(this.face(order.assist)), 16).cost >= 0)
			this.moveOnMap(order.assist, order.target)
		if (traffic) {
			this.setTraffic(order.target)
		} else {
			const cost = terrainCost(origin, order.target, FieldRules.movement(this.face(actor)), 16)
			if (cost.stop) action(this.state, actor, true).stopped = true
		}
		A.markCoordination(this.state, this.rules, this.formation)
	}

	isKeyTerrain(from, to) {
		const type = D.typeOf(to)
		if (!type || !type.vital) {
			const edges = D.edgeTypes(from, to) || []
			return edges.includes("河流")
		}
		return true
	}

	// ------------------------------------------------------------------
	// Zones / sight
	// ------------------------------------------------------------------

	controlZones() {
		this.hostileControl.clear()
		this.hostileArmor.clear()
		this.realArmor.clear()
		this.mandatory.clear()
		this.engagementZone.clear()
		this.screenZone.clear()
		const cells = mapHexes()
		for (const p of this.enemies) {
			if (!this.state.pieces.includes(p) || !this.combat(p)) continue
			if (this.screened(p)) {
				for (const h of cells)
					if (inScreenRange(p, h)) this.screenZone.add(keyOf(h))
				continue
			}
			const face = this.face(p)
			if (Tactics.canFire(face)) {
				for (const h of cells)
					if (this.withinSight(p, h, face.range)) this.engagementZone.add(keyOf(h))
			}
			if (face.armorType === "无备") continue
			const supports = this.supports(p)
			for (const h of H.neighbors(p)) {
				const key = keyOf(h)
				this.hostileControl.add(key)
				if (face.armor > 0 || supports.length > 0) this.hostileArmor.add(key)
				if (face.armor > 0) this.realArmor.add(key)
				if (face.armor > 0 || supports.some(s => s.face.armorType === "拒止")) this.mandatory.add(key)
			}
		}
	}

	withinSight(from, to, range) {
		if (!from || !to) return false
		if (H.distance(from, to) > Math.min(range, this.visibility)) return false
		return sightClear(from, to)
	}

	inZone(hex) {
		return ensureArray(this.state, "activationTargets").some(key => {
			const target = H.fromLabel(key)
			return !!target && H.distance(hex, target) <= 2
		})
	}

	doubleZone(hex) {
		const counts = new Map()
		for (const key of ensureArray(this.state, "activationTargets"))
			counts.set(key, (counts.get(key) || 0) + 1)
		for (const [key, count] of counts) {
			if (count <= 1) continue
			const target = H.fromLabel(key)
			if (target && H.distance(hex, target) <= 2) return true
		}
		return false
	}

	objective(hex) {
		if (!VICTORY_POINTS.includes(labelOf(hex))) {
			return this.enemies.some(p => p && sameHex(p, hex))
		}
		return true
	}

	objectiveChoices() {
		return mapHexes().filter(h => this.objective(h))
	}

	unitsAt(hex, side) {
		return this.state.pieces.filter(p => {
			const unit = this.unit(p)
			return unit && sameHex(p, hex) && unit.side === side && this.combat(p)
		}).length
	}

	overstacked(piece) {
		const unit = this.unit(piece)
		return !!unit && this.unitsAt(piece, unit.side) > 2
	}

	defenders(hex) {
		return this.enemies.filter(p => this.state.pieces.includes(p) && sameHex(p, hex) && this.combat(p))
	}

	// ------------------------------------------------------------------
	// Supports
	// ------------------------------------------------------------------

	supports(piece) {
		const formation = this.command(piece)
		if (!formation) return []
		if (ensureArray(this.state, "droppedSupport").includes(piece.unit)) return []
		if (ensureArray(this.state, "temporaryDroppedSupport").includes(piece.unit)) return []
		const unit = this.unit(piece)
		if (!unit || !D.canUseArmorSupport(unit, this.face(piece)) || !supportTerrain(piece)) return []
		const status = this.status(formation)
		const result = []
		for (const key of status.support || []) {
			const support = D.unit(key)
			if (support && S.deployed(this.state, status, key))
				result.push({ unit: support, state: status, face: D.face(support, D.supportDisplayFace(support)) })
		}
		return result
	}

	effectiveArmor(piece) {
		const face = this.face(piece)
		if (!face || face.armor <= 0) return this.supports(piece).some(s => s.face.armor > 0)
		return true
	}

	endScreenAfterEngagement(piece) {
		if (!piece) return
		const index = ensureArray(this.state, "screening").indexOf(piece.unit)
		if (index < 0) return
		this.state.screening.splice(index, 1)
		S.log(this.state, this.unit(piece).display + " 因交火结果解除警戒")
	}

	recordSupportTerrain(piece, hex) {
		const unit = this.unit(piece)
		if (!unit || !D.canUseArmorSupport(unit, this.face(piece)) || supportTerrain(hex)) return
		if (ensureArray(this.state, "droppedSupport").includes(piece.unit)) return
		const formation = this.command(piece)
		if (!formation) return
		const status = this.status(formation)
		if ((status.support || []).some(key => S.deployed(this.state, status, key)))
			ensureArray(this.state, "droppedSupport").push(piece.unit)
	}

	refreshSupportLoss(cleanup) {
		return refreshSupportLoss(this.state, cleanup)
	}

	// ------------------------------------------------------------------
	// Movement
	// ------------------------------------------------------------------

	hasRoad(hex) {
		return H.neighbors(hex).some(n => {
			const roads = D.roadTypes(hex, n) || []
			return roads.some(x => x !== "铁路")
		})
	}

	reachable(piece) {
		const found = {}
		if (!piece) return found
		if (!this.canSelect(piece) || action(this.state, piece).stopped
			|| (this.failed && this.unit(piece).kind !== "保障队"))
			return found
		const unit = this.unit(piece)
		if (unit.kind === "保障队") {
			const hq = this.rules.hq(this.formation)
			if (hq) {
				for (const h of mapHexes()) {
					if (sameHex(h, piece)) continue
					if (this.rules.canSupply(this.formation, hq, h, false))
						found[labelOf(h)] = { hex: h, previous: null, cost: 0, stop: true, mandatory: false, finished: false, armorStop: false, hardStop: false, occupied: false }
				}
			}
			return found
		}
		const face = this.face(piece)
		if (!face || face.move === 0) return found
		this.controlZones()
		const actionState = action(this.state, piece)
		const movement = FieldRules.movement(face)
		const left = this.movementLeft(piece)
		if (left === 0 && actionState.movementStarted) return found
		const blocked = movement === "战术" ? this.hostileArmor : this.hostileControl
		const hqUnit = unit.kind === "指挥所"
		const start = {
			hex: { q: piece.q, r: piece.r },
			previous: null,
			cost: 0,
			stop: false,
			mandatory: false,
			finished: false,
			armorStop: false,
			hardStop: false,
			occupied: false,
		}
		const queue = [start]
		const visited = new Set()
		while (queue.length) {
			queue.sort((a, b) => a.cost - b.cost || Number(a.stop) - Number(b.stop))
			const current = queue.shift()
			const currentKey = keyOf(current.hex)
			if (visited.has(currentKey)) continue
			visited.add(currentKey)
			if (!sameHex(current.hex, piece) && (!hqUnit || this.hasRoad(current.hex)))
				found[labelOf(current.hex)] = current
			if (current.stop || current.occupied) continue
			for (const next of H.neighbors(current.hex)) {
				const nextKey = keyOf(next)
				if (visited.has(nextKey)) continue
				const occupants = this.enemies.filter(x => this.state.pieces.includes(x) && sameHex(x, next))
				if ((occupants.length > 0 && !this.canDisplace(piece, occupants))
					|| (blocked.has(currentKey) && blocked.has(nextKey))
					|| (hqUnit && (this.engagementZone.has(nextKey)
						|| (this.hostileControl.has(nextKey)
							&& !this.state.pieces.some(x => {
								const u = this.unit(x)
								return sameHex(x, next) && u && u.side === (this.formation ? this.formation.side : null)
							}))))
					|| (VICTORY_POINTS.includes(labelOf(next))
						&& !ensureArray(this.state, "activationTargets").includes(labelOf(next))
						&& this.state.control && this.state.control[labelOf(next)] != null
						&& this.state.control[labelOf(next)] !== (this.formation ? this.formation.side : null)))
					continue
				const traffic = ensureArray(this.state, "trafficHexes").includes(labelOf(next))
				if (traffic && this.unitsAt(next, this.formation ? this.formation.side : null) >= 2) continue
				const step = terrainCost(current.hex, next, movement, left - current.cost)
				if (step.cost < 0 || (this.screenZone.has(nextKey) && face.armorType === "无备")) continue
				if (this.screenZone.has(nextKey) && face.faceMark === "M") step.cost += 4
				const mandatory = movement === "战术" && face.armor > 0 && this.mandatory.has(nextKey)
				if (mandatory && this.screened(piece)) continue
				const finished = (mandatory && face.armorType === "轻型")
					|| (this.screened(piece) && this.hostileArmor.has(nextKey))
				let total = current.cost + step.cost
				let stop = step.stop
				if (total > left) {
					if (current.cost !== 0 || actionState.movementStarted || (stop && step.cost >= 16)) continue
					total = left
					stop = true
				}
				const armorStop = movement === "战术" && this.hostileArmor.has(nextKey)
				const hardStop = total >= left || stop || finished || traffic
					|| (movement !== "战术" && (blocked.has(nextKey)
						|| (movement === "卡车" && this.engagementZone.has(nextKey))))
				queue.push({
					hex: { q: next.q, r: next.r },
					previous: current,
					cost: total,
					stop: hardStop || armorStop,
					mandatory: mandatory && !finished,
					finished,
					armorStop,
					hardStop,
					occupied: occupants.length > 0,
				})
			}
		}
		if (hqUnit) {
			const trains = this.rules.trains(this.formation)
			if (trains) {
				const keys = Object.keys(found).filter(label => {
					const hex = H.fromLabel(label)
					return hex && this.rules.canSupply(this.formation, hex, trains, false)
				})
				if (keys.length > 0) {
					const subset = {}
					for (const key of keys) subset[key] = found[key]
					return subset
				}
			}
		}
		return found
	}

	move(piece, hex, choose) {
		const target = hexFrom(hex)
		if (!piece || !target) return false
		const chooser = normalizeChooser(choose)
		const destinations = this.reachable(piece)
		const step = destinations[labelOf(target)]
		if (!step) return false
		if (step.occupied && !this.displace(piece, target, true, chooser)) return false
		const unitState = this.begin(piece)
		unitState.movementStarted = true
		unitState.spent = (unitState.spent || 0) + step.cost
		unitState.stopped = step.stop
		unitState.blockingEngagement = step.mandatory
		unitState.armorStop = step.armorStop
		unitState.hardStop = step.hardStop
		unitState.triedBlockingEngagement = false
		unitState.lastShot = null
		const unit = this.unit(piece)
		for (let previous = step.previous; previous; previous = previous.previous) {
			noteEntryControl(this.state, unit.side, previous.hex)
			if (previous.previous) {
				this.recordSupportTerrain(piece, previous.hex)
				if (unit.kind !== "保障队")
					A.markCoordination(this.state, this.rules, this.formation, piece, previous.hex)
			}
		}
		this.moveOnMap(piece, target)
		if (unit.kind === "指挥所" || unit.kind === "保障队") {
			const status = this.status(this.formation)
			if (status) {
				status.routePending = true
				status.routeDeferred = unit.kind === "指挥所"
				status.supplyRoute = []
				if (status.routeDeferred) {
					status.prepared = false
				} else {
					piece.face = 1
					this.state.activationTrainsMoved = true
				}
			}
		}
		if (step.finished) this.finish(piece)
		A.markCoordination(this.state, this.rules, this.formation)
		S.log(this.state, unit.display + " 移动至 " + labelOf(target) + (step.stop ? " · 移动停止" : ""))
		return true
	}

	canDisplace(piece, occupants) {
		const face = this.face(piece)
		if (!piece || !this.combat(piece) || !face || face.armorType === "无备" || this.screened(piece)) return false
		return occupants.every(x => {
			if (!this.combat(x)) return ensureArray(this.state, "spottingUnits").includes(piece.unit)
			return this.screened(x) && face.faceMark === "D" && face.moveType === "徒步"
				&& this.canForceScreenRetreat(x)
		})
	}

	canForceScreenRetreat(screen) {
		if (this.exitEdges(screen).length > 0) return true
		const formation = this.command(screen) || firstHqFormation(this.unit(screen).side)
		if (!formation) return false
		return new Tactics(this.state, formation).combatRetreatLandings([screen], screen, null, null).length > 0
	}

	moveOnMap(piece, hex) {
		this.recordSupportTerrain(piece, hex)
		piece.q = hex.q
		piece.r = hex.r
		noteEntryControl(this.state, this.unit(piece).side, hex)
		require("./phase.js").VictoryFlow.NoteOccupation(this.state, hex, this.unit(piece).side)
		clearStackedScreens(this.state, hex)
	}

	displace(piece, hex, allowScreen, chooser) {
		const target = hexFrom(hex)
		const occupants = this.enemies.filter(x => this.state.pieces.includes(x) && sameHex(x, target))
		if (occupants.length === 0) return true
		if (!this.canDisplace(piece, occupants) || (!allowScreen && occupants.some(x => this.combat(x))))
			return false
		const defendingFormation = D.formationsOfSide(oppositeSide(this.side) || "").find(f => f.hasHq)
		if (!defendingFormation) return false
		const defending = new Tactics(this.state, defendingFormation)
		defending.controlZones()
		const field = defending.rules
		const destinations = new Map()
		const ordered = occupants
			.filter(x => !this.combat(x))
			.sort((a, b) => {
				const ka = this.unit(a).kind === "指挥所" ? 0 : 1
				const kb = this.unit(b).kind === "指挥所" ? 0 : 1
				return ka - kb
			})
		for (const item of ordered) {
			const formation = this.command(item)
			const hq = field.hq(formation)
			const itemUnit = this.unit(item)
			if (itemUnit.kind === "指挥所") {
				const choices = defending.hqRetreatHexes(item, false)
					.sort((a, b) => H.distance(b, piece) - H.distance(a, piece))
					.map(h => ({ hex: h, edge: null, controlLosses: 0, commandCounter: item, headquarters: null }))
				const selected = this.pickRetreat([item], choices, chooser)
				if (!selected) return false
				destinations.set(item, selected.hex)
				continue
			}
			const route = field.currentSupply(formation)
			const fallback = mapHexes().filter(h => D.markList(h).includes(formation.side + "补给源")
				&& MAP_EDGES.some(edge => FieldRules.atEdge(h, edge)))
			let hqHex = null
			if (hq) hqHex = destinations.has(hq) ? destinations.get(hq) : { q: hq.q, r: hq.r }
			const allowed = h => hqHex != null && !sameHex(h, target)
				&& field.canSupply(formation, hqHex, h, false)
			let legal = route ? route.tail.slice(10).filter(allowed) : []
			if (!legal.length) legal = fallback.filter(allowed)
			const selected = this.pickRetreat([item], legal.map(h => ({
				hex: h,
				edge: null,
				controlLosses: 0,
				commandCounter: item,
				headquarters: hqHex,
			})), chooser)
			destinations.set(item, selected ? selected.hex : null)
		}
		this.retreatStack(occupants.filter(x => this.combat(x)), target, { q: piece.q, r: piece.r }, null, chooser)
		for (const [item, destination] of destinations) {
			const formation = this.command(item)
			const itemUnit = this.unit(item)
			if (itemUnit.kind === "指挥所") {
				defending.relocateHq(item, destination, false)
				continue
			}
			const status = this.status(formation)
			if (!status) continue
			item.face = 1
			status.routePending = true
			status.routeDeferred = false
			status.supplyRoute = []
			if (destination == null) {
				this.state.pieces = this.state.pieces.filter(p => p !== item)
				status.offMapTrains = item
			} else {
				this.moveOnMap(item, destination)
			}
			S.log(this.state, itemUnit.display + " 被迫溃退" + (destination == null ? "离图" : ("至 " + labelOf(destination))))
		}
		return true
	}
}

function classicArtyAvailable(state, capacity) {
	let value = capacity
	if (state.commandResult === "部分通过") value = Math.floor(value / 2)
	else if (state.commandResult !== "完全通过") return 0
	return Math.max(0, value - (state.activationArtySpent || 0))
}

// C#-style static entry points on the exported class.
Tactics.Action = action
Tactics.IsPrepared = isPrepared
Tactics.CanUsePreparedDefense = canUsePreparedDefense
Tactics.SupportTerrain = supportTerrain
Tactics.InScreenRange = inScreenRange
Tactics.ClearStackedScreens = clearStackedScreens
Tactics.RefreshSupportLoss = refreshSupportLoss
Tactics.Movement = FieldRules.movement
Tactics.CanAttack = Tactics.canAttack
Tactics.CanFire = Tactics.canFire

function contextTactics(state, piece) {
	return new Tactics(state, contextFormation(state, piece))
}

// ---------------------------------------------------------------------------
// Module-level API (thin wrappers over Tactics where a context is required)
// ---------------------------------------------------------------------------

function preview(state, order) {
	const normalized = normalizeOrder(state, order)
	if (!normalized) return emptyPreview()
	const piece = normalized.actor || normalized.defender || normalized.observer
	return contextTactics(state, piece).preview(normalized)
}

function resolve(state, order, choose) {
	const normalized = normalizeOrder(state, order)
	if (!normalized) return false
	const piece = normalized.actor || normalized.defender || normalized.observer
	return contextTactics(state, piece).resolve(normalized, choose)
}

function canSelect(state, piece) {
	return contextTactics(state, piece).canSelect(piece)
}

function begin(state, piece) {
	return beginAction(state, piece)
}

function stopMovement(state, piece) {
	return contextTactics(state, piece).stopMovement(piece)
}

function finish(state, piece) {
	return finishAction(state, piece)
}

function flip(state, piece) {
	return contextTactics(state, piece).flip(piece)
}

function screen(state, piece) {
	return contextTactics(state, piece).screen(piece)
}

function canScreen(state, piece) {
	return contextTactics(state, piece).canScreen(piece)
}

function reachable(state, piece) {
	return contextTactics(state, piece).reachable(piece)
}

function move(state, piece, hex, choose) {
	return contextTactics(state, piece).move(piece, hex, choose)
}

function canVoluntarilyRetreat(state, piece) {
	return contextTactics(state, piece).canVoluntarilyRetreat(piece)
}

function voluntaryRetreatHexes(state, piece) {
	return contextTactics(state, piece).voluntaryRetreatHexes(piece)
}

function voluntaryRetreat(state, piece, hex) {
	return contextTactics(state, piece).voluntaryRetreat(piece, hex)
}

function voluntaryExits(state, piece) {
	return contextTactics(state, piece).voluntaryExits(piece)
}

function voluntaryExit(state, piece, edge) {
	return contextTactics(state, piece).voluntaryExit(piece, edge)
}

function hqRetreatHexes(state, piece, voluntary) {
	return contextTactics(state, piece).hqRetreatHexes(piece, voluntary)
}

function canOrder(state, piece, kind) {
	return contextTactics(state, piece).canOrder(piece, kind)
}

function targets(state, piece, kind) {
	return contextTactics(state, piece).targets(piece, kind)
}

function observers(state, target, piece) {
	return contextTactics(state, piece || null).observers(hexFrom(target))
}

function assists(state, attacker, target) {
	return contextTactics(state, attacker).assists(attacker, hexFrom(target))
}

function targetUnits(state, actor, target, kind) {
	return contextTactics(state, actor || target).targetUnits(actor, hexFrom(target), kind)
}

function barrageAssets(state, order, allowCharlie) {
	const normalized = normalizeOrder(state, order)
	if (!normalized) return []
	return contextTactics(state, normalized.actor || normalized.observer).barrageAssets(normalized, allowCharlie)
}

function barrageDamage(state, order) {
	const normalized = normalizeOrder(state, order)
	if (!normalized) return []
	return contextTactics(state, normalized.actor || normalized.observer).barrageDamage(normalized)
}

function assetPoints(state, piece, asset) {
	return contextTactics(state, piece).assetPoints(asset)
}

function maxDestruction(state, order) {
	const normalized = normalizeOrder(state, order)
	if (!normalized) return 0
	return contextTactics(state, normalized.actor || normalized.observer).maxDestruction(normalized)
}

function combatRetreatLandings(state, piece, stack, origin, threat, refuge) {
	const formation = refuge || S.commandOf(state, unitOf(piece))
	return new Tactics(state, formation).combatRetreatLandings(stack || [piece], hexFrom(origin) || piece, hexFrom(threat), refuge || null)
}

function actionOf(state, piece, create) {
	return action(state, piece, create)
}

function supportTerrainOf(hex) {
	return supportTerrain(hex)
}

function inScreenRangeOf(from, to) {
	return inScreenRange(from, to)
}

function terrainCostOf(from, to, movement, remaining) {
	return terrainCost(hexFrom(from), hexFrom(to), movement, remaining)
}

function isPreparedOf(state, formation) {
	return isPrepared(state, formation)
}

function canUsePreparedDefenseOf(state, piece) {
	return canUsePreparedDefense(state, piece)
}

function refreshSupportLossOf(state, cleanup) {
	return refreshSupportLoss(state, cleanup)
}

function clearStackedScreensOf(state, hex) {
	return clearStackedScreens(state, hexFrom(hex))
}

// C# Tactics.RefreshScreenEligibility: a screening marker is only valid for a
// combat/recon move-face unit with effective armor (native or support armor).
function refreshScreenEligibility(state) {
	if (!state || !state.screening || !state.screening.length) return
	const keep = []
	for (const key of state.screening) {
		const piece = state.pieces.find(p => p.unit === key)
		const unit = D.unit(key)
		const face = piece ? D.face(unit, piece.face) : null
		if (!piece || !unit || unit.kind !== "战斗单位"
			|| !face || face.strengthType !== "侦察" || face.faceMark !== "M") {
			continue
		}
		if (face.armor <= 0) {
			const formation = S.commandOf(state, unit)
			if (!formation || !new Tactics(state, formation).effectiveArmor(piece)) continue
		}
		keep.push(key)
	}
	state.screening = keep
}

module.exports = {
	Tactics,
	// required API
	refreshSupportLoss: refreshSupportLossOf,
	refreshScreenEligibility,
	supportTerrain: supportTerrainOf,
	inScreenRange: inScreenRangeOf,
	action: actionOf,
	canSelect,
	begin,
	stopMovement,
	finish,
	movementLeft,
	flip,
	screen,
	canScreen,
	reachable,
	move,
	preview,
	resolve,
	voluntaryRetreatHexes,
	voluntaryRetreat,
	canVoluntarilyRetreat,
	hqRetreatHexes,
	canUsePreparedDefense: canUsePreparedDefenseOf,
	isPrepared: isPreparedOf,
	// additional rule-engine helpers
	canOrder,
	targets,
	observers,
	assists,
	targetUnits,
	barrageAssets,
	barrageDamage,
	assetPoints,
	maxDestruction,
	combatRetreatLandings,
	voluntaryExits,
	voluntaryExit,
	terrainCost: terrainCostOf,
	clearStackedScreens: clearStackedScreensOf,
	movementFace: FieldRules.movement,
	MAP_EDGES,
	VICTORY_POINTS,
}
