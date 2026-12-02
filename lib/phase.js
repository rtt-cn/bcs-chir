"use strict"

// Port of PhaseFlow.cs, TurnFlow.cs and VictoryFlow.cs (plus the small
// VictoryResult helper they depend on). Turn start/weather/replacement dice
// live in state.js; TurnFlow here only re-exports those entry points and adds
// the scenario events (CCB/6 withdrawal/return). AI/UI code is omitted.

const H = require('./hex.js')
const D = require('./data.js')
const S = require('./state.js')
const { FieldRules } = require('./field.js')
const A = require('./activation.js')

const SITE_LABELS = ["9.22", "10.21", "10.11", "27.11", "30.13", "2.17", "24.05", "22.04", "8.06"]

function logistics() {
	return require('./logistics.js')
}

function normSide(side) {
	if (side === "轴心") return "Axis"
	if (side === "盟军") return "Allied"
	return side
}

function fail(out, reason) {
	if (out && typeof out === "object") out.reason = reason || ""
	return false
}

function pass(out) {
	if (out && typeof out === "object") out.reason = ""
	return true
}

function sideCN(side) {
	return S.SIDE_CN[side] || String(side || "")
}

// Formation definitions loaded from data.js carry side/id but no computed
// C#-style Formation.Key, so derive it where identity comparisons are needed.
function formationKey(f) {
	if (!f) return null
	return f.key || f.side + "|" + f.id
}

// ---------------------------------------------------------------------------
// PhaseFlow
// ---------------------------------------------------------------------------

