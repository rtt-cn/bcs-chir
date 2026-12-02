"use strict"

// Port of ReinforcementFlow.cs, ReplacementFlow.cs, AssignmentFlow.cs,
// SupportFlow.cs and ArtilleryFlow.cs. Uses the shared state model from
// state.js (camelCase fields) and the existing FieldRules/ActivationRules
// ports. AI/ComputerPlayer/hotseat/UI code is intentionally omitted.

const H = require('./hex.js')
const D = require('./data.js')
const S = require('./state.js')
const { FieldRules } = require('./field.js')
const A = require('./activation.js')

const BRIGADES = ["111Pz", "113Pz"]

function phaseFlow() {
	return require('./phase.js').PhaseFlow
}

function victoryFlow() {
	return require('./phase.js').VictoryFlow
}

function tactics() {
	try {
		return require('./tactics.js')
	} catch (error) {
		return null
	}
}

function hasKey(object, key) {
	return !!object && Object.prototype.hasOwnProperty.call(object, key)
}

function sameHex(a, b) {
	return !!a && !!b && a.q === b.q && a.r === b.r
}

function labelOf(hex) {
	return H.label(hex.q, hex.r)
}

function normSide(side) {
	if (side === "轴心") return "Axis"
	if (side === "盟军") return "Allied"
	return side
}

// Formation definitions loaded from data.js carry side/id but no computed
// C#-style Formation.Key, so derive it where identity comparisons are needed.
function formationKey(f) {
	if (!f) return null
	return f.key || f.side + "|" + f.id
}

function fail(out, reason) {
	if (out && typeof out === "object") out.reason = reason || ""
	return false
}

function pass(out) {
	if (out && typeof out === "object") out.reason = ""
	return true
}

function removeFrom(list, value) {
	if (!list) return false
	const index = list.indexOf(value)
	if (index < 0) return false
	list.splice(index, 1)
	return true
}

function addUnique(list, value) {
	if (!list.includes(value)) list.push(value)
}

// Tactics.ClearStackedScreens. Prefer the tactics module when present (it is
// loaded lazily to avoid cycles); otherwise use the same rule directly.
function clearStackedScreens(state, hex) {
	const t = tactics()
	if (t && typeof t.clearStackedScreens === "function") {
		t.clearStackedScreens(state, hex)
		return
	}
	const stacked = state.pieces.filter(p => sameHex(p, hex))
	if (stacked.length <= 1) return
	for (const piece of stacked) removeFrom(state.screening, piece.unit)
}

function normalizeArrival(row) {
	return {
		unit: row.unit,
		side: row.side,
		formation: row.formation,
		turn: row.turn,
		entry: row.entry,
		note: row.note || "",
		initialSteps: row.steps || 0,
	}
}

const BASE_ARRIVALS = new Map()
for (const scenario of Object.keys(D.SCENARIOS)) {
	for (const row of D.reinforcementsForAll(scenario))
		BASE_ARRIVALS.set(scenario + "|" + row.unit, normalizeArrival(row))
}

function baseArrival(unitKey, scenario) {
	return BASE_ARRIVALS.get((scenario || D.DEFAULT_SCENARIO) + "|" + unitKey) || null
}

// ---------------------------------------------------------------------------
// ReinforcementFlow
// ---------------------------------------------------------------------------

