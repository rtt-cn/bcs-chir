"use strict"

const D = require("./lib/data.js")
const H = require("./lib/hex.js")
const S = require("./lib/state.js")
const A = require("./lib/activation.js")
const P = require("./lib/phase.js")
const L = require("./lib/logistics.js")
const T = require("./lib/tactics.js")
const DEST = require("./lib/destruction.js")
const { FieldRules } = require("./lib/field.js")

const MAP = require("./map.js")

// 当前正在执行的动作名/玩家，供 commit 判断哪些动作会关闭“疲劳恢复”窗口。
let currentAction = null
let currentActor = null
// activateFormation 刚建立恢复窗口时，本次 commit 不能把它当成“已行动”清掉。
let recoveryOpenedThisAction = false

exports.scenarios = Object.keys(D.SCENARIOS)
exports.default_scenario = "5.1"
exports.roles = ["Axis", "Allied"]

exports.setup = function (seed, scenario, options) {
	const state = S.newState(seed)
	state.scenario = scenario || exports.default_scenario
	S.setupFromData(state)
	L.ArtilleryFlow.Migrate(state)
	refreshAll(state)
	state.active = actingSide(state)
	return state
}

function reinforcementStatic(list) {
	return list.map(r => {
		const unit = D.unit(r.unit)
		if (!unit) return { ...r }
		const face = D.face(unit, D.moveFaceOf(unit)) || D.face(unit, 0)
		const formation = D.formation(r.side + "|" + r.formation)
		return {
			...r,
			display: unit.display,
			formationCn: formation ? formation.cn : r.formation,
			kind: unit.kind,
			image: face ? face.image : "",
			faceName: face ? face.faceName : "",
			faceMark: face ? face.faceMark : "",
			maxSteps: unit.maxSteps,
			initialSteps: r.steps > 0 ? Math.min(r.steps, unit.maxSteps) : unit.maxSteps,
			action: face ? face.action : 0,
			armor: face ? face.armor : 0,
			armorType: face ? face.armorType : "",
			strength: face ? face.strength : 0,
			strengthType: face ? face.strengthType : "",
			breakthrough: !!(face && face.breakthrough),
			range: face ? face.range : 0,
			move: face ? face.move : 0,
			moveType: face ? face.moveType : "",
		}
	})
}

const STATIC_SCENARIOS = {}
for (const scenario of Object.keys(D.SCENARIOS)) {
	STATIC_SCENARIOS[scenario] = {
		turns: D.turnsFor(scenario),
		reinforcements: reinforcementStatic(D.reinforcementsForAll(scenario)),
	}
}

exports.static_view = function () {
	const fallback = STATIC_SCENARIOS[exports.default_scenario]
	return {
		map: MAP,
		turns: fallback.turns,
		replacements: D.REPLACEMENTS,
		reinforcements: fallback.reinforcements,
		scenarios: STATIC_SCENARIOS,
	}
}

function actingSide(state) {
	if (state.pending && state.pending.side)
		return state.pending.side
	if (state.phase === "激活")
		return state.activeSide
	return state.phaseSide
}

function hasOwn(object, key) {
	return !!object && Object.prototype.hasOwnProperty.call(object, key)
}

// 自由摆棋的可取子列表：不在图上、也不在任何编队支援/待命中的单位。
function freeTrayView(state) {
	const onMap = new Set(state.pieces.map(p => p.unit))
	const held = new Set()
	for (const status of state.formations || []) {
		for (const key of status.support || []) held.add(key)
		for (const key of Object.keys(status.hold || {})) held.add(key)
		// 地图外运补队仍在场（状态里），不能从取子表再生成一只同样的运补队。
		if (status.offMapTrains && status.offMapTrains.unit) held.add(status.offMapTrains.unit)
	}
	const result = []
	for (const unit of D.UNITS) {
		if (onMap.has(unit.key) || held.has(unit.key)) continue
		const removed = (state.freeRemoved || {})[unit.key]
		result.push({
			unit: unit.key,
			display: unit.display,
			side: unit.side,
			formation: unit.formation,
			face: removed ? removed.face : D.moveFaceOf(unit),
			steps: removed ? removed.steps : unit.maxSteps,
			maxSteps: unit.maxSteps,
			faces: unit.faces.map((face, index) => ({
				index,
				label: (face.code || face.faceMark || String(index + 1)) + (face.faceMark ? " · " + face.faceMark : ""),
			})),
		})
	}
	return result
}

function unitView(state, piece, fields) {
	const unit = D.unit(piece.unit)
	if (!unit) return null
	const face = D.face(unit, piece.face)
	const action = T.action(state, piece)
	const command = S.commandOf(state, unit)
	let outOfCommand = false
	let noSafePath = false
	if (command && command.hasHq) {
		const field = fields
			? (fields[unit.side] || (fields[unit.side] = new FieldRules(state, unit.side)))
			: new FieldRules(state, unit.side)
		const hq = field.hq(command)
		if (hq) {
			outOfCommand = FieldRules.outsideCommand(piece, hq, command)
			noSafePath = !field.safePath(piece, hq, command, FieldRules.movement(face))
		}
	}
	let prepared = false
	try { prepared = T.canUsePreparedDefense(state, piece) } catch (error) { prepared = false }
	let supportMarks = []
	if (command) {
		const status = S.formationState(state, command)
		const marks = armorMarksFor(state, command, status)
		if (marks.length && D.canUseArmorSupport(unit, face)
			&& !(state.droppedSupport || []).includes(unit.key)
			&& !(state.temporaryDroppedSupport || []).includes(unit.key)
			&& T.supportTerrain({ q: piece.q, r: piece.r }))
			supportMarks = marks
	}
	return {
		id: piece.unit,
		unit: piece.unit,
		side: unit.side,
		formation: unit.formation,
		command: command ? command.key : null,
		kind: unit.kind,
		name: unit.display,
		display: unit.display,
		face: piece.face,
		faceName: face.faceName,
		faceMark: face.faceMark,
		image: face.image,
		armor: face.armor,
		armorType: face.armorType,
		action: face.action,
		range: face.range,
		move: face.move,
		moveType: face.moveType,
		canMove: unit.faces.some(f => f.move > 0),
		strength: face.strength,
		strengthType: face.strengthType,
		breakthrough: !!face.breakthrough,
		dual: face.dual,
		canSupport: D.canBeSupport(unit) || D.isAlwaysSupport(unit),
		alwaysSupport: D.isAlwaysSupport(unit),
		independent: unit.formation === "独立",
		steps: S.stepCurrent(piece, unit),
		maxSteps: unit.maxSteps,
		q: piece.q,
		r: piece.r,
		label: H.label(piece.q, piece.r),
		started: !!action.started,
		finished: !!action.finished,
		stopped: !!action.stopped,
		fire: action.fire || 0,
		supportMarks,
		outOfCommand,
		noSafePath,
		screening: state.screening.includes(piece.unit),
		prepared,
	}
}

function armorMarksFor(state, def, status) {
	const marks = new Map()
	const consider = key => {
		if (!S.deployed(state, status, key)) return
		const unit = D.unit(key)
		if (!unit || unit.side !== def.side) return
		if (unit.formation !== def.id && !(status.attached || []).includes(key)) return
		const face = D.face(unit, D.supportDisplayFace(unit))
		if (!face || face.armor <= 0) return
		const bucket = D.armorBucket(face.armorType)
		if (!bucket) return
		const mark = marks.get(bucket) || { kind: bucket, value: 0, range: 0 }
		mark.value += face.armor
		mark.range = Math.max(mark.range, face.range)
		marks.set(bucket, mark)
	}
	for (const key of status.support || []) consider(key)
	return ["受限", "红", "拒止"].filter(k => marks.has(k)).map(k => marks.get(k))
}

function formationReinforcePending(state, def, status) {
	for (const unit of D.unitsOfFormation(def.side, def.id)) {
		const arrival = L.ReinforcementFlow.ArrivalOf(state, unit)
		if (L.ReinforcementFlow.IsPending(state, arrival)) return true
		if (state.retreating.some(p => p.unit === unit.key)) return true
	}
	for (const key of status.attached || []) {
		const unit = D.unit(key)
		if (!unit) continue
		const arrival = L.ReinforcementFlow.ArrivalOf(state, unit)
		if (L.ReinforcementFlow.IsPending(state, arrival)) return true
		if (state.retreating.some(p => p.unit === key)) return true
	}
	return false
}

// 顶部增援托盘（原版 Desk 棋子栏）：已入场 / 可入场 / 本回合未抵达 / 待返回 / 未入场。
function reinforcementTrayView(state, side) {
	const groups = []
	const pushGroup = (key, display, units) => {
		if (units.length) groups.push({ formation: key, display, units })
	}
	const make = (unit, groupKey) => {
		const piece = S.pieceOf(state, unit.key)
		const formation = S.commandOf(state, unit) || D.formation(unit.side + "|" + unit.formation)
		const status = formation ? S.formationState(state, formation) : null
		const held = !!(status && status.hold && hasOwn(status.hold, unit.key))
		const arrival = L.ReinforcementFlow.ArrivalOf(state, unit)
		const pending = L.ReinforcementFlow.IsPending(state, arrival)
		const placeAllowed = !(status && status.destroyedByLosses
			&& (unit.kind !== "战斗单位" || D.isAlwaysSupport(unit) || (arrival && arrival.entry === "HQ")))
		const retreating = state.retreating.some(p => p.unit === unit.key)
		const atReturn = state.atReturns && state.atReturns[unit.key]
		const rebuilt = hasOwn(state.rebuiltSteps, unit.key)
		let stateCode = "none"
		let label = ""
		let faceIndex = D.moveFaceOf(unit)
		let steps = null
		let date = arrival && D.turnDay(arrival.turn, state.scenario) ? D.turnDay(arrival.turn, state.scenario).date : ""
		if (piece) {
			stateCode = "entered"
			faceIndex = piece.face
			steps = S.stepCurrent(piece, unit)
			label = H.label(piece.q, piece.r)
		} else if (held) {
			stateCode = "entered"
			faceIndex = D.supportDisplayFace(unit)
			steps = status.holdSteps[unit.key]
			label = status.hold[unit.key]
		} else if (retreating) {
			stateCode = "returning"
			steps = L.ReinforcementFlow.Steps(state, unit, arrival)
			label = "待返回"
		} else if (atReturn) {
			stateCode = "returning"
			steps = 1
			label = "回归 · 第 " + atReturn + " 回合"
		} else if (rebuilt) {
			stateCode = "rebuilt"
			steps = state.rebuiltSteps[unit.key]
			label = "重建待入场"
		} else if (state.destroyed.includes(unit.key)) {
			stateCode = "destroyed"
			steps = 0
			label = "歼灭"
		} else if (pending && arrival && arrival.turn <= state.turn && placeAllowed) {
			stateCode = "available"
			steps = L.ReinforcementFlow.Steps(state, unit, arrival)
			label = arrival.entry
		} else if (pending && arrival && arrival.turn <= state.turn) {
			stateCode = "none"
			steps = L.ReinforcementFlow.Steps(state, unit, arrival)
			label = "暂不可入场"
		} else if (arrival && arrival.turn > state.turn) {
			stateCode = "future"
			steps = L.ReinforcementFlow.Steps(state, unit, arrival)
			label = date || ("第 " + arrival.turn + " 回合")
		} else {
			stateCode = "none"
			steps = unit.maxSteps
		}
		const face = D.face(unit, faceIndex)
		return {
			unit: unit.key,
			display: unit.display,
			kind: unit.kind,
			formation: groupKey,
			side: unit.side,
			status: stateCode,
			statusLabel: stateCode === "entered" ? "已入场" : stateCode === "available" ? "可入场"
				: stateCode === "future" ? "本回合未抵达" : stateCode === "returning" ? "待返回"
					: stateCode === "rebuilt" ? "重建待入场" : stateCode === "destroyed" ? "歼灭" : "未入场",
			label,
			date,
			entry: arrival ? arrival.entry : "",
			image: face ? face.image : null,
			faceMark: face ? face.faceMark : "",
			steps,
			maxSteps: unit.maxSteps,
			action: face ? face.action : 0,
			armor: face ? face.armor : 0,
			range: face ? face.range : 0,
			move: face ? face.move : 0,
		}
	}
	for (const formation of D.formationsOfSide(side)) {
		if (!formation.hasHq) continue
		const units = D.unitsOfFormation(formation.side, formation.id).map(unit => make(unit, formation.key))
		pushGroup(formation.key, formation.cn + " · " + formation.display, units)
	}
	const independents = D.UNITS.filter(unit => unit.side === side && unit.formation === "独立")
	if (independents.length)
		pushGroup("独立", "独立单位", independents.map(unit => make(unit, "独立")))
	return groups
}