const PhaseFlow = {
	CanAssign(state, side) {
		if (state.finished) return false
		return state.turn > 1 && state.phase === "配属" && state.phaseSide === normSide(side)
	},

	InPlay(state, formation) {
		if (!formation) return false
		const key = formationKey(formation)
		if ((state.formations || []).some(s => s.key === key && s.destroyedByLosses)) return false
		const hq = D.unitsOfFormation(formation.side, formation.id).find(u => u.kind === "指挥所")
		if (!hq || state.destroyed.includes(hq.key)) return false
		if (state.pieces.some(p => p.unit === hq.key)) return true
		const R = logistics().ReinforcementFlow
		return R.IsPending(state, R.ArrivalOf(state, hq))
	},

	Activatable(state, side) {
		return D.formationsOfSide(normSide(side)).filter(f => f.hasHq
			&& (!S.isDone(state, formationKey(f)) || this.HasOpeningSecondActivation(state, f))
			&& this.InPlay(state, f)
			&& !S.formationState(state, f).closed)
	},

	Title(state) {
		return state.phase + "阶段"
	},

	FinishReplacement(state) {
		if (state.phase !== "增援" || state.reinforcementStep !== "补员") return
		const axis = state.phaseSide === "Axis"
		const unused = logistics().ReplacementFlow.Total(state, state.phaseSide)
		if (axis) {
			state.replAxis = 0
			state.replArmAxis = 0
			state.replInfAxis = 0
			state.replDoneAxis = true
		} else {
			state.replAllied = 0
			state.replArmAllied = 0
			state.replInfAllied = 0
			state.replDoneAllied = true
		}
		S.log(state, ">" + sideCN(state.phaseSide) + " 补员结束" + (unused > 0 ? "，未用点数作废 " + unused : ""))
		if (state.replDoneAxis && state.replDoneAllied) {
			state.reinforcementStep = "入场"
			state.phaseSide = state.reinforcementFirst
			logistics().ReinforcementFlow.PreparePlacement(state)
			S.log(state, ".h2 开始放置增援（" + sideCN(state.phaseSide) + " 先）")
		} else {
			state.phaseSide = axis ? "Allied" : "Axis"
		}
	},

	FinishPlacement(state) {
		if (state.phaseSide === state.reinforcementFirst) {
			state.phaseSide = state.phaseSide === "Axis" ? "Allied" : "Axis"
			return
		}
		if (state.turn === 1) {
			this.BeginActivation(state)
			return
		}
		state.phase = "配属"
		state.phaseSide = state.reinforcementFirst
		S.log(state, ".h2 进入配属阶段（" + sideCN(state.phaseSide) + " 先）")
	},

	FinishAssignment(state) {
		if (state.phase !== "配属") return
		const axis = state.phaseSide === "Axis"
		if (axis) state.assignDoneAxis = true
		else state.assignDoneAllied = true
		S.log(state, ">" + sideCN(state.phaseSide) + " 配属结束")
		if (state.assignDoneAxis && state.assignDoneAllied) {
			this.BeginActivation(state)
		} else {
			state.phaseSide = axis ? "Allied" : "Axis"
		}
	},

	BeginActivation(state) {
		state.phase = "激活"
		S.determineFirst(state)
		state.phaseSide = state.firstSide
		if (!this.Activatable(state, state.activeSide).length)
			state.activeSide = S.opposite(state.activeSide)
		S.log(state, ".h2 进入激活阶段")
	},

	HasOpeningSecondActivation(state, f) {
		if (!f) return false
		const key = formationKey(f)
		if (state.turn === 1 && key === "Axis|11Pz" && state.scenario !== "5.3" && S.isDone(state, key)) {
			const status = S.formationState(state, f)
			return !status.closed
		}
		return false
	},

	StartActivation(state, f, out) {
		if (!f) return fail(out, "无效编队")
		const status = S.formationState(state, f)
		if (!this.CanActivate(state, f, status.closed, out)) return false
		if (f.side !== state.activeSide || !this.InPlay(state, f))
			return fail(out, "当前不能激活该编队")
		state.activationNumber = this.HasOpeningSecondActivation(state, f) ? 2 : 1
		if (state.activationNumber === 2 && !A.trySecond(state, f)) {
			this.FinishActivation(state, f)
			return fail(out, f.display + " 二次激活失败")
		}
		if (!S.isDone(state, formationKey(f))) state.done.push(formationKey(f))
		state.activeFormation = formationKey(f)
		S.log(state, (f.side === "Axis" ? "#ax " : "#al ") + "激活 " + f.cn + "（" + f.display + "）")
		return pass(out)
	},

	FinishActivation(state, f) {
		if (!f) return
		const status = S.formationState(state, f)
		status.closed = true
		status.forcedSecond = false
		state.activeFormation = null
		state.commandResult = null
		// 任何结束激活的路径都不能把上一位行动单位/6.3 声明/目标区留在状态里。
		state.actingUnit = null
		state.unitActions = {}
		state.objectivesChosen = false
		state.activationTargets = []
		state.activationObjective = false
		state.entryAttackUnit = null
		state.entryAttackHex = null
		state.recoveryWindow = false
		const other = f.side === "Axis" ? "Allied" : "Axis"
		if (this.Activatable(state, other).length || !this.Activatable(state, f.side).length)
			state.activeSide = other
	},

	ActingSide(state) {
		if (state.phase !== "激活") return state.phaseSide
		return state.activeSide
	},

	CanActivate(state, f, closed, out) {
		if (!f) return fail(out, "无效编队")
		if (state.finished) return fail(out, "剧本已结束")
		if (state.phase !== "激活") return fail(out, "先完成" + state.phase + "阶段")
		if (state.activeFormation != null && state.activeFormation !== "")
			return fail(out, "先结束当前编队激活")
		if (closed) return fail(out, "本回合已结束")
		if (S.isDone(state, formationKey(f)) && !this.HasOpeningSecondActivation(state, f))
			return fail(out, "本回合已激活")
		return pass(out)
	},

	CanToggleSupport(state, status, unit, out) {
		if (!unit) return fail(out, "无效单位")
		if (!this.CanAssign(state, unit.side))
			return fail(out, "只能在本方配属阶段调整支援状态")
		if (!S.deployed(state, status, unit.key))
			return fail(out, "单位尚未入场或已被歼灭")
		if (status.supportTouched.includes(unit.key))
			return fail(out, "同一回合只能切换一次支援状态")
		return pass(out)
	},
}

// ---------------------------------------------------------------------------
// TurnFlow
// ---------------------------------------------------------------------------