const ReinforcementFlow = {
	Brigades: BRIGADES,

	CanAnnounce(state, brigade) {
		if (state.phase !== "增援" || state.reinforcementStep !== "宣布"
			|| !BRIGADES.includes(brigade) || hasKey(state.brigadeTurns, brigade))
			return false
		const key = "Axis|" + brigade + "|HQ"
		if (D.unit(key) && !state.pieces.some(p => p.unit === key))
			return !state.destroyed.includes(key)
		return false
	},

	Announce(state, selection) {
		if (state.phase !== "增援" || state.reinforcementStep !== "宣布")
			return
		const chosen = []
		for (const item of selection || []) {
			if (chosen.includes(item)) continue
			chosen.push(item)
			if (!this.CanAnnounce(state, item)) continue
			state.brigadeTurns[item] = state.turn
			S.log(state, "轴心宣布第 " + item.slice(0, 3) + " 装甲旅本回合从 F/G/H/I 入场")
		}
		state.reinforcementStep = "补员"
		state.phaseSide = state.reinforcementFirst
		S.rollReplacements(state)
		this.CheckHqArrivals(state)
	},

	CheckHqArrivals(state) {
		if (state.hqReadinessTurn === state.turn) return
		state.hqReadinessTurn = state.turn
		for (const side of S.SIDES) {
			const field = new FieldRules(state, side)
			for (const unit of D.UNITS.filter(u => u.side === side)) {
				const arrival = this.ArrivalOf(state, unit)
				if (this.IsPending(state, arrival) && arrival.entry === "HQ"
					&& field.completeMsr(S.commandOf(state, unit)))
					addUnique(state.readyHqArrivals, unit.key)
			}
		}
	},

	ArrivalOf(state, unit) {
		if (!unit) return null
		if (state.atReturns && hasKey(state.atReturns, unit.key)) {
			return {
				unit: unit.key,
				side: unit.side,
				formation: unit.formation,
				turn: state.atReturns[unit.key],
				entry: "HQ",
				note: "反坦克单位回归",
				initialSteps: 1,
			}
		}
		return baseArrival(unit.key, state.scenario)
	},

	IsPending(state, arrival) {
		if (!arrival) return false
		if (arrival.turn > state.turn) return false
		if (state.missedReinforcements.includes(arrival.unit)) return false
		if (state.enteredReinforcements.includes(arrival.unit)) return false
		if (state.destroyed.includes(arrival.unit) && !hasKey(state.atReturns, arrival.unit)) return false
		if (state.pieces.some(p => p.unit === arrival.unit)) return false
		if (state.formations.some(f => f.hold && hasKey(f.hold, arrival.unit))) return false
		return true
	},

	ArrivalsOn(state, turn) {
		if (!D.turnDay(turn, state.scenario)) return []
		const result = new Map()
		for (const row of D.reinforcementsForAll(state.scenario))
			if (row.turn === turn) result.set(row.unit, normalizeArrival(row))
		for (const unit of D.UNITS) {
			const arrival = this.ArrivalOf(state, unit)
			if (arrival && arrival.turn === turn) result.set(unit.key, arrival)
		}
		return Array.from(result.values())
	},

	Steps(state, unit, arrival) {
		if (hasKey(state.arrivalSteps, unit.key)) return state.arrivalSteps[unit.key]
		if (arrival && arrival.initialSteps > 0)
			return Math.min(unit.maxSteps, arrival.initialSteps)
		return unit.maxSteps
	},

	Face(state, unit) {
		if (unit.kind === "保障队") return 0
		return D.moveFaceOf(unit)
	},

	Zone(entry) {
		const labels = String(entry || "").split(" 或 ").filter(Boolean)
		const result = []
		for (const hexLabel of Object.keys(D.TERRAIN)) {
			const marks = D.MARKS[hexLabel] || []
			if (!labels.some(label => marks.includes("入场区 " + label))) continue
			const hex = H.fromLabel(hexLabel)
			if (hex) result.push(hex)
		}
		return result
	},

	CanPlaceNow(state, unit, arrival) {
		if (!unit || state.finished || !this.IsPending(state, arrival)) return false
		if (unit.side !== phaseFlow().ActingSide(state)) return false
		if (arrival.entry === "HQ 配属") return false
		const formation = S.commandOf(state, unit)
		if (formation && S.formationState(state, formation).destroyedByLosses
			&& (unit.kind !== "战斗单位" || D.isAlwaysSupport(unit) || arrival.entry === "HQ"))
			return false
		if (state.phase === "增援") return state.reinforcementStep === "入场"
		if (state.phase !== "激活" || !state.objectivesChosen) return false
		if (state.actingUnit != null && state.actingUnit !== unit.key) return false
		return !!formation && formationKey(formation) === state.activeFormation
	},

	OffMapAttackHexes(state, field, unit, arrival) {
		if (state.phase !== "激活" || unit.kind !== "战斗单位") return []
		if (!this.CanPlaceNow(state, unit, arrival)) return []
		if (!unit.faces.some(face => face.armorType === "突击箭头" || face.dual)) return []
		return this.Zone(arrival.entry).filter(hex => field.occupiedByEnemy(hex))
	},

	PlacementHexes(state, field, unit, arrival, face) {
		if (!arrival) return []
		const formation = S.commandOf(state, unit)
		if (arrival.entry === "HQ") {
			const returning = hasKey(state.atReturns, unit.key)
			if (!formation || (!returning && (!state.readyHqArrivals.includes(unit.key) || !field.completeMsr(formation))))
				return []
			return field.nearHq(formation, unit, face)
		}
		const hex = H.fromLabel(arrival.entry)
		const source = hex ? [hex] : this.Zone(arrival.entry)
		const faceDef = D.face(unit, face)
		const movement = faceDef ? FieldRules.movement(faceDef) : "卡车"
		let legal = source.filter(h => field.canOccupy(h, movement))
		const status = formation ? S.formationState(state, formation) : null
		if (status && status.destroyedByLosses)
			legal = legal.filter(h => field.canOccupy(h, "卡车"))
		if (state.phase === "激活" && state.commandResult === "失败" && unit.kind === "战斗单位")
			legal = legal.filter(h => state.entryAttackUnit === unit.key && state.entryAttackHex === labelOf(h))
		if (unit.kind !== "保障队") return legal
		const hq = formation ? field.hq(formation) : null
		if (hq) {
			for (const cell of field.map.cells.values()) {
				const h = cell.hex
				if (legal.some(x => sameHex(x, h))) continue
				if (field.canOccupy(h, "卡车") && field.canSupply(formation, hq, h, false))
					legal.push(h)
			}
		}
		return legal
	},

	Place(state, field, unit, arrival, hex, face, support) {
		if (!this.CanPlaceNow(state, unit, arrival)) return false
		if (!Number.isInteger(face) || face < 0 || face >= unit.faces.length) return false
		if (unit.kind === "保障队") face = 0
		const faceDef = D.face(unit, face)
		support = !!support || D.isAlwaysSupport(unit) || (!!faceDef && faceDef.faceMark === "S")
		const formation = S.commandOf(state, unit)
		const status = formation ? S.formationState(state, formation) : null
		if (support && formation && !D.isAlwaysSupport(unit)
			&& (status.destroyedByLosses || status.keepingCommandForArrival))
			return false
		if (support && (!formation || !D.canBeSupport(unit)
			|| (arrival.entry === "HQ" && !D.isAlwaysSupport(unit))))
			return false
		if (!this.PlacementHexes(state, field, unit, arrival, face).some(h => sameHex(h, hex)))
			return false
		const steps = this.Steps(state, unit, arrival)
		if (support) {
			addUnique(status.support, unit.key)
			status.hold[unit.key] = labelOf(hex)
			status.holdSteps[unit.key] = steps
			addUnique(status.supportTouched, unit.key)
		} else {
			const piece = S.newPiece(unit.key, face, hex, steps)
			piece.entryHex = state.phase === "激活" ? labelOf(hex) : null
			piece.entryTurn = state.phase === "激活" ? state.turn : 0
			piece.reinforcementGrace = unit.kind === "战斗单位"
			state.pieces.push(piece)
		}
		addUnique(state.enteredReinforcements, unit.key)
		delete state.arrivalSteps[unit.key]
		if (state.atReturns && hasKey(state.atReturns, unit.key)) {
			delete state.atReturns[unit.key]
			state.destroyed = state.destroyed.filter(key => key !== unit.key)
		}
		require('./destruction.js').returnWithUnit(state, formation, unit, hex, support)
		if (!support) {
			this.NoteEntryControl(state, unit.side, hex)
			victoryFlow().NoteOccupation(state, hex, unit.side)
			clearStackedScreens(state, hex)
			if (formation && formation.hasHq && unit.kind !== "保障队")
				A.markCoordination(state, field, formation)
		}
		S.log(state, unit.display + (support ? " 以支援状态入场 " : " 入场 ") + labelOf(hex))
		return true
	},

	NoteEntryControl(state, side, hex) {
		const label = labelOf(hex)
		const marks = D.MARKS[label] || []
		if (marks.some(mark => mark.startsWith("入场区 ")))
			state.entryControl[label] = side
	},

	RetreatReturnHexes(state, field, unit) {
		if (state.finished || state.phase !== "增援" || state.reinforcementStep !== "入场")
			return []
		if (unit.side !== state.phaseSide) return []
		if (hasKey(state.retreatReady, unit.key) && state.turn < state.retreatReady[unit.key])
			return []
		const piece = state.retreating.find(p => p.unit === unit.key)
		if (!piece) return []
		if (!hasKey(state.retreatEdges, unit.key))
			return field.nearHq(S.commandOf(state, unit), unit, piece.face)
		const edge = state.retreatEdges[unit.key]
		const faceDef = D.face(unit, piece.face)
		const movement = faceDef ? FieldRules.movement(faceDef) : "卡车"
		const result = []
		for (const cell of field.map.cells.values()) {
			const hex = cell.hex
			if (!FieldRules.atEdge(hex, edge)) continue
			if (!this.ControlsEntry(state, hex, unit.side)) continue
			if (!field.canOccupy(hex, movement)) continue
			result.push(hex)
		}
		return result.sort((a, b) => a.r - b.r || a.q - b.q)
	},

	ControlsEntry(state, hex, side) {
		const label = labelOf(hex)
		const mark = (D.MARKS[label] || []).find(m => m.startsWith("入场区 "))
		if (!mark) return false
		if (hasKey(state.entryControl, label)) return state.entryControl[label] === side
		const last = mark[mark.length - 1]
		if (last === "E") return true
		return last >= "E" ? side === "Axis" : side === "Allied"
	},

	ReturnRetreated(state, field, unit, hex) {
		if (S.pieceOf(state, unit.key)) return false
		if (!this.RetreatReturnHexes(state, field, unit).some(h => sameHex(h, hex))) return false
		const piece = state.retreating.find(p => p.unit === unit.key)
		if (!piece) return false
		piece.q = hex.q
		piece.r = hex.r
		state.pieces.push(piece)
		removeFrom(state.retreating, piece)
		const fromEdge = delete state.retreatEdges[unit.key]
		delete state.retreatReady[unit.key]
		this.NoteEntryControl(state, unit.side, hex)
		victoryFlow().NoteOccupation(state, hex, unit.side)
		clearStackedScreens(state, hex)
		const formation = S.commandOf(state, unit)
		if (formation && formation.hasHq)
			A.markCoordination(state, field, formation)
		S.log(state, unit.display + (fromEdge ? " 从同一地图边缘返回 " : " 溃散后重新集结于 ") + labelOf(hex))
		return true
	},

	PreparePlacement(state) {
		this.CheckHqArrivals(state)
		for (const side of S.SIDES) {
			const field = new FieldRules(state, side)
			for (const unit of D.UNITS.filter(u => u.side === side)) {
				const arrival = this.ArrivalOf(state, unit)
				if (!this.IsPending(state, arrival)) continue
				const hex = H.fromLabel(arrival.entry)
				// C# paths the direct entry label (not zone entries) here.
				if (hex && field.occupiedByEnemy(hex)) {
					addUnique(state.missedReinforcements, unit.key)
					S.log(state, unit.display + " 的指定入场格 " + labelOf(hex) + " 已被敌军占据，取消抵达")
				}
			}
		}
	},

	RequiredPlacement(state, side) {
		side = normSide(side)
		const field = new FieldRules(state, side)
		const retreating = state.retreating
			.map(piece => D.unit(piece.unit))
			.find(unit => unit && unit.side === side
				&& !hasKey(state.retreatEdges, unit.key)
				&& this.RetreatReturnHexes(state, field, unit).length > 0)
		if (retreating) return retreating
		return D.UNITS.find(unit => {
			if (unit.side !== side) return false
			const brigade = unit.side === "Axis"
				&& hasKey(state.brigadeTurns, unit.formation)
				&& state.brigadeTurns[unit.formation] === state.turn
			const arrival = this.ArrivalOf(state, unit)
			if (!this.CanPlaceNow(state, unit, arrival)) return false
			const formation = S.commandOf(state, unit)
			const status = formation ? S.formationState(state, formation) : null
			if ((!status || !status.destroyedByLosses) && !hasKey(state.atReturns, unit.key) && !brigade && unit.kind !== "指挥所" && unit.kind !== "保障队")
				return false
			return (unit.kind !== "保障队" || field.hq(formation) != null)
				&& this.PlacementHexes(state, field, unit, arrival, this.Face(state, unit)).length > 0
		}) || null
	},

	WaitingBrigadeUnit(state, onlyBrigade) {
		return D.UNITS.find(unit => {
			if (unit.side !== "Axis"
				|| (onlyBrigade != null && unit.formation !== onlyBrigade)
				|| !hasKey(state.brigadeTurns, unit.formation)
				|| state.brigadeTurns[unit.formation] !== state.turn)
				return false
			const arrival = this.ArrivalOf(state, unit)
			if (!this.IsPending(state, arrival)) return false
			// 只有当前仍存在合法入场格的旅单位才阻塞回合结束；否则原版
			// WaitingBrigadeUnit 会让“全部入口被占”的局面永久无法结束。
			const field = new FieldRules(state, unit.side)
			return this.PlacementHexes(state, field, unit, arrival, this.Face(state, unit)).length > 0
		}) || null
	},

	ScenarioEvents(state) {
		const day = D.turnDay(state.turn, state.scenario)
		if (day && day.date === "12-9") {
			state.freeExtraArtyAllied = (state.freeExtraArtyAllied || 0) + 1
			S.log(state, "!苏军追加 1 点炮兵")
		}
	},
}