// 增援入场候选：C# Desk 棋子栏与 ReinforcementFlow.CanPlaceNow 的等价视图。
// 激活阶段只要目标区已选且该编队正在激活，同样可以入场（含 6.3 地图外攻击）。
function pendingReinforcementView(state, side) {
	const field = new FieldRules(state, side)
	const pending = []
	for (const unit of D.UNITS) {
		if (unit.side !== side) continue
		const arrival = L.ReinforcementFlow.ArrivalOf(state, unit)
		if (!L.ReinforcementFlow.IsPending(state, arrival) || arrival.entry === "HQ 配属") continue
		if (!L.ReinforcementFlow.CanPlaceNow(state, unit, arrival)) continue
		const face = L.ReinforcementFlow.Face(state, unit)
		const hexes = L.ReinforcementFlow.PlacementHexes(state, field, unit, arrival, face)
		const offMap = state.phase === "激活"
			? L.ReinforcementFlow.OffMapAttackHexes(state, field, unit, arrival)
			: []
		const command = S.commandOf(state, unit)
		const status = command ? S.formationState(state, command) : null
		const noSupportEntry = !!(status && (status.destroyedByLosses || status.keepingCommandForArrival))
		const ccb6Reserve = state.ccb6Reserve.some(p => p.unit === unit.key)
		const currentFace = D.face(unit, face)
		const faces = unit.faces.map((f, index) => ({
			index,
			label: (() => {
				const code = f.code || f.faceMark || String(index + 1)
				return code === f.faceMark ? code : code + (f.faceMark ? " · " + f.faceMark : "")
			})(),
			faceName: f.faceName || "",
			faceMark: f.faceMark || "",
			action: f.action || 0,
			armor: f.armor || 0,
			armorType: f.armorType || "",
			strength: f.strength || 0,
			strengthType: f.strengthType || "",
			breakthrough: !!f.breakthrough,
			range: f.range || 0,
			move: f.move || 0,
			moveType: f.moveType || "",
		})).filter(f => {
			const faceDef = D.face(unit, f.index)
			// Desk 2554-2581：HQ 入场不能直接选支援面；CCB6 预备队只能按规定面。
			if (arrival.entry === "HQ" && faceDef && faceDef.faceMark === "S" && !D.isAlwaysSupport(unit)) return false
			if (ccb6Reserve && f.index !== face) return false
			if (noSupportEntry && faceDef && faceDef.faceMark === "S" && !D.isAlwaysSupport(unit)) return false
			return true
		})
		pending.push({
			unit: unit.key,
			display: unit.display,
			entry: arrival.entry,
			face,
			faceName: currentFace ? currentFace.faceName : "",
			faceMark: currentFace ? currentFace.faceMark : "",
			faces,
			steps: L.ReinforcementFlow.Steps(state, unit, arrival),
			maxSteps: unit.maxSteps,
			action: currentFace ? currentFace.action : 0,
			armor: currentFace ? currentFace.armor : 0,
			armorType: currentFace ? currentFace.armorType : "",
			strength: currentFace ? currentFace.strength : 0,
			strengthType: currentFace ? currentFace.strengthType : "",
			breakthrough: !!(currentFace && currentFace.breakthrough),
			range: currentFace ? currentFace.range : 0,
			move: currentFace ? currentFace.move : 0,
			moveType: currentFace ? currentFace.moveType : "",
			support: !!(status && status.support.includes(unit.key)),
			canSupport: !noSupportEntry && arrival.entry !== "HQ" && (D.canBeSupport(unit) || D.isAlwaysSupport(unit)),
			formationDestroyed: !!(status && status.destroyedByLosses),
			keepingCommand: !!(status && status.keepingCommandForArrival),
			hexes: hexes.map(h => H.label(h.q, h.r)),
			offMap: offMap.map(h => H.label(h.q, h.r)),
		})
	}
	return pending
}

function formationRoster(state, def, status) {
	const keys = (D.unitsOfFormation(def.side, def.id) || []).map(u => u.key)
	for (const key of status.attached || []) if (!keys.includes(key)) keys.push(key)
	return keys.map(key => {
		const unit = D.unit(key)
		if (!unit) return null
		const piece = state.pieces.find(p => p.unit === key)
		const face = piece ? D.face(unit, piece.face) : D.face(unit, D.moveFaceOf(unit))
		const arrival = L.ReinforcementFlow.ArrivalOf(state, unit)
		const held = !!(status.hold && hasOwn(status.hold, key))
		return {
			unit: key,
			display: unit.display,
			kind: unit.kind,
			onMap: !!piece,
			label: piece ? H.label(piece.q, piece.r) : (held ? status.hold[key] : null),
			steps: piece ? S.stepCurrent(piece, unit) : (held ? status.holdSteps[key] : (state.rebuiltSteps[key] || null)),
			maxSteps: unit.maxSteps,
			image: face ? face.image : null,
			faceName: face ? face.faceName : "",
			faceMark: face ? face.faceMark : null,
			action: face ? face.action : 0,
			armor: face ? face.armor : 0,
			armorType: face ? face.armorType : "",
			strength: face ? face.strength : 0,
			strengthType: face ? face.strengthType : "",
			breakthrough: !!(face && face.breakthrough),
			range: face ? face.range : 0,
			move: face ? face.move : 0,
			moveType: face ? face.moveType : "",
			alwaysSupport: D.isAlwaysSupport(unit),
			independent: unit.formation === "独立",
			canSupport: D.canBeSupport(unit),
			faceMark: face ? face.faceMark : null,
			support: (status.support || []).includes(key),
			attached: (status.attached || []).includes(key),
			destroyed: state.destroyed.includes(key),
			atReturn: state.atReturns && state.atReturns[key] ? state.atReturns[key] : null,
			rebuilt: hasOwn(state.rebuiltSteps, key),
			rebuiltSteps: state.rebuiltSteps[key] || 0,
			pending: L.ReinforcementFlow.IsPending(state, arrival),
			waiting: hasOwn(state.independentWaiting, key),
		}
	}).filter(Boolean)
}

function formationView(state, def, activatableKeys) {
	const key = def.side + "|" + def.id
	const status = (state.formations || []).find(f => f.key === key)
		|| S.newFormationState(key)
	return {
		key: def.side + "|" + def.id,
		side: def.side,
		id: def.id,
		display: def.display,
		cn: def.cn,
		arm: def.arm,
		insignia: def.insignia,
		color: def.color,
		hasHq: def.hasHq,
		radius: def.radius,
		eff: def.eff,
		arty: def.arty,
		done: S.isDone(state, key),
		active: state.activeFormation === key,
		activatable: !!(activatableKeys && activatableKeys.has(key)),
		closed: !!status.closed,
		fatigue: status.fatigue,
		fatigueText: S.fatigueText(status.fatigue),
		prepared: !!status.prepared,
		coordinated: !!status.coordinated,
		supplyBlocked: status.supplyBlocked || 0,
		extraArty: status.extraArty || 0,
		support: status.support || [],
		supportTouched: status.supportTouched || [],
		artyAssets: status.arty || [],
		attached: status.attached || [],
		hold: status.hold || {},
		holdSteps: status.holdSteps || {},
		supplyRoute: status.supplyRoute || [],
		routePending: !!status.routePending,
		routeDeferred: !!status.routeDeferred,
		lastSupplySource: status.lastSupplySource || null,
		inPlay: P.PhaseFlow.InPlay(state, def),
		destroyedByLosses: !!status.destroyedByLosses,
		keepingCommandForArrival: !!status.keepingCommandForArrival,
		awaitingReturn: state.phase === "增援" && !!DEST.awaitingReturn(state, def),
		efficiency: A.efficiencyText(def.eff, status.fatigue),
		assignedArty: A.assignedPoints(status),
		artyTotal: def.arty + A.assignedPoints(status),
		artyAvailable: state.activeFormation === key
			? L.ArtilleryFlow.AvailableDuringActivation(state, def.arty + A.assignedPoints(status))
			: def.arty + A.assignedPoints(status),
		armorMarks: armorMarksFor(state, def, status),
		reinforcePending: formationReinforcePending(state, def, status),
		offMapTrains: !!status.offMapTrains,
		roster: formationRoster(state, def, status),
	}
}

function promptFor(state) {
	if (state.pending && state.pending.side)
		return "等待" + (S.SIDE_CN[state.pending.side] || state.pending.side) + "选择：" + state.pending.stage + " · " + (state.pending.orderSummary || "")
	if (state.freePlacement)
		return "自由摆棋中（双方同意）：点击棋子选中、点击目标格移动；再次点击齿轮菜单可申请结束"
	if (state.finished || state.state === "game_over")
		return state.victoryText || "剧本结束"
	if (state.phase === "增援") {
		if (state.reinforcementStep === "补员")
			return "增援阶段：" + S.SIDE_CN[state.phaseSide] + " 补员（装甲 " + (state.phaseSide === "Axis" ? state.replArmAxis : state.replArmAllied) + " / 非装甲 " + (state.phaseSide === "Axis" ? state.replInfAxis : state.replInfAllied) + "）"
		return "增援阶段：" + S.SIDE_CN[state.phaseSide] + " 放置 HQ、运补队及增援"
	}
	if (state.phase === "配属")
		return "配属阶段：" + S.SIDE_CN[state.phaseSide] + " 调整支援、独立单位与炮兵"
	if (state.activeFormation) {
		const f = D.formation(state.activeFormation)
		const base = "激活：" + (f ? f.cn : state.activeFormation) + " · " + (state.commandResult || "待检定")
		return state.objectivesChosen ? base : base + " · 请设置目标区"
	}
	return "激活阶段：先手 " + S.SIDE_CN[state.firstSide] + "，现在 " + S.SIDE_CN[state.activeSide]
}