const TurnFlow = {
	Begin(state, silent) {
		S.beginTurn(state, silent)
	},

	RollReplacements(state) {
		S.rollReplacements(state)
	},

	DetermineFirst(state) {
		S.determineFirst(state)
	},

	ResetTurn(state) {
		S.resetTurn(state)
	},

	Log(state, text) {
		S.log(state, text)
	},

	Normalize(state) {
		S.normalize(state)
	},

	// CCB/6 withdrawal (turn 4) and return (turn 10). The rule itself lives in
	// ReinforcementFlow.ScenarioEvents, matching the C# source layout.
	ScenarioEvents(state) {
		logistics().ReinforcementFlow.ScenarioEvents(state)
	},
}

// ---------------------------------------------------------------------------
// VictoryFlow
// ---------------------------------------------------------------------------

const SITE_NAMES = ["苏罗维基诺 1", "苏罗维基诺 2", "79号国营农场", "Verkhnechirsky", "Rychkovsky", "Novoderbenovsky", "渡口 1", "渡口 2", "Verkhnesolonovsky"]

class VictoryResult {
	constructor() {
		this.sites = {}
		this.cols = 31
	}

	points(side) {
		const code = normSide(side)
		return Object.values(this.sites).filter(owner => owner === code).length
	}

	get totals() {
		return "苏军 " + this.points("Allied") + " VP　／　轴心 " + this.points("Axis") + " VP"
	}

	get outcome() {
		const n = this.points("Allied")
		if (this.cols === 20) {
			if (n >= 3) return "苏军胜利"
			if (n === 2) return "平局"
			return "德军胜利"
		}
		if (n > 7) return "苏军大胜"
		if (n > 5) return "苏军小胜"
		if (n === 5) return "平局"
		if (n > 2) return "德军小胜"
		return "德军大胜"
	}
}

const VictoryFlow = {
	get Points() {
		return SITE_LABELS.filter(label => H.fromLabel(label) !== null)
	},

	PointsFor(state) {
		const cols = state && state.cols || 31
		return SITE_LABELS.filter(label => {
			const hex = H.fromLabel(label)
			return hex && hex.q <= cols
		})
	},

	SiteName(label) {
		const index = SITE_LABELS.indexOf(label)
		return index >= 0 ? SITE_NAMES[index] : label
	},

	DefaultOwner(state, label) {
		return (state && state.scenario === "5.3" && label === "2.17") ? "Allied" : "Axis"
	},

	IsVictoryHex(hex) {
		if (!hex) return false
		return SITE_LABELS.includes(H.label(hex.q, hex.r))
	},

	Controller(state, label) {
		if (state.control && Object.prototype.hasOwnProperty.call(state.control, label))
			return state.control[label]
		return this.DefaultOwner(state, label)
	},

	Seed(state) {
		if (!state.control) state.control = {}
		for (const label of this.PointsFor(state))
			if (!Object.prototype.hasOwnProperty.call(state.control, label))
				state.control[label] = this.DefaultOwner(state, label)
	},

	NoteOccupation() {},

	Update(state) {
		if (!state) return
		this.Seed(state)
		const f = state.activeFormation ? D.formation(state.activeFormation) : null
		if (!f) return
		let field = null
		for (const piece of state.pieces) {
			const hex = H.fromLabel(H.label(piece.q, piece.r))
			if (!hex || !this.IsVictoryHex(hex)) continue
			const unit = D.unit(piece.unit)
			if (!unit || S.commandOf(state, unit) !== f) continue
			if (this.Controller(state, hexLabel(hex)) === f.side) continue
			if (!field) field = new FieldRules(state, f.side)
			const hq = field.hq(f)
			if (hq && !FieldRules.outsideCommand(piece, hq, f) && field.completeMsr(f))
				state.control[hexLabel(hex)] = f.side
		}
	},

	Evaluate(state) {
		const result = new VictoryResult()
		result.cols = state.cols || 31
		for (const label of this.PointsFor(state))
			result.sites[label] = this.Controller(state, label)
		return result
	},
}

function hexLabel(hex) {
	return H.label(hex.q, hex.r)
}

module.exports = {
	PhaseFlow,
	TurnFlow,
	VictoryFlow,
	VictoryResult,
	Victory: VictoryFlow,
}