// ---------------------------------------------------------------------------
// ReplacementFlow
// ---------------------------------------------------------------------------

const ReplacementFlow = {
	Points(state, side, kind) {
		const axis = side === "Axis" || side === "轴心"
		if (kind === "装甲") return axis ? state.replArmAxis : state.replArmAllied
		return axis ? state.replInfAxis : state.replInfAllied
	},

	Spend(state, side, kind) {
		if (this.Points(state, side, kind) <= 0) return false
		if (side === "Axis" || side === "轴心") {
			if (kind === "装甲") state.replArmAxis--
			else state.replInfAxis--
			state.replAxis = state.replArmAxis + state.replInfAxis
		} else {
			if (kind === "装甲") state.replArmAllied--
			else state.replInfAllied--
			state.replAllied = state.replArmAllied + state.replInfAllied
		}
		return true
	},

	Total(state, side) {
		return this.Points(state, side, "装甲") + this.Points(state, side, "非装甲")
	},

	CanGive(state, field, f, unit, out) {
		const status = S.formationState(state, f)
		if (status.destroyedByLosses) return fail(out, "编队已摧毁，须等待增援重返")
		const reason = this.Eligible(state, status, unit)
		if (!reason.ok) return fail(out, reason.reason)
		let value
		const piece = S.pieceOf(state, unit.key)
		if (state.destroyed.includes(unit.key)) {
			value = state.rebuiltSteps[unit.key] || 0
		} else if (piece || S.deployed(state, status, unit.key)) {
			value = piece ? S.stepCurrent(piece, unit) : this.HeldSteps(status, unit)
			if (value < unit.maxSteps) {
				const hq = field.hq(f)
				if (!hq) return fail(out, "指挥所未在场")
				const hex = piece || hq
				if (!hex) return fail(out, "无安全路径")
				const text = unit.hasArmor ? "战术" : "徒步"
				if (!field.safePath(hex, hq, f, text))
					return fail(out, "无" + text + "安全路径")
			}
		} else {
			const arrival = ReinforcementFlow.ArrivalOf(state, unit)
			if (!ReinforcementFlow.IsPending(state, arrival))
				return fail(out, "不在场")
			value = ReinforcementFlow.Steps(state, unit, arrival)
		}
		if (value >= unit.maxSteps) return fail(out, "已满编")
		return pass(out)
	},

	Eligible(state, status, unit) {
		if (!unit || state.finished || state.turn === 1) return { ok: false, reason: "" }
		if (state.phase !== "增援" || state.reinforcementStep !== "补员") return { ok: false, reason: "" }
		if (unit.side !== state.phaseSide) return { ok: false, reason: "" }
		if (status.key !== unit.side + "|" + unit.formation && !status.attached.includes(unit.key))
			return { ok: false, reason: "" }
		if (unit.kind !== "战斗单位" || unit.maxSteps <= 0 || unit.faces.some(face => face.unrep))
			return { ok: false, reason: "不可补员" }
		if (state.destroyed.includes(unit.key) && require("./chir-returns.js").isReturningType(unit))
			return { ok: false, reason: "反坦克单位不消耗补员重建" }
		if (state.formations.some(f => f.replGiven.includes(unit.key)))
			return { ok: false, reason: "本回合已补员" }
		const kind = D.replaceKind(unit)
		if (this.Points(state, unit.side, kind) <= 0)
			return { ok: false, reason: "无" + kind + "补员点" }
		return { ok: true, reason: "" }
	},

	HeldSteps(status, unit) {
		if (!hasKey(status.holdSteps, unit.key)) return D.maxSteps(unit)
		return status.holdSteps[unit.key]
	},

	Give(state, field, f, unit, target) {
		if (!this.CanGive(state, field, f, unit)) return false
		const destroyed = state.destroyed.includes(unit.key)
		const hexes = destroyed ? this.RebuildHexes(field, f, unit) : []
		if (target != null && !hexes.some(h => sameHex(h, target))) return false
		if (hexes.length > 0 && target == null) return false
		const kind = D.replaceKind(unit)
		if (!this.Spend(state, unit.side, kind)) return false
		const status = S.formationState(state, f)
		addUnique(status.replGiven, unit.key)
		const piece = S.pieceOf(state, unit.key)
		let value
		if (destroyed) {
			value = (state.rebuiltSteps[unit.key] || 0) + 1
			state.rebuiltSteps[unit.key] = value
			if (target != null) this.ReturnRebuilt(state, field, f, unit, target)
		} else if (piece) {
			value = S.stepCurrent(piece, unit) + 1
			piece.steps = value
		} else if (S.deployed(state, status, unit.key)) {
			value = this.HeldSteps(status, unit) + 1
			status.holdSteps[unit.key] = value
		} else {
			value = ReinforcementFlow.Steps(state, unit, ReinforcementFlow.ArrivalOf(state, unit)) + 1
			state.arrivalSteps[unit.key] = value
		}
		S.log(state, "补员（" + kind + " 1 点）：" + unit.display + " → " + value + " / " + unit.maxSteps
			+ (destroyed && target == null ? "，在地图外等待重建入场" : ""))
		return true
	},

	RebuildHexes(field, f, unit) {
		return field.nearHq(f, unit, D.dutyFaceOf(unit))
	},

	ReturnRebuilt(state, field, f, unit, hex) {
		const status = S.formationState(state, f)
		if (S.pieceOf(state, unit.key)) return false
		if (!state.destroyed.includes(unit.key)) return false
		if (!hasKey(state.rebuiltSteps, unit.key)) return false
		if (!this.RebuildHexes(field, f, unit).some(h => sameHex(h, hex))) return false
		const value = state.rebuiltSteps[unit.key]
		removeFrom(state.destroyed, unit.key)
		delete state.rebuiltSteps[unit.key]
		delete status.hold[unit.key]
		delete status.holdSteps[unit.key]
		if (!D.isAlwaysSupport(unit)) removeFrom(status.support, unit.key)
		state.pieces.push(S.newPiece(unit.key, D.dutyFaceOf(unit), hex, value))
		S.log(state, unit.display + " 重建后返回 " + labelOf(hex))
		return true
	},

	UnusedCandidate(state) {
		if (this.Total(state, state.phaseSide) === 0) return null
		const field = new FieldRules(state, state.phaseSide)
		for (const unit of D.UNITS.filter(u => u.side === state.phaseSide)) {
			const formation = S.commandOf(state, unit) || D.formation(unit.side + "|" + unit.formation)
			if (!formation) continue
			if (formation.id !== "独立" && !phaseFlow().InPlay(state, formation)) continue
			if (this.CanGive(state, field, formation, unit)) return unit
		}
		return null
	},
}