exports.view = function (state, player) {
	const acting = state.finished ? "None" : actingSide(state)
	const view = {
		log: state.log || [],
		active: acting,
		turn: state.turn,
		turnDate: (D.turnDay(state.turn, state.scenario) || {}).date || "",
		scenario: state.scenario,
		cols: state.cols || 31,
		phase: state.phase,
		phaseSide: state.phaseSide,
		weather: state.weather,
		weatherRoll: state.weatherRoll,
		airRoll: state.airRoll,
		airTotal: state.airTotal,
		airUsed: state.airUsed,
		axisAir: state.axisAir || 0,
		axisAirUsed: state.axisAirUsed || 0,
		bazooka: state.bazooka,
		bazookaUsed: state.bazookaUsed,
		firstSide: state.firstSide,
		activeSide: state.activeSide,
		activeFormation: state.activeFormation,
		actingUnit: state.actingUnit || null,
		commandResult: state.commandResult,
		objectivesChosen: !!state.objectivesChosen,
		activationTargets: state.activationTargets || [],
		trafficHexes: state.trafficHexes || [],
		reinforcementStep: state.reinforcementStep,
		historicalWeather: !!state.historicalWeather,
		replArmAxis: state.replArmAxis,
		replInfAxis: state.replInfAxis,
		replArmAllied: state.replArmAllied,
		replInfAllied: state.replInfAllied,
		done: state.done || [],
		losses: state.losses || [],
		lossHistoryFrom: state.lossHistoryFrom || 0,
		finished: state.finished,
		victoryText: state.victoryText || "",
		// 与终局结算/原版棋盘一致：显示 Evaluate 的胜利格归属，而不是 Update 的即时控制。
		victory: P.VictoryFlow.Evaluate(state).sites,
		victorySites: P.VictoryFlow.PointsFor(state).map(label => ({ label, name: P.VictoryFlow.SiteName(label), owner: P.VictoryFlow.Controller(state, label) })),
		prompt: promptFor(state),
		info: [],
		units: [],
		formations: [],
		actions: {},
	}
	const fields = {}
	for (const piece of state.pieces) {
		const u = unitView(state, piece, fields)
		if (u) view.units.push(u)
	}
	const activatableKeys = new Set()
	for (const side of ["Axis", "Allied"])
		for (const f of P.PhaseFlow.Activatable(state, side))
			activatableKeys.add(f.key)
	for (const def of D.FORMATIONS)
		view.formations.push(formationView(state, def, activatableKeys))
	view.independent_units = []
	for (const unit of D.UNITS) {
		if (unit.formation !== "独立" || unit.kind !== "战斗单位") continue
		const rebuilt = hasOwn(state.rebuiltSteps, unit.key)
		if (state.destroyed.includes(unit.key) && !rebuilt) continue
		const command = S.commandOf(state, unit)
		const formation = command ? view.formations.find(f => f.key === command.key) : null
		const piece = state.pieces.find(p => p.unit === unit.key)
		const held = state.formations.find(f => f && f.hold && f.hold[unit.key])
		const field = new FieldRules(state, unit.side)
		const displayFace = piece ? D.face(unit, piece.face) : D.face(unit, D.moveFaceOf(unit))
		const receive = {}
		for (const candidate of D.FORMATIONS) {
			if (!candidate.hasHq || candidate.side !== unit.side) continue
			try {
				if (L.AssignmentFlow.CanReceive(state, field, candidate, unit))
					receive[candidate.key] = 1
			} catch (error) { /* 查询视图不能因单个编队异常而整体失败 */ }
		}
		view.independent_units.push({
			unit: unit.key,
			display: unit.display,
			side: unit.side,
			commanded: command ? command.key : null,
			deployed: !!(piece || held),
			image: displayFace ? displayFace.image : null,
			faceName: displayFace ? displayFace.faceName : "",
			faceMark: displayFace ? displayFace.faceMark : "",
			action: displayFace ? displayFace.action : 0,
			armor: displayFace ? displayFace.armor : 0,
			armorType: displayFace ? displayFace.armorType : "",
			strength: displayFace ? displayFace.strength : 0,
			strengthType: displayFace ? displayFace.strengthType : "",
			range: displayFace ? displayFace.range : 0,
			move: displayFace ? displayFace.move : 0,
			moveType: displayFace ? displayFace.moveType : "",
			steps: piece ? S.stepCurrent(piece, unit) : (hasOwn(state.independentWaiting, unit.key) ? state.independentWaiting[unit.key] : null),
			maxSteps: unit.maxSteps,
			supporting: !!(held && formation && (formation.support || []).includes(unit.key)),
			waiting: hasOwn(state.independentWaiting, unit.key),
			rebuilt,
			released: state.independentReleased.includes(unit.key),
			canSupport: D.canBeSupport(unit),
			alwaysSupport: D.isAlwaysSupport(unit),
			canWait: !!(piece && !command && !state.independentReleased.includes(unit.key)
				&& unit.faces.some(face => face.move > 0)
				&& L.AssignmentFlow.HasTransportLink(field, unit, piece)),
			receive,
		})
	}
	const traySide = (player === "Axis" || player === "Allied")
		? player
		: (state.phase === "激活" ? state.activeSide : state.phaseSide)
	view.reinforcement_tray = reinforcementTrayView(state, traySide)
	// 已重建待入场的单位（ReplacementFlow.ReturnRebuilt）。
	view.rebuilt_pending = []
	const rebuiltSide = actingSide(state)
	for (const unit of D.UNITS) {
		if (!hasOwn(state.rebuiltSteps, unit.key) || !state.destroyed.includes(unit.key)) continue
		if (unit.side !== rebuiltSide) continue
		const f = S.commandOf(state, unit) || D.formation(unit.side + "|" + unit.formation)
		if (!f || !f.hasHq) continue
		const allowed = (state.phase === "增援" && state.reinforcementStep === "入场")
			|| (state.phase === "激活" && state.activeFormation === f.key)
		if (!allowed) continue
		const field = new FieldRules(state, unit.side)
		const hexes = L.ReplacementFlow.RebuildHexes(field, f, unit)
		if (!hexes.length) continue
		view.rebuilt_pending.push({
			unit: unit.key,
			display: unit.display,
			formation: f.key,
			steps: state.rebuiltSteps[unit.key],
			hexes: hexes.map(h => H.label(h.q, h.r)),
		})
	}

	// 自由摆棋申请：只允许对方答复；进入后只允许摆棋动作。
	if (state.pending && state.pending.type === "free_placement_request" && !state.finished) {
		view.freePlacement = !!state.freePlacement
		view.prompt = player === state.pending.side
			? "对手申请" + (state.pending.enter ? "进入" : "结束") + "自由摆棋，等待你的答复"
			: "已申请" + (state.pending.enter ? "进入" : "结束") + "自由摆棋，等待对手答复"
		view.pending = {
			type: state.pending.type,
			stage: state.pending.stage,
			side: state.pending.side,
			enter: !!state.pending.enter,
			orderSummary: state.pending.orderSummary,
			options: player === state.pending.side ? state.pending.options : [],
		}
		if (player === state.pending.side) view.actions.answer_free_placement = 1
		if (state.pending.from === player) view.actions.cancel_free_placement = 1
		return view
	}
	if (state.freePlacement && !state.finished) {
		view.freePlacement = true
		view.freeTray = freeTrayView(state)
		view.prompt = "自由摆棋中（双方同意）：点击棋子选中、点击目标格移动；取子后点击格放置。再次点击齿轮菜单可申请结束。"
		if (player === "Axis" || player === "Allied") {
			view.actions.request_free_placement = 1
			view.actions.free_place_piece = 1
			view.actions.free_flip_piece = 1
			view.actions.free_remove_piece = 1
			view.actions.free_add_piece = 1
		}
		return view
	}

	// Player-facing action flags and pending lists.
	if (player === acting && !state.finished) {
		const entryUnit = state.entryAttackUnit ? D.unit(state.entryAttackUnit) : null
		const entryDeclared = !!(state.entryAttackHex && entryUnit
			&& !state.pieces.some(p => p.unit === state.entryAttackUnit)
			&& L.ReinforcementFlow.IsPending(state, L.ReinforcementFlow.ArrivalOf(state, entryUnit)))
		const entryTarget = entryDeclared
			? state.pieces.find(p => {
				if (H.label(p.q, p.r) !== state.entryAttackHex) return false
				const u = D.unit(p.unit)
				return u && u.side !== state.activeSide && u.kind === "战斗单位"
			}) || null
			: null
		view.entryAttack = entryDeclared
			? { unit: state.entryAttackUnit, hex: state.entryAttackHex }
			: null
		if (state.phase === "激活" && state.activeFormation && entryDeclared && entryTarget
			&& !(state.pending && state.pending.side)) {
			view.actions.record_entry_loss = 1
			view.actions.record_entry_retreat = 1
			view.actions.record_entry_exit = 1
		}
		if (state.pending && state.pending.side) {
			if (state.pending.type === "supply_choice")
				view.actions.choose_supply_route = 1
			else
				view.actions.choose_combat = 1
		} else {
		view.actions.toggle_historical_weather = 1
		if (state.phase === "激活") {
			view.actions.mark_destroyed = 1
			view.actions.manual_step_loss = 1
		}
		if (state.activeFormation) {
			const f = D.formation(state.activeFormation)
			const activeStatus = S.formationState(state, f)
			if (activeStatus.routePending && !activeStatus.routeDeferred)
				view.actions.set_supply_route = 1
			if (activeStatus.offMapTrains && state.objectivesChosen) view.actions.return_trains = 1
			if (state.objectivesChosen) {
				let unused = 0
				for (const piece of state.pieces) {
					const unit = D.unit(piece.unit)
					if (!unit || unit.kind !== "战斗单位") continue
					const command = S.commandOf(state, unit)
					if (!command || command.key !== state.activeFormation) continue
					const a = T.action(state, piece)
					if (!a.movementStarted && a.fire === 0 && !a.flipped && !a.finished && !a.stopped && !a.screenChanged) unused++
				}
				view.activation_unused = unused
				view.actions.end_activation = 1
				if (state.commandResult === "失败" && state.activationNumber === 1
					&& state.recoveryWindow && new FieldRules(state, f.side).completeMsr(f))
					view.actions.recover_activation = 1
				if (state.activationNumber === 1 && state.commandResult !== "疲劳恢复"
					&& f && f.eff > 0 && S.formationState(state, f).fatigue < 4) {
					view.actions.try_second = 1
					view.second_efficiency = A.efficiencyText(f.eff, S.formationState(state, f).fatigue)
				}
				view.actions.flip_unit = 1
				view.actions.voluntary_retreat = 1
				view.actions.voluntary_exit = 1
				view.actions.move_unit = 1
				view.actions.stop_unit = 1
				if ((view.rebuilt_pending || []).length) view.actions.return_rebuilt = 1
				if (state.commandResult !== "失败") {
					view.actions.screen_unit = 1
					view.actions.order = 1
				}
			} else {
				view.actions.set_objectives = 1
			}
		} else if (state.phase === "激活") {
			if (!allActivated(state))
				view.actions.activate = 1
			else
				view.actions.end_phase = 1
		} else if (state.phase === "增援") {
			if (state.reinforcementStep === "宣布") {
				view.actions.announce_brigades = 1
				view.announce_options = L.ReinforcementFlow.Brigades.filter(b => L.ReinforcementFlow.CanAnnounce(state, b))
			} else if (state.reinforcementStep === "补员") {
				view.actions.give_replacement = 1
				if (!L.ReplacementFlow.UnusedCandidate(state))
					view.actions.end_phase = 1
			} else if (state.reinforcementStep === "入场") {
				view.actions.place_reinforcement = 1
				view.actions.return_retreated = 1
				if ((view.rebuilt_pending || []).length) view.actions.return_rebuilt = 1
				if (!L.ReinforcementFlow.RequiredPlacement(state, state.phaseSide))
					view.actions.end_phase = 1
			}
		} else if (state.phase === "配属") {
			view.actions.end_phase = 1
			view.actions.toggle_support = 1
			view.actions.attach_unit = 1
			view.actions.release_unit = 1
			view.actions.release_unassigned = 1
			view.actions.assign_arty = 1
			view.actions.release_arty = 1
			view.artyAvailable = L.ArtilleryFlow.AvailablePoints(state, state.phaseSide)
		}

		if (state.phase === "增援" && state.reinforcementStep === "入场") {
			const field = new FieldRules(state, state.phaseSide)
			const returning = []
			for (const piece of state.retreating) {
				const unit = D.unit(piece.unit)
				if (!unit || unit.side !== state.phaseSide) continue
				const hexes = L.ReinforcementFlow.RetreatReturnHexes(state, field, unit)
				if (!hexes.length) continue
				returning.push({ unit: unit.key, display: unit.display, hexes: hexes.map(h => H.label(h.q, h.r)) })
			}
			view.returning_pending = returning
			view.reinforcements_pending = pendingReinforcementView(state, state.phaseSide)
		}
		if (state.phase === "激活" && state.activeFormation && state.objectivesChosen && !(state.pending && state.pending.side)) {
			const pending = pendingReinforcementView(state, state.activeSide)
			if (pending.length) {
				view.reinforcements_pending = pending
				view.actions.place_reinforcement = 1
				if (!entryDeclared && pending.some(p => (p.offMap || []).length)) view.actions.entry_attack = 1
			}
		}
		if (state.phase === "增援" && state.reinforcementStep === "补员") {
			const field = new FieldRules(state, state.phaseSide)
			const candidates = []
			for (const unit of D.UNITS) {
				if (unit.side !== state.phaseSide) continue
				const formation = S.commandOf(state, unit) || D.formation(unit.side + "|" + unit.formation)
				if (!formation) continue
				const out = {}
				if (!L.ReplacementFlow.CanGive(state, field, formation, unit, out)) continue
				const destroyed = state.destroyed.includes(unit.key)
				candidates.push({
					unit: unit.key,
					display: unit.display,
					kind: D.replaceKind(unit),
					destroyed,
					hexes: destroyed ? L.ReplacementFlow.RebuildHexes(field, formation, unit).map(h => H.label(h.q, h.r)) : [],
				})
			}
			view.replacement_candidates = candidates
		}
		}
	}

	if (state.pending && state.pending.side) {
		view.pending = {
			type: state.pending.type,
			stage: state.pending.stage,
			side: state.pending.side,
			orderSummary: state.pending.orderSummary,
			options: player === state.pending.side ? state.pending.options : [],
		}
	}
	if (!state.finished && !state.pending && !state.activeFormation && (player === "Axis" || player === "Allied"))
		view.actions.request_free_placement = 1
	if (!state.finished && !state.pending && (state.screening || []).some(key => {
		const unit = D.unit(key)
		return unit && unit.side === player
	}))
		view.actions.clear_screen = 1
	if (!state.finished && !state.pending && (player === "Axis" || player === "Allied")
		&& D.formationsOfSide(player).some(f => S.formationState(state, f).prepared))
		view.actions.leave_prepared = 1
	const undoStack = Array.isArray(state.undo) ? state.undo : []
	view.actions.undo = (!state.finished && !state.pending && !state.freePlacement
		&& undoStack.length > 0
		&& undoStack[undoStack.length - 1].player === player
		&& player === actingSide(state)) ? 1 : 0
	return view
}

// C# Desk.RefreshAll：支援同步、清理叠放警戒、入场区控制、装甲支援丢失、
// 胜利格归属与主补给线。commit 与 setup 共用。
// 声明单位已经成功入场（旧版本状态可能残留 EntryAttack 字段）后，声明即完成。
function clearResolvedEntryAttack(state) {
	if (!state || !state.entryAttackUnit) return
	const unit = D.unit(state.entryAttackUnit)
	const piece = state.pieces.some(p => p.unit === state.entryAttackUnit)
	const pending = unit ? L.ReinforcementFlow.IsPending(state, L.ReinforcementFlow.ArrivalOf(state, unit)) : false
	if (piece || !pending) {
		state.entryAttackUnit = null
		state.entryAttackHex = null
	}
}

function refreshAll(state) {
	clearResolvedEntryAttack(state)
	L.SupportFlow.Sync(state)
	DEST.sweep(state)
	if (state.activeFormation) {
		const active = D.formation(state.activeFormation)
		if (active && S.formationState(state, active).destroyedByLosses)
			P.PhaseFlow.FinishActivation(state, active)
	}
	if ((state.screening || []).length) {
		const counts = new Map()
		for (const piece of state.pieces) {
			const key = H.label(piece.q, piece.r)
			counts.set(key, (counts.get(key) || 0) + 1)
		}
		const singles = new Set()
		for (const piece of state.pieces) {
			if (counts.get(H.label(piece.q, piece.r)) === 1) singles.add(piece.unit)
		}
		state.screening = state.screening.filter(key => singles.has(key)
			|| state.retreating.some(p => p.unit === key))
	}
	for (const piece of state.pieces) {
		const unit = D.unit(piece.unit)
		if (unit && unit.kind !== "炮兵资产")
			L.ReinforcementFlow.NoteEntryControl(state, unit.side, { q: piece.q, r: piece.r })
	}
	T.refreshSupportLoss(state, false)
	T.refreshScreenEligibility(state)
	P.VictoryFlow.Update(state)
	refreshSupply(state)
}

// C# Desk.RefreshSupply：空路线自动落一条排名最优路线；已有路线复核
// 头部是否仍连通（断了就标记待重建）；同步 lastSupplySource。
function refreshSupply(state) {
	const fields = {}
	for (const f of D.FORMATIONS) {
		if (!f.hasHq) continue
		const status = S.formationState(state, f)
		if (status.prepared && !A.isPrepared(state, f)) status.prepared = false
		if (!fields[f.side]) fields[f.side] = new FieldRules(state, f.side)
		const field = fields[f.side]
		const hq = field.hq(f)
		const trains = field.trains(f)
		if (status.routePending) {
			// 待重建的路线一律不再保留旧格序列，避免显示/校验读到过期路线。
			status.supplyRoute = []
			continue
		}
		if (!hq || !trains) continue
		const plan = status.supplyRoute.length
			? field.currentSupply(f)
			: field.supplyOptions(f, hq, trains, true)[0] || null
		if (!plan) {
			if (status.supplyRoute.length && !field.supplyHeadIntact(f, hq, trains)) {
				status.routePending = true
				// 与 C# 移动 HQ/运补队时一致：旧路线立即作废，避免留下与棋子位置不符的路线。
				status.supplyRoute = []
			}
			continue
		}
		if (!status.supplyRoute.length) field.setSupply(f, plan)
		else status.lastSupplySource = plan.tail.length ? H.label(plan.tail[plan.tail.length - 1].q, plan.tail[plan.tail.length - 1].r) : null
	}
}

// C# Desk.OfferRoutes：当前行动方的待重建路线。只有一条时自动采用；
// 多条时作为 pending 交给玩家选择（原版是模态列表）。
function offerRoutes(state, finishedKey, resume) {
	if (state.pending) return false
	const side = actingSide(state)
	let changed = false
	for (const f of D.formationsOfSide(side)) {
		if (!f.hasHq) continue
		const status = S.formationState(state, f)
		if (!status.routePending) continue
		if (status.routeDeferred && state.activeFormation === f.key && f.key !== finishedKey) continue
		const field = new FieldRules(state, f.side)
		const hq = field.hq(f)
		const trains = field.trains(f)
		if (!hq || !trains) continue
		const plans = field.supplyOptions(f, hq, trains, true)
		if (!plans.length) continue
		if (plans.length === 1) {
			field.setSupply(f, plans[0])
			S.log(state, f.display + " 重建主补给线：" + plans[0].head.map(h => H.label(h.q, h.r)).join(" → "))
			changed = true
			continue
		}
		const shared = field.sharedSupply(f)
		const options = plans.map((plan, index) => ({
			value: plan.head.map(h => H.label(h.q, h.r)).join("|"),
			label: (index + 1) + ". " + plan.head.length + " 格 · 补给源 " + H.label(plan.tail[plan.tail.length - 1].q, plan.tail[plan.tail.length - 1].r)
				+ (plan.optimal ? " · 最佳距离" : "") + (plan.track ? " · 小路" : "")
				+ (plan.head.some(h => shared.has(H.key(h.q, h.r))) ? " · 交汇" : ""),
		}))
		state.pending = {
			type: "supply_choice",
			stage: "supply",
			side,
			formation: f.key,
			options,
			resume: resume || null,
			orderSummary: f.display + " · 重建主补给线",
		}
		S.log(state, "!等待" + S.SIDE_CN[side] + "选择：主补给线（" + f.display + "）")
		return true
	}
	return changed
}

