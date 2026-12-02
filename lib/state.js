"use strict"

const D = require('./data.js')

const SIDES = ["Axis", "Allied"]
const SIDE_CN = { Axis: "轴心", Allied: "苏军" }
const OPPOSITE = { Axis: "Allied", Allied: "Axis" }

const WEATHER = {
	晴: { name: "晴", en: "GOOD", visibility: 4, traffic: "良好" },
	雨雪: { name: "雨雪", en: "RAIN/SNOW", visibility: 2, traffic: "差" },
}

function weatherByRoll(die) {
	return die > 3 ? WEATHER.晴 : WEATHER.雨雪
}

function weatherByName(name) {
	if (!name) return null
	if (name.includes("雨雪")) return WEATHER.雨雪
	if (name.includes("雨")) return WEATHER.雨雪
	if (name.includes("晴")) return WEATHER.晴
	return null
}

function airFor(weather, die, axis) {
	const good = weather.name === "晴"
	const allied = good ? [0, 0, 1, 2, 2, 3] : [0, 0, 0, 1, 1, 2]
	const axisTable = good ? [1, 1, 2, 3, 3, 4] : [0, 1, 1, 1, 2, 2]
	return { points: (axis ? axisTable : allied)[die - 1] || 0 }
}

function hashSeed(seed) {
	if (typeof seed === "number" && Number.isFinite(seed))
		return (seed >>> 0) || 1
	const text = String(seed || "bcs-chir")
	let h = 2166136261
	for (let i = 0; i < text.length; i++)
		h = Math.imul(h ^ text.charCodeAt(i), 16777619)
	return (h >>> 0) || 1
}

// mulberry32 with state stored in state.rng for replay determinism
function nextInt(state, min, max) {
	let s = (state.rng >>> 0) + 0x6D2B79F5
	state.rng = s >>> 0
	let t = s
	t = Math.imul(t ^ (t >>> 15), t | 1)
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
	const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296
	return min + Math.floor(r * (max - min))
}

function die(state) {
	return nextInt(state, 1, 7)
}

function log(state, text) {
	if (!state.log) state.log = []
	state.log.push(text)
	while (state.log.length > 120) state.log.shift()
}

function ensureFormation(status) {
	if (!status.support) status.support = []
	if (!status.arty) status.arty = []
	if (!status.attached) status.attached = []
	if (!status.hold) status.hold = {}
	if (!status.holdSteps) status.holdSteps = {}
	if (!status.replGiven) status.replGiven = []
	if (!status.artyReleased) status.artyReleased = []
	if (!status.supportTouched) status.supportTouched = []
	if (!status.supplyRoute) status.supplyRoute = []
	if (status.destroyedByLosses == null) status.destroyedByLosses = false
	if (status.keepingCommandForArrival == null) status.keepingCommandForArrival = false
	return status
}

function newFormationState(key) {
	return ensureFormation({
		key,
		fatigue: 0,
		ammo: 0,
		ammoInit: false,
		prepared: false,
		coordinated: false,
		closed: false,
		extraArty: 0,
		support: [],
		arty: [],
		attached: [],
		supportInit: false,
		hadDeployedSupport: null,
		hold: {},
		holdSteps: {},
		extraArtyReleased: 0,
		replGiven: [],
		artyReleased: [],
		supportTouched: [],
		supplyRoute: [],
		lastSupplySource: null,
		routePending: false,
		routeDeferred: false,
		supplyBlocked: 0,
		offMapTrains: null,
		forcedSecond: false,
		destroyedByLosses: false,
		keepingCommandForArrival: false,
		removedHeadquarters: null,
		removedTrains: null,
	})
}

function formationState(state, formationOrKey) {
	const key = typeof formationOrKey === "string" ? formationOrKey : formationOrKey.side + "|" + formationOrKey.id
	if (!state.formations) state.formations = []
	let status = state.formations.find(s => s.key === key)
	if (!status) {
		status = newFormationState(key)
		state.formations.push(status)
	}
	ensureFormation(status)
	const f = typeof formationOrKey === "string" ? D.formation(key) : formationOrKey
	if (f && !status.ammoInit) {
		status.ammo = f.arty
		status.ammoInit = true
	}
	if (f && !status.supportInit) {
		for (const key2 of D.defaultSupport(f))
			if (!status.support.includes(key2)) status.support.push(key2)
		status.supportInit = true
	}
	return status
}

function isDone(state, key) {
	return !!(state.done && state.done.includes(key))
}

function deployed(state, status, key) {
	if (status && status.destroyedByLosses) return false
	if (state.destroyed && state.destroyed.includes(key)) return false
	if (state.pieces && state.pieces.some(p => p.unit === key)) return true
	return !!(status && status.hold && status.hold[key])
}