// ---------------------------------------------------------------------------
// AssignmentFlow
// ---------------------------------------------------------------------------

const AssignmentFlow = {
	IsIndependent(unit) {
		return !!unit && unit.formation === "独立" && unit.kind === "战斗单位"
			&& unit.faces.some(face => face.move > 0)
	},

	HasTransportLink(field, unit, piece) {
		return D.formationsOfSide(unit.side).some(f => {
			if (!f.hasHq) return false
			const hq = field.hq(f)
			return field.safePath(piece, hq, f, "卡车") && field.completeMsr(f)
		})
	},

	CanReceive(state, field, f, unit) {
		if (!phaseFlow().CanAssign(state, f.side)) return false
		if (!this.IsIndependent(unit)) return false
		if (unit.side !== f.side) return false
		if (state.destroyed.includes(unit.key) && !hasKey(state.rebuiltSteps, unit.key)) return false
		if (state.independentReleased.includes(unit.key)) return false
		if (S.commandOf(state, unit) != null) return false
		const piece = S.pieceOf(state, unit.key)
		let ok
		if (!piece) {
			if (hasKey(state.rebuiltSteps, unit.key) || hasKey(state.independentWaiting, unit.key))
				ok = true
			else
				ok = ReinforcementFlow.IsPending(state, ReinforcementFlow.ArrivalOf(state, unit))
		} else {
			ok = this.HasTransportLink(field, unit, piece)
		}
		if (!ok) return false
		return field.completeMsr(f)
	},

	Attach(state, field, f, unit, target, support) {
		if (!this.CanReceive(state, field, f, unit)) return false
		if (support ? !D.canBeSupport(unit) : D.isAlwaysSupport(unit)) return false
		if (!support && !field.assembly(f, unit).some(h => sameHex(h, target))) return false
		const status = S.formationState(state, f)
		if (support && !field.hq(f)) return false
		const piece = S.pieceOf(state, unit.key)
		let value
		if (piece) {
			value = S.stepCurrent(piece, unit)
		} else if (!hasKey(state.independentWaiting, unit.key) && !hasKey(state.rebuiltSteps, unit.key)) {
			value = ReinforcementFlow.Steps(state, unit, ReinforcementFlow.ArrivalOf(state, unit))
		} else if (hasKey(state.independentWaiting, unit.key)) {
			value = state.independentWaiting[unit.key]
		} else {
			value = state.rebuiltSteps[unit.key]
		}
		if (piece) removeFrom(state.pieces, piece)
		delete state.independentWaiting[unit.key]
		delete state.rebuiltSteps[unit.key]
		removeFrom(state.destroyed, unit.key)
		delete state.arrivalSteps[unit.key]
		addUnique(state.enteredReinforcements, unit.key)
		addUnique(status.attached, unit.key)
		if (support) {
			const hq = field.hq(f)
			if (!hq) return false
			removeFrom(state.screening, unit.key)
			addUnique(status.support, unit.key)
			status.hold[unit.key] = labelOf(hq)
			status.holdSteps[unit.key] = value
			addUnique(status.supportTouched, unit.key)
		} else {
			state.pieces.push(S.newPiece(unit.key, D.moveFaceOf(unit), target, value))
			clearStackedScreens(state, target)
		}
		S.log(state, "配属 " + unit.display + " → " + f.display
			+ (support ? "（支援）" : "（集结于 " + labelOf(target) + "）"))
		return true
	},

	CanRelease(state, field, f, unit) {
		if (!phaseFlow().CanAssign(state, f.side)) return false
		if (state.destroyed.includes(unit.key)) return false
		const command = S.commandOf(state, unit)
		if (!command || formationKey(command) !== formationKey(f)) return false
		if (!this.IsIndependent(unit)) return false
		if (!field.completeMsr(f)) return false
		const status = S.formationState(state, f)
		if (status.support.includes(unit.key))
			return S.deployed(state, status, unit.key)
		const piece = S.pieceOf(state, unit.key)
		const hq = field.hq(f)
		if (!piece || !hq) return false
		if (H.distance(piece, hq) > f.radius) return false
		return field.safePath(piece, hq, f, FieldRules.movement(D.face(unit, piece.face)))
	},

	Release(state, field, f, unit, offMap, assembly) {
		if (!this.CanRelease(state, field, f, unit)) return false
		const status = S.formationState(state, f)
		const support = status.support.includes(unit.key)
		const piece = S.pieceOf(state, unit.key)
		const value = support ? ReplacementFlow.HeldSteps(status, unit) : S.stepCurrent(piece, unit)
		if (support && !offMap && (D.isAlwaysSupport(unit)
			|| status.supportTouched.includes(unit.key)
			|| !assembly || !field.assembly(f, unit).some(h => sameHex(h, assembly))))
			return false
		removeFrom(status.attached, unit.key)
		removeFrom(status.support, unit.key)
		delete status.hold[unit.key]
		delete status.holdSteps[unit.key]
		if (offMap) {
			if (piece) removeFrom(state.pieces, piece)
			removeFrom(state.screening, unit.key)
			state.independentWaiting[unit.key] = value
		} else if (support) {
			state.pieces.push(S.newPiece(unit.key, D.moveFaceOf(unit), assembly, value))
			clearStackedScreens(state, assembly)
		}
		addUnique(state.independentReleased, unit.key)
		S.log(state, "解除配属 " + unit.display + (offMap ? "，在地图外等待" : "，在地图上等待"))
		return true
	},

	ToggleSupport(state, field, f, unit, target, out) {
		const status = S.formationState(state, f)
		if (!phaseFlow().CanToggleSupport(state, status, unit, out)) return false
		const command = S.commandOf(state, unit)
		if (!command || formationKey(command) !== formationKey(f) || !D.canBeSupport(unit))
			return fail(out, "该单位不具备支援资格")
		if (status.support.includes(unit.key)) {
			if (D.isAlwaysSupport(unit) || !target
				|| !field.assembly(f, unit).some(h => sameHex(h, target)))
				return fail(out, "退出支援需要合法集结格")
			status.hold[unit.key] = labelOf(target)
			SupportFlow.Toggle(state, f, unit)
			const piece = S.pieceOf(state, unit.key)
			if (piece) piece.face = D.moveFaceOf(unit)
			clearStackedScreens(state, target)
		} else {
			const hq = field.hq(f)
			const piece = S.pieceOf(state, unit.key)
			if (!piece || !hq || H.distance(piece, hq) > f.radius
				|| !field.safePath(piece, hq, f, FieldRules.movement(D.face(unit, piece.face))))
				return fail(out, "进入支援需要在指挥半径内，且具有安全路径")
			SupportFlow.Toggle(state, f, unit)
			removeFrom(state.screening, unit.key)
			status.hold[unit.key] = labelOf(hq)
		}
		return pass(out)
	},
}