function chooseSupplyRoute(state, player, arg) {
	const pending = state.pending
	if (!pending || pending.type !== "supply_choice" || pending.side !== player)
		throw new Error("当前没有待选择的补给路线")
	const value = arg && arg.head
	if (typeof value !== "string")
		throw new Error("无效路线")
	const f = D.formation(pending.formation)
	const field = new FieldRules(state, f.side)
	const hq = field.hq(f)
	const trains = field.trains(f)
	const plan = hq && trains && field.supplyOptions(f, hq, trains, true)
		.find(p => p.head.map(h => H.label(h.q, h.r)).join("|") === value)
	if (!plan) throw new Error("无效补给路线")
	field.setSupply(f, plan)
	S.log(state, ">" + S.SIDE_CN[player] + " 选择：" + f.display + " 主补给线 " + plan.head.map(h => H.label(h.q, h.r)).join(" → "))
	const resume = pending.resume || null
	state.pending = null
	if (resume && resume.kind === "activate")
		activateFormation(state, resume.arg)
	else if (resume && resume.kind === "end_activation")
		endActivation(state)
	else if (resume && resume.kind === "try_second")
		trySecondActivation(state)
}

function commit(state) {
	// 成功提交的动作关闭一次性“改为疲劳恢复”窗口；只算行动方自己的动作。
	const acting = actingSide(state)
	if (recoveryOpenedThisAction) {
		recoveryOpenedThisAction = false
	} else if (state.recoveryWindow && currentActor === acting && currentAction !== "recover_activation"
		&& currentAction !== "end_activation" && currentAction !== "toggle_historical_weather"
		&& currentAction !== "choose_supply_route")
		state.recoveryWindow = false
	// C# Desk.RefreshAll + CommitWithSupply：每次提交后同步支援、恢复装甲
	// 支援丢失、刷新胜利格归属与主补给线，然后处理待重建路线。
	if (!state.finished && !state.freePlacement && !(state.pending && state.pending.side)) {
		if (state.pending && state.pending.type === "tactics")
			state.pending = null
		refreshAll(state)
		offerRoutes(state)
		if (!state.pending) refreshSupply(state)
	}
	ensureActiveSide(state)
	state.active = state.finished ? "None" : actingSide(state)
	return state
}

function requestFreePlacement(state, player) {
	if (state.finished) throw new Error("剧本已结束")
	if (state.pending) throw new Error("请先完成当前选择或申请")
	// 激活中摆棋会保留单位行动状态，并绕过本次激活的补给/胜利刷新；
	// 与原版测试摆棋一样，必须在没有编队激活时使用。
	if (state.activeFormation) throw new Error("请先结束当前编队激活，再进入自由摆棋")
	const other = player === "Axis" ? "Allied" : "Axis"
	const enter = !state.freePlacement
	state.pending = {
		type: "free_placement_request",
		stage: "free_placement",
		side: other,
		from: player,
		enter,
		options: [
			{ value: true, label: enter ? "同意进入自由摆棋" : "同意结束自由摆棋" },
			{ value: false, label: "拒绝" },
		],
		orderSummary: S.SIDE_CN[player] + (enter ? " 申请进入自由摆棋" : " 申请结束自由摆棋"),
	}
	S.log(state, "!" + S.SIDE_CN[player] + (enter ? " 申请进入自由摆棋" : " 申请结束自由摆棋") + "，等待对手同意")
}

function answerFreePlacement(state, player, arg) {
	if (state.finished) throw new Error("剧本已结束")
	const pending = state.pending
	if (!pending || pending.type !== "free_placement_request" || pending.side !== player)
		throw new Error("当前没有待答复的自由摆棋申请")
	const yes = !!(arg && arg.choice)
	if (yes) {
		state.freePlacement = !!pending.enter
		if (!state.freePlacement) {
			// 退出摆棋后恢复常规激活前的干净状态，并让 commit 执行 RefreshAll。
			restoreFreeRemoved(state)
			state.objectivesChosen = false
			state.actingUnit = null
			state.unitActions = {}
			state.entryAttackUnit = null
			state.entryAttackHex = null
			state.recoveryWindow = false
		}
		S.log(state, ">" + S.SIDE_CN[player] + (pending.enter ? " 同意进入自由摆棋" : " 同意结束自由摆棋"))
	} else {
		S.log(state, ">" + S.SIDE_CN[player] + " 拒绝" + (pending.enter ? "进入" : "结束") + "自由摆棋")
	}
	state.pending = null
}

function freePlacementPiece(state, arg) {
	const unit = arg && D.unit(arg.unit)
	const piece = unit ? S.pieceOf(state, unit.key) : null
	const hex = arg && H.fromLabel(arg.hex)
	if (!unit || !piece || !hex || !D.TERRAIN[H.label(hex.q, hex.r)])
		throw new Error("无效棋子或目标格")
	piece.q = hex.q
	piece.r = hex.r
	if (arg.face != null) {
		const face = arg.face | 0
		if (face >= 0 && face < unit.faces.length) piece.face = face
	}
	state.screening = state.screening.filter(key => key !== unit.key)
	L.ReinforcementFlow.NoteEntryControl(state, unit.side, hex)
	T.clearStackedScreens(state, hex)
	S.log(state, "自由摆棋：" + unit.display + " → " + H.label(hex.q, hex.r))
}

function freeAddPiece(state, arg) {
	const unit = arg && D.unit(arg.unit)
	const hex = arg && H.fromLabel(arg.hex)
	if (!unit || !hex || !D.TERRAIN[H.label(hex.q, hex.r)]) throw new Error("无效棋子或目标格")
	if (S.pieceOf(state, unit.key)) throw new Error("该棋子已在图上")
	if (!state.freeRemoved) state.freeRemoved = {}
	const removed = state.freeRemoved[unit.key]
	const face = arg.face == null ? (removed ? removed.face : D.moveFaceOf(unit)) : (arg.face | 0)
	if (face < 0 || face >= unit.faces.length) throw new Error("无效面")
	const steps = removed ? removed.steps : unit.maxSteps
	delete state.freeRemoved[unit.key]
	state.destroyed = state.destroyed.filter(key => key !== unit.key)
	delete state.arrivalSteps[unit.key]
	delete state.rebuiltSteps[unit.key]
	delete state.independentWaiting[unit.key]
	state.independentReleased = (state.independentReleased || []).filter(key => key !== unit.key)
	state.retreating = state.retreating.filter(p => p.unit !== unit.key)
	delete state.retreatReady[unit.key]
	delete state.retreatEdges[unit.key]
	state.ccb6Reserve = (state.ccb6Reserve || []).filter(p => p.unit !== unit.key)
	for (const status of state.formations || []) {
		status.attached = (status.attached || []).filter(key => key !== unit.key)
		status.support = (status.support || []).filter(key => key !== unit.key)
		delete status.hold[unit.key]
		delete status.holdSteps[unit.key]
		if (status.offMapTrains && status.offMapTrains.unit === unit.key) status.offMapTrains = null
	}
	state.pieces.push(S.newPiece(unit.key, face, hex, steps))
	if (state.unitActions) delete state.unitActions[unit.key]
	state.screening = state.screening.filter(key => key !== unit.key)
	L.ReinforcementFlow.NoteEntryControl(state, unit.side, hex)
	T.clearStackedScreens(state, hex)
	S.log(state, "自由摆棋：取子 " + unit.display + " → " + H.label(hex.q, hex.r))
}

function freeRemovePiece(state, arg) {
	const unit = arg && D.unit(arg.unit)
	const piece = unit ? S.pieceOf(state, unit.key) : null
	if (!unit || !piece) throw new Error("该棋子不在图上")
	if (!state.freeRemoved) state.freeRemoved = {}
	// 保存完整棋子（含原格），结束自由摆棋时自动放回，避免永久 limbo。
	state.freeRemoved[unit.key] = {
		q: piece.q,
		r: piece.r,
		face: piece.face,
		steps: S.stepCurrent(piece, unit),
		entryHex: piece.entryHex || null,
		entryTurn: piece.entryTurn || 0,
		reinforcementGrace: !!piece.reinforcementGrace,
		screened: state.screening.includes(unit.key),
	}
	state.pieces = state.pieces.filter(p => p !== piece)
	if (state.unitActions) delete state.unitActions[unit.key]
	state.screening = state.screening.filter(key => key !== unit.key)
	if (state.actingUnit === unit.key) state.actingUnit = null
	S.log(state, "自由摆棋：移除 " + unit.display)
}

// 结束自由摆棋：把移除的棋子放回原格（自由摆棋的移除是临时调试，不是歼灭）。
function restoreFreeRemoved(state) {
	const removed = state.freeRemoved || {}
	for (const key of Object.keys(removed)) {
		const saved = removed[key]
		const unit = D.unit(key)
		if (!unit || !Number.isInteger(saved.q) || !Number.isInteger(saved.r)) continue
		if (S.pieceOf(state, key)) continue
		const piece = S.newPiece(key, saved.face, { q: saved.q, r: saved.r }, saved.steps)
		piece.entryHex = saved.entryHex || null
		piece.entryTurn = saved.entryTurn || 0
		piece.reinforcementGrace = !!saved.reinforcementGrace
		state.pieces.push(piece)
		if (saved.screened && !state.screening.includes(key)) state.screening.push(key)
	}
	state.freeRemoved = {}
}

function freeFlipPiece(state, arg) {
	const unit = arg && D.unit(arg.unit)
	const piece = unit ? S.pieceOf(state, unit.key) : null
	if (!unit || !piece) throw new Error("该棋子不在图上")
	piece.face = (piece.face + 1) % unit.faces.length
	S.log(state, "自由摆棋：" + unit.display + " 翻面 → " + unit.faces[piece.face].faceName)
}