function commandOf(state, unitDef) {
	if (!unitDef) return null
	if (unitDef.formation !== "独立")
		return D.formation(unitDef.side + "|" + unitDef.formation)
	if (!state.formations) return null
	const status = state.formations.find(f => f.attached && f.attached.includes(unitDef.key))
	return status ? D.formation(status.key) : null
}

function pieceOf(state, unitKey) {
	return state.pieces.find(p => p.unit === unitKey) || null
}

function piecesAt(state, hex) {
	return state.pieces.filter(p => p.q === hex.q && p.r === hex.r)
}

function unitDefOf(piece) {
	return piece ? D.unit(piece.unit) : null
}

function faceOf(piece, unitDef) {
	if (!unitDef) return null
	return D.face(unitDef, piece ? piece.face : 0)
}

function stepCurrent(piece, unitDef) {
	if (!piece || !unitDef) return 0
	const max = unitDef.maxSteps || 0
	if (max <= 0) return 0
	return piece.steps > 0 ? Math.min(piece.steps, max) : max
}

function stepEnsure(piece, unitDef) {
	if (piece && unitDef && unitDef.maxSteps > 0 && piece.steps <= 0)
		piece.steps = unitDef.maxSteps
}

function stepChange(state, piece, unitDef, delta) {
	if (!state || !piece || !unitDef) return
	stepEnsure(piece, unitDef)
	const max = unitDef.maxSteps || 0
	if (max <= 0) return
	const before = stepCurrent(piece, unitDef)
	piece.steps = Math.max(0, Math.min(max, before + delta))
	const after = piece.steps
	if (after < before && !state.destroyed.includes(unitDef.key))
		require('./step-loss.js').record(state, unitDef, before - after)
	if (after <= 0) {
		state.pieces = state.pieces.filter(p => p !== piece)
		state.screening = state.screening.filter(k => k !== piece.unit)
		if (state.actingUnit === piece.unit) state.actingUnit = null
		if (!state.destroyed.includes(unitDef.key)) state.destroyed.push(unitDef.key)
		require('./chir-returns.js').schedule(state, unitDef)
		log(state, "兵力耗尽，进入阵亡池：" + unitDef.display)
	} else if (after !== before) {
		log(state, (after < before ? "损失 " : "恢复 ") + Math.abs(after - before) + " 兵力：" + unitDef.display + "（" + after + " / " + max + "）")
	}
}

function newPiece(unitKey, face, hex, steps) {
	return {
		unit: unitKey,
		face: face || 0,
		q: hex.q,
		r: hex.r,
		steps: steps || 0,
		entryHex: null,
		entryTurn: 0,
		reinforcementGrace: false,
	}
}

function fatigueText(fatigue) {
	if (fatigue < 0) return "F"
	if (fatigue > 4) return "4"
	return String(fatigue)
}

function opposite(side) {
	return OPPOSITE[side]
}

function newState(seed) {
	const state = {
		format: 1,
		seed: String(seed == null ? "" : seed),
		rng: hashSeed(seed),
		turn: 1,
		weather: "雾",
		weatherRoll: 0,
		airRoll: 0,
		airTotal: 0,
		airUsed: 0,
		axisAir: 0,
		axisAirUsed: 0,
		atReturns: {},
		scenario: "5.1",
		cols: 31,
		bazooka: false,
		bazookaUsed: false,
		replArmAxis: 0,
		replInfAxis: 0,
		replArmAllied: 0,
		replInfAllied: 0,
		replAxis: 0,
		replAllied: 0,
		firstSide: "Axis",
		activeSide: "Axis",
		active: "Axis",
		historicalWeather: false,
		finished: false,
		done: [],
		log: [],
		destroyed: [],
		phase: "增援",
		phaseSide: "Axis",
		replDoneAxis: false,
		replDoneAllied: false,
		assignDoneAxis: false,
		assignDoneAllied: false,
		freeExtraArtyAxis: 0,
		freeExtraArtyAllied: 0,
		reinforcementStep: "宣布",
		reinforcementFirst: "Axis",
		activeFormation: null,
		commandResult: null,
		activationNumber: 0,
		activationCombat: 0,
		activationObjective: false,
		activationTrainsMoved: false,
		activationHqRetreated: false,
		activationFlipped: [],
		activationTargets: [],
		objectivesChosen: false,
		tacticalStateInitialized: false,
		actingUnit: null,
		activationArtySpent: 0,
		unitActions: {},
		trafficHexes: [],
		attackedHexes: [],
		barragedHexes: [],
		droppedSupport: [],
		temporaryDroppedSupport: [],
		spottingUnits: [],
		entryAttackUnit: null,
		entryAttackHex: null,
		freePlacement: false,
		freeRemoved: {},
		brigadeTurns: {},
		arrivalSteps: {},
		enteredReinforcements: [],
		readyHqArrivals: [],
		hqReadinessTurn: 0,
		missedReinforcements: [],
		rebuiltSteps: {},
		independentReleased: [],
		independentWaiting: {},
		retreating: [],
		retreatReady: {},
		retreatEdges: {},
		entryControl: {},
		screening: [],
		ccb6Reserve: [],
		ccb6Status: 0,
		control: {},
		undo: [],
		losses: [],
		lossHistoryFrom: 0,
		pieces: [],
		formations: [],
		pending: null,
	}
	return state
}