// ---------------------------------------------------------------------------
// SupportFlow
// ---------------------------------------------------------------------------

const SupportFlow = {
	Sync(state) {
		if (!state || !state.pieces) return
		for (const formation of D.FORMATIONS) {
			const status = S.formationState(state, formation)
			if (status.destroyedByLosses) continue
			for (const key of D.defaultSupport(formation))
				addUnique(status.support, key)
			for (const key of status.support.slice()) {
				const unit = D.unit(key)
				if (!unit) {
					removeFrom(status.support, key)
					continue
				}
				const piece = S.pieceOf(state, key)
				if (piece) {
					status.hold[key] = labelOf(piece)
					status.holdSteps[key] = S.stepCurrent(piece, unit)
					removeFrom(state.pieces, piece)
				}
			}
			for (const key of Object.keys(status.hold).slice()) {
				if (status.support.includes(key)) continue
				const text = status.hold[key]
				delete status.hold[key]
				const value = status.holdSteps[key]
				delete status.holdSteps[key]
				if (!text || state.destroyed.includes(key)) continue
				const unit = D.unit(key)
				const hex = H.fromLabel(text)
				if (!unit || !hex) continue
				const existing = S.pieceOf(state, key)
				if (existing) {
					existing.q = hex.q
					existing.r = hex.r
					continue
				}
				state.pieces.push(S.newPiece(key, D.dutyFaceOf(unit), hex, value))
			}
		}
	},

	Toggle(state, f, unit) {
		const status = S.formationState(state, f)
		const active = status.support.includes(unit.key)
		if (!active && !D.canBeSupport(unit)) return false
		if (!active) addUnique(status.support, unit.key)
		else removeFrom(status.support, unit.key)
		addUnique(status.supportTouched, unit.key)
		this.Sync(state)
		return !active
	},

	HoldHexOf(state, unit) {
		const formation = S.commandOf(state, unit)
		if (!formation) return null
		const status = S.formationState(state, formation)
		if (status.destroyedByLosses) return null
		const text = status.hold[unit.key]
		return text ? text : null
	},
}