function doAction(state, player, action, arg) {
	currentAction = action
	currentActor = player
	recoveryOpenedThisAction = false
	if (player !== "Axis" && player !== "Allied")
		throw new Error("观战者不能操作")
	if (state.finished)
		throw new Error("剧本已结束")
	// 自由摆棋申请/答复与摆棋动作不按常规行动方限制。
	if (action === "request_free_placement") {
		requestFreePlacement(state, player)
		return commit(state)
	}
	if (action === "answer_free_placement") {
		answerFreePlacement(state, player, arg)
		return commit(state)
	}
	if (action === "cancel_free_placement") {
		const pending = state.pending
		if (!pending || pending.type !== "free_placement_request" || pending.from !== player)
			throw new Error("当前没有可撤回的自由摆棋申请")
		state.pending = null
		S.log(state, ">" + S.SIDE_CN[player] + " 撤回自由摆棋申请")
		return commit(state)
	}
	if (state.pending && state.pending.type === "free_placement_request")
		throw new Error("请先等待自由摆棋申请答复")
	if (state.freePlacement) {
		if (action === "free_place_piece") {
			freePlacementPiece(state, arg)
			return commit(state)
		}
		if (action === "free_add_piece") {
			freeAddPiece(state, arg)
			return commit(state)
		}
		if (action === "free_remove_piece") {
			freeRemovePiece(state, arg)
			return commit(state)
		}
		if (action === "free_flip_piece") {
			freeFlipPiece(state, arg)
			return commit(state)
		}
		throw new Error("自由摆棋中不能进行常规操作")
	}
	// 失败激活的“改为疲劳恢复”是一次性窗口：只有成功提交的动作会关闭它。
	if (state.pending && state.pending.side) {
		const type = state.pending.type
		const allowed = (action === "choose_combat" && (type === "combat_choice" || type === "move_choice"))
			|| (action === "choose_supply_route" && type === "supply_choice")
		if (!allowed) throw new Error("请先完成当前选择")
	}
	// 解除本方警戒不受行动方限制（C# 单位面板随时可清）。
	if (action === "clear_screen") {
		const unit = arg && D.unit(arg.unit)
		if (!unit || unit.side !== player) throw new Error("无效单位")
		if (!state.screening.includes(unit.key)) throw new Error("该单位不在警戒状态")
		state.screening = state.screening.filter(key => key !== unit.key)
		S.log(state, unit.display + " 解除警戒")
		return commit(state)
	}
	if (action === "leave_prepared") {
		const f = D.formation(arg && arg.formation)
		if (!f || !f.hasHq || f.side !== player) throw new Error("无效编队")
		if (!A.leavePrepared(state, f)) throw new Error("该编队没有防御准备")
		return commit(state)
	}
	const acting = actingSide(state)
	if (player !== acting)
		throw new Error("还没轮到你")

	if (action === "toggle_historical_weather") {
		state.historicalWeather = !state.historicalWeather
		S.log(state, "!使用历史天气：" + (state.historicalWeather ? "开启（下一回合起）" : "关闭（下一回合起）"))
		return commit(state)
	}
	if (action === "end_phase") {
		if (state.activeFormation)
			throw new Error("请先结束当前编队激活")
		advancePhase(state)
		return commit(state)
	}
	if (action === "end_activation") {
		if (!state.activeFormation)
			throw new Error("当前没有编队激活")
		endActivation(state)
		return commit(state)
	}
	if (action === "try_second") {
		trySecondActivation(state, arg)
		return commit(state)
	}
	if (action === "recover_activation") {
		recoverActivation(state)
		return commit(state)
	}
	if (action === "choose_supply_route") {
		chooseSupplyRoute(state, player, arg)
		return commit(state)
	}
	if (action === "activate") {
		activateFormation(state, arg)
		return commit(state)
	}
	if (action === "announce_brigades") {
		if (state.phase !== "增援" || state.reinforcementStep !== "宣布")
			throw new Error("现在不是装甲旅宣布阶段")
		const list = Array.isArray(arg) ? arg : []
		for (const brigade of list)
			if (!L.ReinforcementFlow.CanAnnounce(state, brigade))
				throw new Error("不能宣布该装甲旅：" + brigade)
		L.ReinforcementFlow.Announce(state, list)
		return commit(state)
	}
	if (action === "return_retreated") {
		if (state.phase !== "增援" || state.reinforcementStep !== "入场")
			throw new Error("现在不是增援入场阶段")
		const unit = arg && D.unit(arg.unit)
		if (!unit || unit.side !== state.phaseSide) throw new Error("无效单位")
		const field = new FieldRules(state, unit.side)
		const hex = arg && H.fromLabel(arg.hex)
		if (!hex || !L.ReinforcementFlow.ReturnRetreated(state, field, unit, hex))
			throw new Error("不能返回该格")
		return commit(state)
	}
	if (action === "place_reinforcement") {
		placeReinforcement(state, arg)
		return commit(state)
	}
	if (action === "entry_attack") {
		entryAttack(state, arg)
		return commit(state)
	}
	if (action === "record_entry_loss") {
		recordEntryLoss(state, arg)
		return commit(state)
	}
	if (action === "record_entry_retreat") {
		recordEntryRetreat(state, arg)
		return commit(state)
	}
	if (action === "record_entry_exit") {
		recordEntryExit(state, arg)
		return commit(state)
	}
	if (action === "mark_destroyed") {
		markDestroyed(state, arg)
		return commit(state)
	}
	if (action === "manual_step_loss") {
		manualStepLoss(state, arg)
		return commit(state)
	}
	if (action === "give_replacement") {
		giveReplacement(state, arg)
		return commit(state)
	}
	if (action === "move_unit") {
		if (state.pending && state.pending.side)
			throw new Error("请先完成当前选择")
		const piece = T_piece(state, arg)
		if (!piece || !arg || !arg.hex) throw new Error("无效移动")
		const before = cloneState(state)
		try {
			runMove(state, { unit: piece.unit, hex: arg.hex }, [], before)
		} catch (error) {
			if (!(error instanceof NeedChoice)) throw error
			restoreState(state, before)
			const request = error.request
			state.pending = {
				type: "move_choice",
				stage: request.kind,
				side: request.side,
				options: request.options,
				args: { unit: piece.unit, hex: arg.hex },
				orderSummary: "移动 " + D.unit(piece.unit).display + " → " + arg.hex,
				before,
				choices: [],
			}
			state.active = request.side
			S.log(state, "!等待" + S.SIDE_CN[request.side] + "选择：" + request.kind)
		}
		return commit(state)
	}
	if (action === "flip_unit") {
		const t = activeTactics(state)
		const piece = T_piece(state, arg)
		if (!t || !piece || !t.flip(piece))
			throw new Error("不能翻面")
		return commit(state)
	}
	if (action === "stop_unit") {
		const t = activeTactics(state)
		const piece = T_piece(state, arg)
		if (!t || !piece || !t.stopMovement(piece))
			throw new Error("不能停止")
		return commit(state)
	}
	if (action === "voluntary_exit") {
		const t = activeTactics(state)
		const piece = T_piece(state, arg)
		if (!t || !piece || !t.voluntaryExit(piece, arg && arg.edge))
			throw new Error("不能从该边缘离场")
		return commit(state)
	}
	if (action === "screen_unit") {
		const t = activeTactics(state)
		const piece = T_piece(state, arg)
		if (piece && state.commandResult === "失败" && !state.screening.includes(piece.unit))
			throw new Error("指控失败时不能进入警戒")
		if (!t || !piece || !t.screen(piece))
			throw new Error("不能进入/解除警戒")
		return commit(state)
	}
	if (action === "voluntary_retreat") {
		const t = activeTactics(state)
		const piece = T_piece(state, arg)
		if (!t || !piece || !t.voluntaryRetreat(piece, arg && arg.hex))
			throw new Error("不能主动撤退到该格")
		return commit(state)
	}
	if (action === "toggle_support") {
		assignmentToggleSupport(state, arg)
		return commit(state)
	}
	if (action === "attach_unit") {
		assignmentAttach(state, arg)
		return commit(state)
	}
	if (action === "release_unit") {
		assignmentRelease(state, arg)
		return commit(state)
	}
	if (action === "release_unassigned") {
		releaseUnassigned(state, arg)
		return commit(state)
	}
	if (action === "return_rebuilt") {
		returnRebuilt(state, arg)
		return commit(state)
	}
	if (action === "assign_arty") {
		const f = arg && D.formation(arg.formation)
		if (!f || !L.ArtilleryFlow.AssignPoint(state, new FieldRules(state, f.side), f))
			throw new Error("不能配属炮兵")
		return commit(state)
	}
	if (action === "release_arty") {
		const f = arg && D.formation(arg.formation)
		if (!f || !L.ArtilleryFlow.ReleasePoint(state, new FieldRules(state, f.side), f))
			throw new Error("不能释放炮兵")
		return commit(state)
	}
	if (action === "choose_combat") {
		chooseCombat(state, arg)
		return commit(state)
	}
	if (action === "forced_recovery") {
		applyForcedRecovery(state, arg)
		return commit(state)
	}
	if (action === "return_trains") {
		const f = arg && D.formation(arg.formation)
		if (!f || f.side !== player || state.activeFormation !== f.key) throw new Error("无效编队")
		if (!state.objectivesChosen) throw new Error("请先设置目标区")
		const status = S.formationState(state, f)
		const field = new FieldRules(state, f.side)
		const hq = field.hq(f)
		const hex = arg && H.fromLabel(arg.hex)
		if (!status.offMapTrains || !hq || !hex) throw new Error("当前没有可返回的运补队")
		const options = field.supplyOptions(f, hq, hex)
		if (!options.length) throw new Error("该格不能建立补给线")
		const trains = status.offMapTrains
		// 防御：任何路径都不应让同一单位同时存在两只运补队。
		if (S.pieceOf(state, trains.unit)) throw new Error("运补队已经在图上")
		status.offMapTrains = null
		trains.q = hex.q
		trains.r = hex.r
		trains.face = 1
		state.activationTrainsMoved = true
		state.pieces.push(trains)
		field.setSupply(f, options[0])
		S.log(state, ">" + f.display + " 运补队以失常面返回 " + H.label(hex.q, hex.r))
		return commit(state)
	}
	if (action === "set_supply_route") {
		const f = arg && D.formation(arg.formation)
		if (!f || f.side !== player) throw new Error("无效编队")
		const status = S.formationState(state, f)
		if (!status.routePending) throw new Error("当前没有待重建的主补给线")
		if (status.routeDeferred && state.activeFormation === f.key)
			throw new Error("指挥所移动后，待激活结束后再重建补给线")
		const field = new FieldRules(state, f.side)
		const hq = field.hq(f)
		const trains = field.trains(f)
		if (!hq || !trains) throw new Error("编队没有 HQ 或运补队")
		const options = field.supplyOptions(f, hq, trains, true)
		const plan = options.find(p => p.head.map(h => H.label(h.q, h.r)).join("|") === (arg.head || []).join("|"))
		if (!plan) throw new Error("无效补给路线")
		field.setSupply(f, plan)
		S.log(state, ">" + f.display + " 选择补给路线：" + plan.head.map(h => H.label(h.q, h.r)).join(" → "))
		return commit(state)
	}
	if (action === "set_objectives") {
		setObjectives(state, arg)
		return commit(state)
	}
	if (action === "order") {
		resolveOrder(state, arg)
		return commit(state)
	}
	throw new Error("无效操作：" + action)
}

// ---------------------------------------------------------------------------
// 撤销：只保存“己方动作 + 不掷骰 + 不改变行动方/阶段”的操作。
// 动作名白名单之外的任何成功动作都会清空撤销栈；掷骰通过 rng 是否变化判定。
// ---------------------------------------------------------------------------

const UNDO_ACTIONS = new Set([
	"set_objectives",
	"set_supply_route",
	"stop_unit",
	"screen_unit",
	"clear_screen",
	"leave_prepared",
	"flip_unit",
	"move_unit",
	"place_reinforcement",
	"return_retreated",
	"return_rebuilt",
	"return_trains",
	"give_replacement",
	"assign_arty",
	"release_arty",
	"release_unassigned",
	"attach_unit",
	"release_unit",
	"toggle_support",
	"forced_recovery",
	"voluntary_exit",
	"voluntary_retreat",
])

function undoSnapshot(state) {
	const copy = {}
	for (const key of Object.keys(state)) {
		if (key === "undo") continue
		copy[key] = state[key]
	}
	return JSON.parse(JSON.stringify(copy))
}

function undoMarker(state, player, action) {
	if (!UNDO_ACTIONS.has(action)) return null
	if (state.finished || state.pending || state.freePlacement) return null
	if (player !== actingSide(state)) return null
	return {
		player,
		snapshot: undoSnapshot(state),
		rng: state.rng,
		active: state.active,
		scenario: state.scenario,
		cols: state.cols || 31,
		phase: state.phase,
		turn: state.turn,
	}
}

function finishUndo(state, marker) {
	if (!marker) {
		state.undo = []
		return
	}
	if (state.rng !== marker.rng || state.active !== marker.active
		|| state.phase !== marker.phase || state.turn !== marker.turn
		|| state.pending || state.finished || state.freePlacement) {
		state.undo = []
		return
	}
	if (!Array.isArray(state.undo)) state.undo = []
	state.undo.push({ player: marker.player, state: marker.snapshot })
	if (state.undo.length > 20) state.undo.shift()
}

function undoLast(state, player) {
	if (state.finished) throw new Error("剧本已结束")
	if (state.pending || state.freePlacement) throw new Error("当前不能撤销")
	const stack = Array.isArray(state.undo) ? state.undo : []
	const entry = stack[stack.length - 1]
	if (!entry) throw new Error("没有可撤销的动作")
	if (entry.player !== player) throw new Error("只能撤销自己的动作")
	stack.pop()
	const snapshot = entry.state
	for (const key of Object.keys(state)) {
		if (key !== "undo") delete state[key]
	}
	Object.assign(state, JSON.parse(JSON.stringify(snapshot)))
	state.undo = stack
	S.log(state, ">" + S.SIDE_CN[player] + " 撤销上一步")
	return state
}

exports.action = function (state, player, action, arg) {
	currentAction = action
	currentActor = player
	recoveryOpenedThisAction = false
	if (player !== "Axis" && player !== "Allied")
		throw new Error("观战者不能操作")
	if (action === "undo")
		return undoLast(state, player)
	const marker = undoMarker(state, player, action)
	const result = doAction(state, player, action, arg)
	finishUndo(state, marker)
	return result
}

function activeTactics(state) {
	const f = state.activeFormation ? D.formation(state.activeFormation) : null
	return f ? new T.Tactics(state, f) : null
}

function T_piece(state, arg) {
	const key = typeof arg === "string" ? arg : arg && (arg.unit || arg.actor)
	if (!key || !state.activeFormation) return null
	const piece = state.pieces.find(p => p.unit === key)
	if (!piece) return null
	const unit = D.unit(piece.unit)
	if (!unit) return null
	const command = S.commandOf(state, unit)
	if (!command || command.key !== state.activeFormation) return null
	return piece
}

function cloneState(state) {
	const copy = JSON.parse(JSON.stringify(state))
	delete copy.pending
	delete copy.undo
	return copy
}

function restoreState(state, snapshot) {
	const undo = state.undo
	for (const key of Object.keys(state))
		delete state[key]
	Object.assign(state, JSON.parse(JSON.stringify(snapshot)))
	state.undo = undo
}

function serializeLanding(landing) {
	if (!landing) return null
	return {
		hex: landing.hex ? { q: landing.hex.q, r: landing.hex.r } : null,
		edge: landing.edge || null,
		controlLosses: landing.controlLosses || 0,
	}
}

function landingLabel(value) {
	if (!value) return "—"
	if (value.edge) return "从" + value.edge + "离场"
	if (value.hex)
		return "退至 " + H.label(value.hex.q, value.hex.r) + (value.controlLosses ? "（失去控制）" : "")
	return "—"
}

function serializeOrder(order) {
	return {
		kind: order.kind,
		actor: order.actor ? order.actor.unit : null,
		target: order.target && order.target.q != null ? H.label(order.target.q, order.target.r) : order.target,
		defender: order.originalDefender ? order.originalDefender.unit : (order.defender ? order.defender.unit : null),
		asset: order.asset || null,
		observer: order.observer ? order.observer.unit : null,
		assist: order.assist ? order.assist.unit : null,
		suppression: !!order.suppression,
		destructionPoints: order.destructionPoints || 0,
		advanceAssist: !!order.advanceAssist,
		usePreparedDefense: order.usePreparedDefense !== false,
	}
}

function deserializeOrder(state, saved) {
	return {
		kind: saved.kind,
		actor: state.pieces.find(p => p.unit === saved.actor) || null,
		target: H.fromLabel(saved.target),
		defender: saved.defender ? state.pieces.find(p => p.unit === saved.defender) || null : null,
		asset: saved.asset,
		observer: saved.observer ? state.pieces.find(p => p.unit === saved.observer) || null : null,
		assist: saved.assist ? state.pieces.find(p => p.unit === saved.assist) || null : null,
		suppression: !!saved.suppression,
		destructionPoints: saved.destructionPoints || 0,
		advanceAssist: !!saved.advanceAssist,
		usePreparedDefense: saved.usePreparedDefense !== false,
	}
}

class NeedChoice extends Error {
	constructor(request) {
		super("NEED_CHOICE")
		this.name = "NeedChoice"
		this.request = request
	}
}

// 6.3 地图外攻击：原版只做“声明”，不自动掷骰/结算；玩家在敌方棋子
// 详情里手工记录战损或溃退，清空入场格后再放置增援。
function entryAttack(state, arg) {
	clearResolvedEntryAttack(state)
	if (state.phase !== "激活" || !state.objectivesChosen || !state.activeFormation)
		throw new Error("只有激活阶段、选定目标区后才能进行地图外攻击")
	if (state.pending && state.pending.side)
		throw new Error("请先完成当前选择")
	if (state.entryAttackUnit || state.entryAttackHex)
		throw new Error("本次激活已经声明过地图外攻击，请先完成该次结算")
	const unit = arg && D.unit(arg.unit)
	if (!unit) throw new Error("无效单位")
	const arrival = L.ReinforcementFlow.ArrivalOf(state, unit)
	const field = new FieldRules(state, unit.side)
	if (!L.ReinforcementFlow.CanPlaceNow(state, unit, arrival))
		throw new Error("该单位现在不能入场")
	const hex = H.fromLabel(arg.hex)
	if (!hex) throw new Error("无效格号")
	const legal = L.ReinforcementFlow.OffMapAttackHexes(state, field, unit, arrival)
	if (!legal.some(h => h.q === hex.q && h.r === hex.r))
		throw new Error("该格不是可地图外攻击的入场格")
	const label = H.label(hex.q, hex.r)
	state.entryAttackUnit = unit.key
	state.entryAttackHex = label
	S.log(state, unit.display + " 声明从地图外攻击 " + label + "（6.3，视为完整 SNAFU，常规攻击 +2）")
	S.log(state, "!请在对方棋子详情中手工记录战损或溃退；清空该格后再放置增援")
}