function setupFromData(state) {
	const scenario = D.scenarioData(state.scenario)
	const setup = scenario.setup
	state.firstSide = scenario.firstSide || "Axis"
	state.activeSide = state.firstSide
	state.active = state.firstSide
	state.cols = D.colsFor(state.scenario)
	for (const piece of setup.pieces) {
		state.pieces.push({
			unit: piece.unit,
			face: piece.face || 0,
			q: piece.q,
			r: piece.r,
			steps: piece.steps || 0,
			entryHex: null,
			entryTurn: 0,
			reinforcementGrace: false,
		})
	}
	for (const fs of setup.formations) {
		const status = newFormationState(fs.key)
		status.fatigue = fs.fatigue || 0
		status.ammo = 0
		status.ammoInit = true
		status.prepared = !!fs.prepared
		status.coordinated = !!fs.coordinated
		status.extraArty = fs.extraArty || 0
		status.support = (fs.support || []).slice()
		status.hold = { ...(fs.hold || {}) }
		status.attached = (fs.attached || []).slice()
		state.formations.push(status)
	}
	state.destroyed = (setup.destroyed || []).slice()
	beginTurn(state, true)
	seedVictoryControl(state)
	log(state, ">剧本 " + state.scenario + " 开局")
}

function seedVictoryControl(state) {
	for (const hex of ["9.22", "10.21", "10.11", "27.11", "30.13", "2.17", "24.05", "22.04", "8.06"]) {
		if (!state.control[hex])
			state.control[hex] = (state.scenario === "5.3" && hex === "2.17") ? "Allied" : "Axis"
	}
}

function resetTurn(state) {
	state.replArmAxis = 0
	state.replInfAxis = 0
	state.replAxis = 0
	state.replArmAllied = 0
	state.replInfAllied = 0
	state.replAllied = 0
	state.done = []
	for (const status of state.formations || []) {
		ensureFormation(status)
		status.closed = false
		status.forcedSecond = false
		status.replGiven = []
		status.artyReleased = []
		status.extraArtyReleased = 0
		status.supportTouched = []
	}
	state.replDoneAxis = false
	state.replDoneAllied = false
	state.assignDoneAxis = false
	state.assignDoneAllied = false
	state.phaseSide = state.firstSide
	state.active = state.firstSide
	state.phase = "增援"
	state.reinforcementFirst = state.firstSide
	state.reinforcementStep = "补员"
	state.activeFormation = null
	state.commandResult = null
	state.activationNumber = 0
	state.independentReleased = []
	state.readyHqArrivals = []
	state.pending = null
}

function beginTurn(state, silent) {
	const day = D.turnDay(state.turn, state.scenario)
	const preset = day ? weatherByName(day.weather) : null
	const historical = day ? weatherByName(day.historical) : null
	let weather
	let source
	if (preset) {
		weather = preset
		source = "剧本预设"
	} else if (state.historicalWeather && historical) {
		weather = historical
		source = "历史天气"
	} else {
		const roll = die(state)
		state.weatherRoll = roll
		weather = weatherByRoll(roll)
		source = "掷骰 " + roll
	}
	if (preset || (state.historicalWeather && historical))
		state.weatherRoll = 0
	state.weather = weather.name
	const airRoll = die(state)
	const axisAirRoll = die(state)
	const air = airFor(weather, airRoll, false)
	const axisAir = airFor(weather, axisAirRoll, true)
	state.airRoll = airRoll
	state.airTotal = air.points
	state.airUsed = 0
	state.axisAir = axisAir.points
	state.axisAirUsed = 0
	state.bazooka = false
	state.bazookaUsed = false
	resetTurn(state)
	log(state, ".h1 第 " + state.turn + " 回合 · " + (day ? cnDate(day.date) : ""))
	log(state, ">天气 " + weather.name + "（" + source + "）· 能见度 " + weather.visibility + " 格 · 交通" + weather.traffic)
	log(state, ">空军点数 苏军 " + air.points + "，轴心 " + axisAir.points)
	const arrivals = D.reinforcementsForAll(state.scenario).filter(row => row.turn === state.turn)
	for (const side of ["Axis", "Allied"]) {
		const list = arrivals.filter(row => row.side === side)
			.map(row => { const unit = D.unit(row.unit); return unit ? unit.display : row.unit })
		if (list.length) log(state, (side === "Axis" ? "轴心" : "苏军") + "增援 " + list.length + " 个：" + list.join("、"))
	}
	if (day && day.note) log(state, "!事件：" + day.note)
	if (!silent) log(state, ".h2 增援阶段")
}