// ---------------------------------------------------------------------------
// ArtilleryFlow
// ---------------------------------------------------------------------------

const ArtilleryFlow = {
	Markers(side, points) {
		side = normSide(side)
		const values = D.UNITS
			.filter(u => u.side === side && u.formation === "Arty")
			.sort((a, b) => D.face(b, 0).strength - D.face(a, 0).strength)
		const result = []
		for (const marker of values) {
			let value = D.face(marker, 0).strength
			if (value <= 0) continue
			while (points >= value) {
				result.push(marker)
				points -= value
			}
		}
		return result
	},

	Migrate(state) {
		for (const formation of state.formations) {
			formation.extraArty = this.AssignedPoints(state, formation)
			formation.arty = []
			let released = 0
			for (const key of formation.artyReleased) {
				const unit = D.unit(key)
				if (unit) released += D.face(unit, 0).strength
			}
			formation.artyReleased = []
			formation.extraArtyReleased += released
			if (formation.key.startsWith("Axis|")) state.freeExtraArtyAxis += released
			else state.freeExtraArtyAllied += released
		}
	},

	AvailablePoints(state, side) {
		side = normSide(side)
		const free = side === "Axis" ? state.freeExtraArtyAxis : state.freeExtraArtyAllied
		return free - state.formations
			.filter(f => f.key.startsWith(side + "|"))
			.reduce((sum, f) => sum + (f.extraArtyReleased || 0), 0)
	},

	CanTransferPoints(state, field, f) {
		if (!f.hasHq || !phaseFlow().CanAssign(state, f.side)) return false
		return field.completeMsr(f)
	},

	ReleasePoint(state, field, f) {
		if (!this.CanTransferPoints(state, field, f)) return false
		const status = S.formationState(state, f)
		if (status.extraArty <= 0) return false
		status.extraArty--
		if (f.arty === 0 && status.extraArty === 0 && status.arty.length === 0)
			status.prepared = false
		status.extraArtyReleased++
		if (f.side === "Axis") state.freeExtraArtyAxis++
		else state.freeExtraArtyAllied++
		return true
	},

	AssignPoint(state, field, f) {
		if (!this.CanTransferPoints(state, field, f)) return false
		if (this.AvailablePoints(state, f.side) <= 0) return false
		const status = S.formationState(state, f)
		if (f.side === "Axis") state.freeExtraArtyAxis--
		else state.freeExtraArtyAllied--
		status.extraArty++
		return true
	},

	AssignedPoints(state, status) {
		if (status === undefined) {
			status = state
			state = null
		}
		let points = status.extraArty || 0
		for (const key of status.arty || []) {
			const unit = D.unit(key)
			if (unit) points += D.face(unit, 0).strength
		}
		return points
	},

	AvailableDuringActivation(state, capacity) {
		if (state.commandResult === "部分通过") capacity = Math.floor(capacity / 2)
		else if (state.commandResult !== "完全通过") return 0
		return Math.max(0, capacity - state.activationArtySpent)
	},
}

module.exports = {
	ReinforcementFlow,
	ReplacementFlow,
	AssignmentFlow,
	SupportFlow,
	ArtilleryFlow,
}