// 手工记录 6.3 战果：仅限激活阶段、本次声明格上的敌方战斗单位。
function entryAttackTarget(state, unit) {
	if (state.phase !== "激活" || !state.activeFormation || !state.objectivesChosen || !unit)
		return null
	if (!state.entryAttackHex || !state.entryAttackUnit) return null
	if (unit.side === state.activeSide || unit.kind !== "战斗单位") return null
	const piece = S.pieceOf(state, unit.key)
	if (!piece || H.label(piece.q, piece.r) !== state.entryAttackHex) return null
	return piece
}

function recordEntryLoss(state, arg) {
	const unit = arg && D.unit(arg.unit)
	const piece = entryAttackTarget(state, unit)
	if (!piece) throw new Error("只能记录本次地图外攻击格上的敌方战斗单位")
	S.stepChange(state, piece, unit, -1)
}

function recordEntryRetreat(state, arg) {
	const unit = arg && D.unit(arg.unit)
	const piece = entryAttackTarget(state, unit)
	if (!piece) throw new Error("只能记录本次地图外攻击格上的敌方战斗单位")
	const hex = arg && H.fromLabel(arg.hex)
	if (!hex || !D.TERRAIN[H.label(hex.q, hex.r)])
		throw new Error("无效的溃退落点")
	const field = new FieldRules(state, unit.side)
	if (!field.canOccupy(hex, FieldRules.movement(D.face(unit, D.moveFaceOf(unit)))))
		throw new Error("该格不能作为溃退落点")
	piece.q = hex.q
	piece.r = hex.r
	piece.face = D.moveFaceOf(unit)
	if (unit.kind === "指挥所") {
		const formation = S.commandOf(state, unit)
		if (formation) {
			const status = S.formationState(state, formation)
			status.fatigue = Math.min(4, (status.fatigue || 0) + 1)
			status.prepared = false
			status.routePending = true
			status.routeDeferred = false
			status.supplyRoute = []
		}
	}
	state.screening = state.screening.filter(key => key !== unit.key)
	S.log(state, "手工记录战果：" + unit.display + " 溃退到 " + H.label(hex.q, hex.r))
}

function recordEntryExit(state, arg) {
	const unit = arg && D.unit(arg.unit)
	const piece = entryAttackTarget(state, unit)
	if (!piece) throw new Error("只能记录本次地图外攻击格上的敌方战斗单位")
	if (!unit.faces.some(face => face.move > 0)) throw new Error("该单位不能离图")
	state.pieces = state.pieces.filter(p => p !== piece)
	state.screening = state.screening.filter(key => key !== unit.key)
	piece.face = D.moveFaceOf(unit)
	state.retreating.push(piece)
	state.retreatReady[unit.key] = state.turn + 1
	S.log(state, unit.display + " 溃退离图，下回合增援阶段返回")
}

// FormationDetailForm 的“损失 1 兵力”手工裁决：激活阶段对任意在图上单位生效。
function manualStepLoss(state, arg) {
	if (state.phase !== "激活")
		throw new Error("只能在本方激活阶段手工记录战损")
	const unit = arg && D.unit(arg.unit)
	const piece = unit ? S.pieceOf(state, unit.key) : null
	if (!unit || !piece)
		throw new Error("该单位不在图上")
	if (!(unit.maxSteps > 0))
		throw new Error("该单位没有兵力")
	S.stepChange(state, piece, unit, -1)
}

// FormationDetailForm.ToggleDestroyed（规则模式）：激活阶段的手工战果裁决。
// 原版允许对任何图上的单位标记歼灭，不受 6.3 战斗单位限制；
// 这是清空仅由 HQ/保障队占据的入场格的唯一原版途径。
function markDestroyed(state, arg) {
	const unit = arg && D.unit(arg.unit)
	if (!unit) throw new Error("无效单位")
	if (state.phase !== "激活") throw new Error("只能在本方激活阶段标记歼灭")
	const piece = S.pieceOf(state, unit.key)
	if (!piece) throw new Error("该单位不在图上")
	if (state.destroyed.includes(unit.key)) throw new Error("该单位已被歼灭")
	const steps = S.stepCurrent(piece, unit)
	require("./lib/step-loss.js").record(state, unit, steps, true)
	state.pieces = state.pieces.filter(p => p !== piece)
	state.screening = state.screening.filter(key => key !== unit.key)
	if (state.actingUnit === unit.key) state.actingUnit = null
	if (state.unitActions) delete state.unitActions[unit.key]
	state.destroyed.push(unit.key)
	require("./lib/chir-returns.js").schedule(state, unit)
	S.log(state, "战斗判定：单位被歼灭 — " + unit.display)
}

function runCombat(state, order, choices, before) {
	let cursor = 0
	const need = (kind, side, options) => {
		if (cursor < choices.length) {
			const picked = choices[cursor++]
			if (picked.kind !== kind)
				throw new Error("选择顺序不一致：" + picked.kind + " / " + kind)
			S.log(state, ">" + S.SIDE_CN[picked.side || side] + " 选择：" + picked.label)
			return picked.value
		}
		throw new NeedChoice({ kind, side, options })
	}
	const defenderSide = order.defender ? (D.unit(order.defender.unit) || {}).side : null
	const unitOptions = list => list.map(p => {
		const unit = D.unit(p.unit)
		return {
			value: p.unit,
			label: unit.display + " · " + H.label(p.q, p.r) + " · 兵力 " + S.stepCurrent(p, unit) + "/" + unit.maxSteps,
		}
	})
	const chooser = {
		defender: list => {
			const value = need("defender", defenderSide, unitOptions(list))
			return list.find(p => p.unit === value) || list[0]
		},
		loss: list => {
			const value = need("loss", defenderSide, unitOptions(list))
			return list.find(p => p.unit === value) || list[0]
		},
		retreat: (side, units, landings) => {
			const options = landings.map(l => {
				const value = serializeLanding(l)
				return { value, label: landingLabel(value) }
			})
			return need("retreat", side, options)
		},
	}
	const t = new T.Tactics(state, D.formation(state.activeFormation))
	if (order.actor && order.target) {
		const targets = t.targets(order.actor, order.kind) || []
		if (!targets.some(h => h.q === order.target.q && h.r === order.target.r))
			throw new Error("该战术动作不合法")
		if (order.defender && !t.targetUnits(order.actor, order.target, order.kind).includes(order.defender))
			throw new Error("该战术动作不合法")
	}
	// 防御准备由攻方在战斗面板勾选（C# Desk 4621-4626 / TacticalOrder 默认 true）。
	if (order.actor && order.target) {
		const actor = D.unit(order.actor.unit)
		const defender = order.defender ? D.unit(order.defender.unit) : null
		const parts = [order.kind + "：" + actor.display + " → " + H.label(order.target.q, order.target.r)]
		if (defender) parts.push("守军 " + defender.display)
		if (order.asset) parts.push("火力 " + order.asset)
		if (order.observer) parts.push("观测 " + D.unit(order.observer.unit).display)
		if (order.assist) parts.push("助攻 " + D.unit(order.assist.unit).display + (order.advanceAssist ? "（随同推进）" : ""))
		if (order.suppression) parts.push("压制轰击")
		else if (order.destructionPoints > 0) parts.push("杀伤轰击 " + order.destructionPoints + " 点")
		S.log(state, (D.unit(order.actor.unit).side === "Axis" ? ".h3ax " : ".h3al ") + parts.join(" · "))
		try {
			const preview = t.preview(order)
			if (preview && preview.modifiers && preview.modifiers.length)
				S.log(state, ">战斗修正：" + preview.modifiers.map(([name, value]) => name + " " + A.signed(value)).join("、"))
		} catch (error) {
			// Preview is informational; resolve still validates the order.
		}
	}
	let ok = false
	try {
		ok = t.resolve(order, chooser)
	} catch (error) {
		if (error instanceof NeedChoice) throw error
		restoreState(state, before)
		throw error
	}
	if (!ok) {
		restoreState(state, before)
		throw new Error("该战术动作不合法")
	}
	state.pending = null
	S.log(state, ">战斗结算完成")
}

function runMove(state, args, choices, before) {
	let cursor = 0
	const need = (kind, side, options) => {
		if (cursor < choices.length) {
			const picked = choices[cursor++]
			if (picked.kind !== kind)
				throw new Error("选择顺序不一致：" + picked.kind + " / " + kind)
			S.log(state, ">" + S.SIDE_CN[picked.side || side] + " 选择：" + picked.label)
			return picked.value
		}
		throw new NeedChoice({ kind, side, options })
	}
	const t = new T.Tactics(state, D.formation(state.activeFormation))
	const piece = state.pieces.find(p => p.unit === args.unit)
	const target = H.fromLabel(args.hex)
	if (!piece || !target)
		throw new Error("无效移动")
	const chooser = {
		retreat: (side, units, landings) => {
			const options = landings.map(l => {
				const value = serializeLanding(l)
				return { value, label: landingLabel(value) }
			})
			return need("retreat", side, options)
		},
	}
	let ok = false
	try {
		ok = t.move(piece, target, chooser)
	} catch (error) {
		if (error instanceof NeedChoice) throw error
		restoreState(state, before)
		throw error
	}
	if (!ok) {
		restoreState(state, before)
		throw new Error("不能移动到该格")
	}
	state.pending = null
}

function resolveOrder(state, arg) {
	if (state.pending && state.pending.side)
		throw new Error("请先完成当前选择")
	if (!arg || !arg.actor || !arg.target || !arg.kind)
		throw new Error("需要 actor/target/kind")
	const piece = T_piece(state, arg)
	if (!piece)
		throw new Error("该单位不属于当前激活编队")
	const order = {
		kind: arg.kind,
		actor: piece,
		target: H.fromLabel(arg.target) || arg.target,
		defender: arg.defender ? state.pieces.find(p => p.unit === arg.defender) : null,
		asset: arg.asset,
		observer: arg.observer ? state.pieces.find(p => p.unit === arg.observer) : null,
		assist: arg.assist ? state.pieces.find(p => p.unit === arg.assist) : null,
		suppression: !!arg.suppression,
		destructionPoints: arg.destructionPoints || 0,
		advanceAssist: !!arg.advanceAssist,
		usePreparedDefense: arg.usePreparedDefense !== false,
	}
	if (!order.defender) {
		const target = H.fromLabel(arg.target)
		const candidates = target ? state.pieces.filter(p => {
			const u = D.unit(p.unit)
			return u && u.side !== D.unit(piece.unit).side && p.q === target.q && p.r === target.r && u.kind === "战斗单位"
		}) : []
		if (candidates.length) order.defender = candidates[0]
	}
	const before = cloneState(state)
	try {
		runCombat(state, order, [], before)
	} catch (error) {
		if (!(error instanceof NeedChoice)) throw error
		restoreState(state, before)
		const request = error.request
		state.pending = {
			type: "combat_choice",
			stage: request.kind,
			side: request.side,
			options: request.options,
			order: serializeOrder(order),
			orderSummary: order.kind + " · " + D.unit(order.actor.unit).display + " → " + H.label(order.target.q, order.target.r),
			before,
			choices: [],
		}
		state.active = request.side
		S.log(state, "!等待" + S.SIDE_CN[request.side] + "选择：" + request.kind)
	}
}

function chooseCombat(state, arg) {
	const pending = state.pending
	if (!pending || !pending.side)
		throw new Error("当前没有待选择项")
	if (pending.type !== "combat_choice" && pending.type !== "move_choice")
		throw new Error("当前选择不是战斗/移动选择")
	if (!Array.isArray(pending.choices) || !Array.isArray(pending.options) || !pending.before)
		throw new Error("选择数据损坏")
	const option = pending.options.find(o => JSON.stringify(o.value) === JSON.stringify(arg && arg.choice))
	if (!option)
		throw new Error("无效选择")
	const choices = pending.choices.concat([{
		kind: pending.stage,
		side: pending.side,
		value: option.value,
		label: option.label,
	}])
	const before = pending.before
	restoreState(state, before)
	state.pending = null
	if (pending.type === "move_choice") {
		try {
			runMove(state, pending.args, choices, before)
		} catch (error) {
			if (!(error instanceof NeedChoice)) throw error
			restoreState(state, before)
			const request = error.request
			state.pending = {
				type: "move_choice",
				stage: request.kind,
				side: request.side,
				options: request.options,
				args: pending.args,
				orderSummary: pending.orderSummary,
				before,
				choices,
			}
			state.active = request.side
			S.log(state, "!等待" + S.SIDE_CN[request.side] + "选择：" + request.kind)
		}
		return
	}
	const order = deserializeOrder(state, pending.order)
	try {
		runCombat(state, order, choices, before)
	} catch (error) {
		if (!(error instanceof NeedChoice)) throw error
		restoreState(state, before)
		const request = error.request
		state.pending = {
			type: "combat_choice",
			stage: request.kind,
			side: request.side,
			options: request.options,
			order: serializeOrder(order),
			orderSummary: order.kind + " · " + D.unit(order.actor.unit).display + " → " + H.label(order.target.q, order.target.r),
			before,
			choices,
		}
		state.active = request.side
		S.log(state, "!等待" + S.SIDE_CN[request.side] + "选择：" + request.kind)
	}
}

function advancePhase(state) {
	if (state.phase === "增援") {
		if (state.reinforcementStep === "补员") {
			const unused = L.ReplacementFlow.UnusedCandidate(state)
			if (unused)
				throw new Error("还有可补员单位：" + unused.display)
			P.PhaseFlow.FinishReplacement(state)
			return
		}
		if (state.reinforcementStep === "入场") {
			const required = L.ReinforcementFlow.RequiredPlacement(state, state.phaseSide)
			if (required)
				throw new Error("请先放置增援：" + required.display)
			P.PhaseFlow.FinishPlacement(state)
			return
		}
	}
	if (state.phase === "配属") {
		P.PhaseFlow.FinishAssignment(state)
		return
	}
	if (state.phase === "激活") {
		if (!allActivated(state))
			throw new Error("双方还有编队未激活")
		endTurn(state)
		return
	}
	throw new Error("未知阶段：" + state.phase)
}

function allActivated(state) {
	return P.PhaseFlow.Activatable(state, "Axis").length === 0
		&& P.PhaseFlow.Activatable(state, "Allied").length === 0
}

// 手工裁决可能歼灭当前行动方最后一个可用 HQ；此时必须把行动权交给仍有编队的一方，
// 否则 activate 对已关闭编队只会静默失败、end_phase 也不会出现。
function ensureActiveSide(state) {
	if (state.finished || state.phase !== "激活" || state.activeFormation) return
	const side = state.activeSide
	if (P.PhaseFlow.Activatable(state, side).length !== 0) return
	const other = side === "Axis" ? "Allied" : "Axis"
	if (P.PhaseFlow.Activatable(state, other).length > 0)
		state.activeSide = other
}