function cnDate(text) {
	const parts = String(text || "").split("-")
	if (parts.length !== 2) return String(text || "")
	return parts[0] + "月" + String(parts[1]).padStart(2, "0") + "日"
}

function determineFirst(state) {
	const day = D.turnDay(state.turn, state.scenario)
	if (day && day.first) {
		state.firstSide = day.first
		log(state, ">先手 " + SIDE_CN[state.firstSide] + "（剧本指定）")
	} else {
		let axis, allied
		do {
			axis = die(state) + die(state)
			allied = die(state) + die(state)
		} while (axis === allied)
		state.firstSide = axis > allied ? "Axis" : "Allied"
		log(state, ">先手骰：轴心 " + axis + "，苏军 " + allied)
	}
	state.activeSide = state.firstSide
}

function rollReplacements(state) {
	let axisArm = 0, axisInf = 0, alliedArm = 0, alliedInf = 0
	let text
	if (state.turn <= 1) {
		text = "首回合无补员点数"
	} else {
		const axisDie = die(state)
		const alliedDie = die(state)
		axisArm = D.replacementValues("Axis", "装甲", axisDie)
		axisInf = D.replacementValues("Axis", "非装甲", axisDie)
		alliedArm = D.replacementValues("Allied", "装甲", alliedDie)
		alliedInf = D.replacementValues("Allied", "非装甲", alliedDie)
		text = "苏军掷 " + alliedDie + " → 装甲 " + alliedArm + " 点、非装甲 " + alliedInf + " 点；轴心掷 " + axisDie + " → 装甲 " + axisArm + " 点、非装甲 " + axisInf + " 点"
	}
	state.replArmAxis = axisArm
	state.replInfAxis = axisInf
	state.replArmAllied = alliedArm
	state.replInfAllied = alliedInf
	state.replAxis = axisArm + axisInf
	state.replAllied = alliedArm + alliedInf
	log(state, ">补员 " + text)
}

function normalize(state) {
	if (!state.turn || state.turn < 1) state.turn = 1
	for (const key of ["done", "log", "destroyed", "activationFlipped", "activationTargets", "trafficHexes", "attackedHexes", "barragedHexes", "droppedSupport", "temporaryDroppedSupport", "spottingUnits", "enteredReinforcements", "readyHqArrivals", "missedReinforcements", "independentReleased", "screening", "ccb6Reserve", "retreating"]) {
		if (!Array.isArray(state[key])) state[key] = []
	}
	for (const key of ["brigadeTurns", "arrivalSteps", "rebuiltSteps", "independentWaiting", "retreatReady", "retreatEdges", "entryControl", "control", "unitActions", "freeRemoved"]) {
		if (!state[key] || typeof state[key] !== "object" || Array.isArray(state[key])) state[key] = {}
	}
	if (!state.formations) state.formations = []
	for (const status of state.formations) ensureFormation(status)
	if (!Array.isArray(state.undo)) state.undo = []
	if (!Array.isArray(state.losses)) {
		state.losses = []
		if (state.lossHistoryFrom == null) state.lossHistoryFrom = Math.max(1, state.turn || 1)
	}
	if (state.lossHistoryFrom == null) state.lossHistoryFrom = 0
	if (!state.scenario) state.scenario = "5.1"
	if (!state.cols) state.cols = D.colsFor(state.scenario)
	if (!state.atReturns || typeof state.atReturns !== "object") state.atReturns = {}
	if (state.axisAir == null) state.axisAir = 0
	if (state.axisAirUsed == null) state.axisAirUsed = 0
	if (!state.weather) state.weather = "雾"
	if (!state.firstSide) state.firstSide = "Axis"
	if (!state.activeSide) state.activeSide = state.firstSide
	if (!state.phaseSide) state.phaseSide = state.firstSide
	if (!state.reinforcementFirst) state.reinforcementFirst = state.firstSide
	if (!state.reinforcementStep) state.reinforcementStep = "补员"
	if (!state.phase) state.phase = "增援"
	return state
}

module.exports = {
	SIDES, SIDE_CN, OPPOSITE, WEATHER,
	weatherByRoll, weatherByName, airFor,
	nextInt, die, log, hashSeed,
	newState, newFormationState, ensureFormation, formationState,
	isDone, deployed, commandOf, pieceOf, piecesAt, unitDefOf, faceOf,
	stepCurrent, stepEnsure, stepChange, newPiece,
	fatigueText, opposite,
	setupFromData, seedVictoryControl,
	resetTurn, beginTurn, determineFirst, rollReplacements, cnDate, normalize,
}