function activateFormation(state, arg) {
	if (state.phase !== "激活")
		throw new Error("现在不是激活阶段")
	const key = typeof arg === "string" ? arg : arg && (arg.formation || arg.key)
	const mode = (arg && arg.mode) || "常规激活"
	const f = D.formation(key)
	if (!f || !f.hasHq)
		throw new Error("无效编队")
	if (f.side !== state.activeSide)
		throw new Error("还没轮到你")
	if (state.activeFormation)
		throw new Error("请先结束当前编队激活")
	const currentStatus = S.formationState(state, f)
	if (currentStatus.destroyedByLosses)
		throw new Error("编队已摧毁，须等待增援重返")
	if (currentStatus.closed)
		throw new Error("该编队本回合已结束")
	if (S.isDone(state, f.key) && !P.PhaseFlow.HasOpeningSecondActivation(state, f))
		throw new Error("该编队本回合已激活")
	// C# Desk 2002：激活前先处理待重建主补给线。
	if (offerRoutes(state, null, { kind: "activate", arg })) {
		if (state.pending) return
		refreshAll(state)
	}
	const field = new FieldRules(state, f.side)
	const second = P.PhaseFlow.HasOpeningSecondActivation(state, f)
	if (mode === "疲劳恢复") {
		if (second || !field.completeMsr(f))
			throw new Error("疲劳恢复需要完整主补给线，只能在初次激活执行")
	} else if (mode === "防御准备") {
		if (!A.canPrepare(state, field, f, second))
			throw new Error("当前不能进入或保持防御准备")
	}
	const out = {}
	if (!P.PhaseFlow.StartActivation(state, f, out)) {
		// 开局二次激活失败时 StartActivation 已执行 FinishActivation；
		// 与 C# 一样保留“失败并关闭编队”的结果，而不是回滚。
		if (S.formationState(state, f).closed) {
			S.log(state, "!" + (out.reason || (f.display + " 二次激活失败")))
			return
		}
		throw new Error(out.reason || "无法激活该编队")
	}
	resetTactics(state)
	A.begin(state, field, f, mode)
	// C# Desk.BeginCommand 1512：失败后立刻询问是否改为疲劳恢复；
	// 这里用一次性窗口表示“尚未做任何战术动作”。
	state.recoveryWindow = state.commandResult === "失败" && state.activationNumber === 1
		&& field.completeMsr(f)
	if (state.recoveryWindow) recoveryOpenedThisAction = true
	state.objectivesChosen = state.commandResult === "疲劳恢复"
		|| (state.commandResult === "失败" && !S.formationState(state, f).prepared)
	if (state.commandResult === "疲劳恢复") {
		endActivation(state)
		return
	}
}

function assignmentFormation(state, key) {
	if (state.phase !== "配属") throw new Error("现在不是配属阶段")
	const f = D.formation(key)
	if (!f || f.side !== state.phaseSide) throw new Error("不是本方编队")
	return f
}

function assignmentToggleSupport(state, arg) {
	const f = assignmentFormation(state, arg && arg.formation)
	const unit = D.unit(arg && arg.unit)
	if (!unit || unit.side !== f.side) throw new Error("无效单位")
	const field = new FieldRules(state, f.side)
	const target = arg && arg.hex ? H.fromLabel(arg.hex) : (state.pieces.find(p => p.unit === unit.key) || field.hq(f))
	const out = {}
	if (!L.AssignmentFlow.ToggleSupport(state, field, f, unit, target, out))
		throw new Error(out.reason || "不能切换支援状态")
}

function assignmentAttach(state, arg) {
	const f = assignmentFormation(state, arg && arg.formation)
	const unit = D.unit(arg && arg.unit)
	if (!unit || unit.side !== f.side) throw new Error("无效单位")
	const field = new FieldRules(state, f.side)
	let target = arg && arg.hex ? H.fromLabel(arg.hex) : null
	if (!arg || !arg.support) {
		if (!target) target = field.assembly(f, unit)[0] || null
		if (!target) throw new Error("没有合法集结格")
	}
	if (!L.AssignmentFlow.Attach(state, field, f, unit, target, !!(arg && arg.support)))
		throw new Error("不能配属该单位")
}

function assignmentRelease(state, arg) {
	const f = assignmentFormation(state, arg && arg.formation)
	const unit = D.unit(arg && arg.unit)
	if (!unit || unit.side !== f.side) throw new Error("无效单位")
	const field = new FieldRules(state, f.side)
	const offMap = !arg || arg.offMap !== false
	const hex = arg && arg.hex ? H.fromLabel(arg.hex) : null
	const status = S.formationState(state, f)
	if (!offMap && status.support.includes(unit.key) && !hex)
		throw new Error("支援单位退出支援时必须选择集结格")
	if (!L.AssignmentFlow.Release(state, field, f, unit, offMap, hex))
		throw new Error("不能解除配属")
}

// FormationDetail 1097-1118：未配属的独立单位退到地图外等待。
function releaseUnassigned(state, arg) {
	if (state.phase !== "配属") throw new Error("现在不是配属阶段")
	const unit = D.unit(arg && arg.unit)
	if (!unit || unit.side !== state.phaseSide || unit.formation !== "独立")
		throw new Error("无效独立单位")
	if (S.commandOf(state, unit)) throw new Error("该单位已经配属")
	if (state.independentReleased.includes(unit.key)) throw new Error("该单位已经退到地图外")
	const piece = state.pieces.find(p => p.unit === unit.key)
	if (!piece) throw new Error("该单位不在图上")
	if (!unit.faces.some(face => face.move > 0)) throw new Error("该单位不能移动")
	const field = new FieldRules(state, unit.side)
	if (!L.AssignmentFlow.HasTransportLink(field, unit, piece))
		throw new Error("该单位没有运输线")
	state.pieces = state.pieces.filter(p => p !== piece)
	state.screening = state.screening.filter(k => k !== unit.key)
	state.independentWaiting[unit.key] = S.stepCurrent(piece, unit)
	S.log(state, unit.display + " 退到地图外等待配属")
}

// FormationDetail 620-639：已累计重建兵力但还没入场的单位，在增援入场
// 或当前激活编队时选择重建格返回。
function returnRebuilt(state, arg) {
	const unit = D.unit(arg && arg.unit)
	if (!unit) throw new Error("无效单位")
	const f = S.commandOf(state, unit) || D.formation(unit.side + "|" + unit.formation)
	if (!f || !f.hasHq) throw new Error("单位没有编队")
	const acting = actingSide(state)
	const allowed = f.side === acting && ((state.phase === "增援" && state.reinforcementStep === "入场")
		|| (state.phase === "激活" && state.activeFormation === f.key))
	if (!allowed) throw new Error("现在不能返回重建单位")
	const field = new FieldRules(state, unit.side)
	const hex = arg && arg.hex ? H.fromLabel(arg.hex) : null
	if (!hex) throw new Error("需要重建格")
	if (!L.ReplacementFlow.ReturnRebuilt(state, field, f, unit, hex))
		throw new Error("不能在该格返回")
}

function applyForcedRecovery(state, arg) {
	if (state.phase !== "配属") throw new Error("现在不是配属阶段")
	const f = arg && D.formation(arg.formation)
	if (!f || f.side !== state.phaseSide) throw new Error("无效编队")
	const status = S.formationState(state, f)
	if (!f.hasHq || !P.PhaseFlow.InPlay(state, f) || status.fatigue !== 3 || status.closed || status.forcedSecond)
		throw new Error("该编队不需要强制恢复")
	if (arg.keep) {
		status.forcedSecond = true
		if (!S.isDone(state, f.key)) state.done.push(f.key)
		S.log(state, ">" + f.display + " 强制恢复抉择：保留疲劳，仅尝试二次激活")
	} else {
		status.fatigue--
		status.closed = true
		if (!S.isDone(state, f.key)) state.done.push(f.key)
		S.log(state, ">" + f.display + " 强制恢复，疲劳降至 2，本回合结束激活")
	}
}

function setObjectives(state, arg) {
	if (state.phase !== "激活" || !state.activeFormation)
		throw new Error("当前没有编队激活")
	if (state.objectivesChosen)
		throw new Error("目标区已经设置")
	const f = D.formation(state.activeFormation)
	const t = new T.Tactics(state, f)
	const labels = Array.isArray(arg && arg.hexes) ? arg.hexes.map(String) : []
	if (!labels.length) {
		state.activationTargets = []
		state.activationObjective = false
		state.objectivesChosen = true
		S.log(state, "目标区：不设置")
		return
	}
	const choices = new Set(t.objectiveChoices().map(h => H.label(h.q, h.r)))
	for (const label of labels)
		if (!choices.has(label))
			throw new Error("目标格不合法：" + label)
	const full = state.commandResult === "完全通过"
	if (full ? labels.length !== 2 : labels.length !== 1)
		throw new Error("目标区数量不符合指控结果")
	state.activationTargets = labels.slice()
	state.activationObjective = true
	state.objectivesChosen = true
	S.log(state, "目标区：" + labels.join("、"))
}

function resetTactics(state) {
	state.actingUnit = null
	state.tacticalStateInitialized = true
	state.objectivesChosen = false
	state.activationArtySpent = 0
	state.unitActions = {}
	state.trafficHexes = []
	state.attackedHexes = []
	state.barragedHexes = []
	state.temporaryDroppedSupport = []
	state.spottingUnits = []
	state.activationTargets = []
	state.activationCombat = 0
	state.activationObjective = false
	state.activationFlipped = []
	state.entryAttackUnit = null
	state.entryAttackHex = null
	state.recoveryWindow = false
	const f = state.activeFormation ? D.formation(state.activeFormation) : null
	if (f) {
		const hq = state.pieces.find(p => p.unit === f.key + "|HQ")
		for (const piece of state.pieces) {
			const unit = D.unit(piece.unit)
			if (!unit) continue
			const command = S.commandOf(state, unit)
			if (!command || command.key !== f.key) continue
			if (unit.kind === "保障队" || (hq && H.distance(piece, hq) <= f.radius))
				state.spottingUnits.push(piece.unit)
		}
	}
}

function canLeaveActingUnit(state) {
	if (!state.actingUnit) return true
	const piece = state.pieces.find(p => p.unit === state.actingUnit)
	const t = activeTactics(state)
	if (!piece || !t) return true
	const action = T.action(state, piece)
	if (action.blockingEngagement && !action.triedBlockingEngagement)
		return t.targets(piece, "交火").length === 0
	return true
}

function trySecondActivation(state, arg) {
	if (!canLeaveActingUnit(state))
		throw new Error("当前单位还有必须进行的阻击交火")
	if (!state.activeFormation) throw new Error("当前没有编队激活")
	if (state.activationNumber !== 1) throw new Error("二次激活只能在第一次激活结束时尝试")
	if (state.commandResult === "疲劳恢复") throw new Error("疲劳恢复激活不能尝试二次激活")
	const f = D.formation(state.activeFormation)
	if (!f) throw new Error("无效编队")
	if (S.formationState(state, f).fatigue >= 4) throw new Error("疲劳 4 不能尝试二次激活")
	const keepPrepared = !!(arg && arg.prepared)
	if (offerRoutes(state, f.key, { kind: "try_second" })) {
		if (state.pending) return
		refreshSupply(state)
	}
	const field = new FieldRules(state, f.side)
	A.cleanup(state, field, f)
	DEST.sweep(state)
	if (S.formationState(state, f).destroyedByLosses) {
		state.activationTargets = []
		state.activationObjective = false
		P.PhaseFlow.FinishActivation(state, f)
		S.log(state, f.display + " 编队摧毁，结束激活")
		return
	}
	if (!A.trySecond(state, f)) {
		state.activationTargets = []
		state.activationObjective = false
		P.PhaseFlow.FinishActivation(state, f)
		S.log(state, f.display + " 二次激活失败，结束激活")
		return
	}
	state.activationNumber = 2
	resetTactics(state)
	const status = S.formationState(state, f)
	A.begin(state, field, f, status.prepared && keepPrepared ? "防御准备" : "常规激活")
	state.recoveryWindow = false
	state.objectivesChosen = state.commandResult === "疲劳恢复"
		|| (state.commandResult === "失败" && !status.prepared)
	S.log(state, f.display + " 二次激活成功")
	if (state.commandResult === "疲劳恢复")
		endActivation(state)
}

function recoverActivation(state) {
	if (!state.activeFormation) throw new Error("当前没有编队激活")
	if (!state.recoveryWindow) throw new Error("已经进行过行动，不能再改为疲劳恢复")
	if (!canLeaveActingUnit(state)) throw new Error("当前单位还有必须进行的阻击交火")
	if (state.activationNumber !== 1 || state.commandResult !== "失败")
		throw new Error("只有第一次激活指控失败时才能改为疲劳恢复")
	const f = D.formation(state.activeFormation)
	const field = new FieldRules(state, f.side)
	if (!field.completeMsr(f)) throw new Error("主补给线不完整，不能改为疲劳恢复")
	A.recover(state, field, f)
	state.objectivesChosen = true
	endActivation(state)
}

function endActivation(state) {
	if (!canLeaveActingUnit(state))
		throw new Error("当前单位还有必须进行的阻击交火")
	if (!state.objectivesChosen)
		throw new Error("请先设置目标区")
	const f = D.formation(state.activeFormation)
	if (!f) throw new Error("当前没有编队激活")
	if (L.ReinforcementFlow.Brigades.includes(f.id)) {
		const waiting = L.ReinforcementFlow.WaitingBrigadeUnit(state, f.id)
		if (waiting) throw new Error("宣布入场的装甲旅须于同回合入场，请先放置 " + waiting.display)
	}
	// C# Desk.FinishCommand 1540：Cleanup 前先处理待重建路线。
	if (offerRoutes(state, f.key, { kind: "end_activation" })) {
		if (state.pending) return
		refreshSupply(state)
	}
	const field = new FieldRules(state, f.side)
	A.cleanup(state, field, f)
	DEST.sweep(state)
	state.activationTargets = []
	state.activationObjective = false
	// 6.3 声明与目标区只属于本次激活；结束后不能继续手工记录战果或放置增援。
	state.objectivesChosen = false
	state.actingUnit = null
	state.entryAttackUnit = null
	state.entryAttackHex = null
	state.recoveryWindow = false
	P.PhaseFlow.FinishActivation(state, f)
}

function placeReinforcement(state, arg) {
	const activation = state.phase === "激活" && !!state.activeFormation && state.objectivesChosen
	if (!activation && (state.phase !== "增援" || state.reinforcementStep !== "入场"))
		throw new Error("现在不是增援入场阶段")
	if (!arg || !arg.unit || !arg.hex)
		throw new Error("需要单位与目标格")
	const unit = D.unit(arg.unit)
	if (!unit || unit.side !== actingSide(state))
		throw new Error("无效增援单位")
	const field = new FieldRules(state, unit.side)
	const arrival = L.ReinforcementFlow.ArrivalOf(state, unit)
	if (!L.ReinforcementFlow.CanPlaceNow(state, unit, arrival))
		throw new Error("该单位现在不能入场")
	const face = arg.face == null ? L.ReinforcementFlow.Face(state, unit) : arg.face | 0
	const hex = typeof arg.hex === "string" ? H.fromLabel(arg.hex) : arg.hex
	if (!hex)
		throw new Error("无效格号")
	if (!L.ReinforcementFlow.Place(state, field, unit, arrival, hex, face, !!arg.support))
		throw new Error("该单位不能放在这里")
	// 本次 6.3 声明随该单位的入场完成；允许同一激活中后续单位再声明。
	if (state.entryAttackUnit === unit.key) {
		state.entryAttackUnit = null
		state.entryAttackHex = null
	}
	// Desk 2732-2738：激活中入场的战斗单位若可选中，纳入当前 Tactics 的行动状态。
	if (activation) {
		const f = S.commandOf(state, unit)
		const piece = state.pieces.find(p => p.unit === unit.key)
		if (f && piece && unit.kind === "战斗单位") {
			const t = new T.Tactics(state, f)
			if (t.canSelect(piece)) t.begin(piece)
		}
	}
}

function giveReplacement(state, arg) {
	if (state.phase !== "增援" || state.reinforcementStep !== "补员")
		throw new Error("现在不是补员阶段")
	if (!arg || !arg.unit)
		throw new Error("需要单位")
	const unit = D.unit(arg.unit)
	if (!unit || unit.side !== state.phaseSide)
		throw new Error("无效单位")
	const f = S.commandOf(state, unit) || D.formation(unit.side + "|" + unit.formation)
	if (!f) throw new Error("单位没有编队")
	const field = new FieldRules(state, unit.side)
	const target = arg.hex ? H.fromLabel(arg.hex) : null
	if (!L.ReplacementFlow.Give(state, field, f, unit, target))
		throw new Error("该单位不能补员")
}

// 服务器契约：result 必须是 "Axis" / "Allied" / "Draw"（RTT 用角色名判胜、计分、ELO）。
// 中文结果只写入 victoryText 供界面展示，不能写进 state.result。
function resultCode(outcome) {
	if (/苏军/.test(outcome || "")) return "Allied"
	if (/德军|轴心/.test(outcome || "")) return "Axis"
	return "Draw"
}

// 本回合宣布的装甲旅单位若到回合结束仍未入场，按错过入场处理，避免无限 pending。
function missPendingBrigades(state) {
	for (const unit of D.UNITS) {
		if (unit.side !== "Axis") continue
		const turn = state.brigadeTurns && state.brigadeTurns[unit.formation]
		if (turn !== state.turn) continue
		const arrival = L.ReinforcementFlow.ArrivalOf(state, unit)
		if (!L.ReinforcementFlow.IsPending(state, arrival)) continue
		if (!state.missedReinforcements.includes(unit.key)) state.missedReinforcements.push(unit.key)
		S.log(state, "!" + unit.display + " 本回合未完成入场，按错过增援处理")
	}
}

function endTurn(state) {
	if (state.turn >= D.turnsFor(state.scenario).length) {
		state.finished = true
		const result = P.VictoryFlow.Evaluate(state)
		const text = "剧本 " + state.scenario + " 结束：" + result.outcome + "，" + result.totals
		S.log(state, ".h1 " + text)
		state.result = resultCode(result.outcome)
		state.victoryText = text
		return
	}
	state.turn++
	S.beginTurn(state)
	L.ReinforcementFlow.ScenarioEvents(state)
}

exports.query = function (state, player, q, params) {
	if (player !== "Axis" && player !== "Allied")
		return null
	if (q === "unit") {
		const key = params && params.unit
		const piece = state.pieces.find(p => p.unit === key)
		const f = state.activeFormation ? D.formation(state.activeFormation) : null
		if (!piece || !f || f.side !== player)
			return { unit: key, reachable: [], targets: {}, movementLeft: 0 }
		const t = new T.Tactics(state, f)
		const reach = t.reachable(piece)
		const targets = {}
		for (const kind of ["交火", "射击", "常规攻击", "冲击", "侦察", "杀伤轰击"]) {
			try {
				targets[kind] = t.targets(piece, kind).map(h => H.label(h.q, h.r))
			} catch (error) {
				targets[kind] = []
			}
		}
		let exits = []
		let hqRetreat = []
		let voluntary = []
		try { exits = t.voluntaryExits(piece).map(e => e.edge) } catch (error) { exits = [] }
		try { hqRetreat = t.hqRetreatHexes(piece, true).map(h => H.label(h.q, h.r)) } catch (error) { hqRetreat = [] }
		try { voluntary = t.voluntaryRetreatHexes(piece).map(h => H.label(h.q, h.r)) } catch (error) { voluntary = [] }
		const orders = {}
		for (const kind of ["射击", "交火", "常规攻击", "冲击", "侦察", "杀伤轰击"]) {
			try { orders[kind] = t.canOrder(piece, kind) } catch (error) { orders[kind] = false }
		}
		let canFlip = false
		let canScreen = false
		try { canFlip = t.canFlip(piece) } catch (error) { canFlip = false }
		try { canScreen = t.canScreen(piece) } catch (error) { canScreen = false }
		return {
			unit: key,
			reachable: Object.keys(reach),
			stops: Object.keys(reach).filter(label => reach[label] && reach[label].stop),
			targets,
			orders,
			exits,
			hqRetreat,
			voluntary,
			movementLeft: t.movementLeft(piece),
			canFlip,
			canScreen,
			canStop: state.actingUnit === piece.unit,
		}
	}
	if (q === "preview") {
		const f = state.activeFormation ? D.formation(state.activeFormation) : null
		if (!f || f.side !== player || !params)
			return null
		const t = new T.Tactics(state, f)
		const order = {
			kind: params.kind,
			actor: state.pieces.find(p => p.unit === params.actor),
			target: params.target,
			defender: params.defender ? state.pieces.find(p => p.unit === params.defender) : null,
			asset: params.asset,
			observer: params.observer ? state.pieces.find(p => p.unit === params.observer) : null,
			assist: params.assist ? state.pieces.find(p => p.unit === params.assist) : null,
			suppression: !!params.suppression,
			destructionPoints: params.destructionPoints || 0,
			usePreparedDefense: params.usePreparedDefense !== false,
		}
		if (order.actor && !order.defender) {
			const target = H.fromLabel(order.target)
			const candidates = target ? state.pieces.filter(p => {
				const u = D.unit(p.unit)
				return u && u.side !== f.side && p.q === target.q && p.r === target.r && u.kind === "战斗单位"
			}) : []
			if (candidates.length) order.defender = candidates[0]
		}
		try {
			return t.preview(order)
		} catch (error) {
			return null
		}
	}
	if (q === "reinforcement_placement") {
		const activation = state.phase === "激活" && state.objectivesChosen
		if (!activation && (state.phase !== "增援" || state.reinforcementStep !== "入场"))
			return null
		const unit = params && D.unit(params.unit)
		if (!unit || unit.side !== player || actingSide(state) !== player)
			return null
		const arrival = L.ReinforcementFlow.ArrivalOf(state, unit)
		if (!L.ReinforcementFlow.IsPending(state, arrival))
			return null
		const face = params.face == null ? L.ReinforcementFlow.Face(state, unit) : params.face | 0
		const support = !!params.support
		const field = new FieldRules(state, unit.side)
		const hexes = L.ReinforcementFlow.PlacementHexes(state, field, unit, arrival, face)
		return {
			unit: unit.key,
			face,
			support,
			canSupport: D.canBeSupport(unit) || D.isAlwaysSupport(unit),
			offMap: activation
				? L.ReinforcementFlow.OffMapAttackHexes(state, field, unit, arrival).map(h => H.label(h.q, h.r))
				: [],
			hexes: hexes.map(h => H.label(h.q, h.r)),
		}
	}
	if (q === "assembly_hexes") {
		const f = params && D.formation(params.formation)
		const unit = params && D.unit(params.unit)
		const request = params && params.request != null ? params.request : null
		if (!f || !unit || f.side !== player || unit.side !== player) return { request, hexes: [] }
		const field = new FieldRules(state, f.side)
		return { request, hexes: field.assembly(f, unit).map(h => H.label(h.q, h.r)) }
	}
	if (q === "command_preview") {
		const f = params && D.formation(params.formation)
		if (!f || f.side !== player) return null
		const field = new FieldRules(state, f.side)
		const second = P.PhaseFlow.HasOpeningSecondActivation(state, f)
		const check = A.preview(state, field, f, false)
		const counts = A.counts(check)
		return {
			formation: f.key,
			modifiers: check.modifiers,
			total: check.total,
			counts,
			completeSupply: check.completeSupply,
			canPrepare: A.canPrepare(state, field, f, second),
			canRecover: !second && field.completeMsr(f),
		}
	}
	if (q === "order_options") {
		const actor = params && state.pieces.find(p => p.unit === params.actor)
		const f = state.activeFormation ? D.formation(state.activeFormation) : null
		if (!actor || !f || f.side !== player || !params.kind || !params.target)
			return null
		const t = new T.Tactics(state, f)
		const target = H.fromLabel(params.target)
		if (!target) return null
		const order = {
			kind: params.kind,
			actor,
			target,
			defender: params.defender ? state.pieces.find(p => p.unit === params.defender) || null : null,
			asset: params.asset || "炮兵",
			observer: null,
			assist: null,
			suppression: !!params.suppression,
			destructionPoints: params.destructionPoints || 0,
			advanceAssist: !!params.advanceAssist,
			usePreparedDefense: true,
		}
		const units = t.targetUnits(actor, target, order.kind).map(p => {
			const unit = D.unit(p.unit)
			let prepared = false
			try { prepared = T.canUsePreparedDefense(state, p) } catch (error) { prepared = false }
			return {
				unit: p.unit,
				display: unit.display,
				steps: S.stepCurrent(p, unit),
				maxSteps: unit.maxSteps,
				armor: D.face(unit, p.face).armor,
				prepared,
			}
		})
		const assets = (list) => list.map(name => {
			order.asset = name
			return { name, points: t.assetPoints(name), maxDestruction: t.maxDestruction(order) }
		})
		return {
			kind: order.kind,
			actor: actor.unit,
			target: params.target,
			targetUnits: units,
			assists: order.kind === "常规攻击" ? t.assists(actor, target).map(p => ({ unit: p.unit, display: D.unit(p.unit).display, hex: H.label(p.q, p.r) })) : [],
			suppressionAssets: assets(t.barrageAssets(order, false)),
			destructionAssets: assets(t.barrageAssets(order, true)),
			observers: t.observers(target).map(p => ({ unit: p.unit, display: D.unit(p.unit).display, hex: H.label(p.q, p.r) })),
			canPrepared: !!(order.defender && T.canUsePreparedDefense(state, order.defender)),
		}
	}
	if (q === "return_trains_options") {
		const f = state.activeFormation ? D.formation(state.activeFormation) : null
		if (!f || f.side !== player) return { hexes: [] }
		const status = S.formationState(state, f)
		const field = new FieldRules(state, f.side)
		const hq = field.hq(f)
		if (!status.offMapTrains || !hq) return { hexes: [] }
		const hexes = []
		for (const label of Object.keys(D.TERRAIN)) {
			const hex = H.fromLabel(label)
			if (hex && field.canSupply(f, hq, hex, false)) hexes.push(label)
		}
		return { hexes }
	}
	if (q === "supply_routes") {
		const f = state.activeFormation ? D.formation(state.activeFormation) : null
		if (!f || f.side !== player) return { routes: [] }
		const field = new FieldRules(state, f.side)
		const hq = field.hq(f)
		const trains = field.trains(f)
		if (!hq || !trains) return { routes: [] }
		const options = field.supplyOptions(f, hq, trains, true)
		return {
			routes: options.map(plan => ({
				head: plan.head.map(h => H.label(h.q, h.r)),
				source: plan.tail.length ? H.label(plan.tail[plan.tail.length - 1].q, plan.tail[plan.tail.length - 1].r) : null,
				optimal: !!plan.optimal,
				track: !!plan.track,
			})),
		}
	}
	if (q === "objectives") {
		const f = state.activeFormation ? D.formation(state.activeFormation) : null
		if (!f || f.side !== player) return { choices: [] }
		const t = new T.Tactics(state, f)
		return { choices: t.objectiveChoices().map(h => H.label(h.q, h.r)) }
	}
	if (q === "formation") {
		const f = params && params.formation ? D.formation(params.formation) : null
		if (!f || f.side !== player) return null
		const field = new FieldRules(state, f.side)
		const status = S.formationState(state, f)
		return {
			key: f.key,
			inPlay: P.PhaseFlow.InPlay(state, f),
			destroyedByLosses: !!status.destroyedByLosses,
			keepingCommandForArrival: !!status.keepingCommandForArrival,
			awaitingReturn: state.phase === "增援" && DEST.awaitingReturn(state, f),
			supplyOk: field.completeMsr(f),
			supply: field.currentSupply(f),
			hq: field.hq(f) ? H.label(field.hq(f).q, field.hq(f).r) : null,
			trains: field.trains(f) ? H.label(field.trains(f).q, field.trains(f).r) : null,
		}
	}
	return null
}

exports.finish = function (state, result, message) {
	state.finished = true
	state.state = "game_over"
	state.result = result
	state.victoryText = message || ""
	state.active = "None"
	// 终局后不允许继续答复/执行自由摆棋或任何待选择项。
	state.pending = null
	// 若终局发生在自由摆棋中，先把临时移除的棋子放回，避免结算时部队凭空消失。
	if (state.freeRemoved) restoreFreeRemoved(state)
	state.freePlacement = false
	return state
}

exports.dont_snap = function (state) {
	return !!(state && state.pending)
}
