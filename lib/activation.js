"use strict"

const H = require('./hex.js')
const D = require('./data.js')
const S = require('./state.js')

function signed(value) {
	return value <= 0 ? String(value) : "+" + value
}

function isPrepared(state, formation) {
	if (!formation) return false
	const status = S.formationState(state, formation)
	if (!status.prepared) return false
	return status.supplyBlocked === 0 && (formation.arty + assignedPoints(status)) > 0
}

function assignedPoints(status) {
	let points = status.extraArty || 0
	for (const key of status.arty || []) {
		const unit = D.unit(key)
		if (unit) points += D.face(unit, 0).strength
	}
	return points
}

function combatHexes(state, field, f, hq, moving, at) {
	const result = new Set()
	for (const piece of state.pieces) {
		const unit = D.unit(piece.unit)
		if (!unit || unit.kind !== "战斗单位") continue
		const command = S.commandOf(state, unit)
		if (!command || command.key !== f.key) continue
		const hex = piece === moving ? at : piece
		if (!hex) continue
		if (H.distance(hex, hq) === 0) continue
		if (H.distance(hex, hq) > f.radius) continue
		result.add(H.key(hex.q, hex.r))
	}
	return Array.from(result).map(k => {
		const [q, r] = k.split(",").map(Number)
		return { q, r }
	})
}

function intersects(a, b, c, d) {
	const x = h => h.q * 2 + (h.r & 1)
	const cross = (p, q, r) => (x(q) - x(p)) * (r.r - p.r) - (q.r - p.r) * (x(r) - x(p))
	const overlapX = Math.max(Math.min(x(a), x(b)), Math.min(x(c), x(d))) <= Math.min(Math.max(x(a), x(b)), Math.max(x(c), x(d)))
	const overlapY = Math.max(Math.min(a.r, b.r), Math.min(c.r, d.r)) <= Math.min(Math.max(a.r, b.r), Math.max(c.r, d.r))
	return overlapX && overlapY && cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0
}

function mixedWith(state, field, f, moving, at) {
	const hq = field.hq(f)
	if (!hq) return []
	const location = moving && hq === moving && at ? at : hq
	const own = combatHexes(state, field, f, location, moving, at)
	const result = []
	for (const other of D.formationsOfSide(f.side)) {
		if (!other.hasHq || other.key === f.key) continue
		if (require('./field.js').buddies(f.key, other.key)) continue
		const theirHq = field.hq(other)
		if (!theirHq) continue
		if (H.distance(location, theirHq) > f.radius + other.radius) continue
		const theirs = combatHexes(state, field, other, theirHq)
		if (theirs.some(b => own.some(a => intersects(location, a, theirHq, b))))
			result.push(other)
	}
	return result
}

function preview(state, field, f, prepared) {
	const status = S.formationState(state, f)
	const supplyPlan = field.currentSupply(f)
	const trains = field.trains(f)
	const mixed = mixedWith(state, field, f).length > 0
	const blocked = supplyPlan ? 0 : Math.min(2, (status.supplyBlocked || 0) + (trains ? 0 : 1))
	const hasArty = f.arty + assignedPoints(status) > 0
	const check = {
		modifiers: [],
		prepared: blocked === 0 && hasArty && prepared,
		completeSupply: !!supplyPlan,
		blocked,
	}
	const add = (label, value) => {
		if (value) check.modifiers.push([label, value])
	}
	add(status.fatigue < 0 ? "生力军" : "疲劳", -status.fatigue)
	add("协调", status.coordinated || mixed ? -1 : 0)
	add("编队混杂", mixed ? -1 : 0)
	if (supplyPlan) {
		add("最佳距离", supplyPlan.optimal ? 1 : 0)
		add("运补队失常", trains && trains.face === 1 ? -1 : 0)
		const shared = field.sharedSupply(f)
		add("补给线交汇", supplyPlan.head.some(h => shared.has(H.key(h.q, h.r))) ? -1 : 0)
		add("主补给线使用小路", supplyPlan.track ? (state.weather === "雨" ? -2 : -1) : 0)
	} else {
		add("运补队在地图外", -3)
		add("主补给线受阻 " + blocked + " 级", -blocked)
	}
	check.total = check.modifiers.reduce((sum, m) => sum + m[1], 0)
	check.result = dice => {
		const value = dice + check.total
		if (value > 2)
			return value > 6 && !check.prepared ? "完全通过" : "部分通过"
		return "失败"
	}
	return check
}

function counts(check) {
	const result = [0, 0, 0]
	for (let i = 1; i <= 6; i++)
		for (let j = 1; j <= 6; j++) {
			const text = check.result(i + j)
			result[text === "完全通过" ? 0 : text === "部分通过" ? 1 : 2]++
		}
	return result
}

function canPrepare(state, field, f, second) {
	const status = S.formationState(state, f)
	return (!second || status.prepared)
		&& preview(state, field, f, true).blocked === 0
		&& (f.arty + assignedPoints(status)) > 0
}

function leavePrepared(state, f) {
	const status = S.formationState(state, f)
	if (!status.prepared) return false
	status.prepared = false
	S.log(state, ">" + f.display + " 退出防御准备")
	return true
}

function begin(state, field, f, mode) {
	const status = S.formationState(state, f)
	const currentlyPrepared = isPrepared(state, f)
	const prepared = mode === "疲劳恢复"
		? currentlyPrepared
		: (mode === "防御准备" && (state.activationNumber !== 2 || currentlyPrepared))
	const check = preview(state, field, f, prepared)
	if (status.prepared && !check.prepared)
		S.log(state, ">" + f.display + " 在指控检定前退出防御准备")
	if (check.blocked !== status.supplyBlocked)
		S.log(state, ">" + f.display + (check.blocked === 0 ? " 解除主补给线受阻" : " 主补给线受阻 " + check.blocked + " 级"))
	status.supplyBlocked = check.blocked
	status.prepared = check.prepared
	const trains = field.trains(f)
	if (!check.completeSupply && trains) {
		status.offMapTrains = trains
		state.pieces = state.pieces.filter(p => p !== trains)
		status.supplyRoute = []
		status.routeDeferred = false
		status.routePending = false
		S.log(state, "!" + f.display + " 主补给线不完整，运补队移出地图")
	}
	status.coordinated = markCoordination(state, field, f)
	state.activationFlipped = []
	state.activationCombat = 0
	state.activationObjective = false
	state.activationTrainsMoved = false
	state.activationHqRetreated = false
	const hq = field.hq(f)
	if (hq) {
		for (const piece of state.pieces) {
			if (piece.reinforcementGrace && H.distance(piece, hq) <= f.radius) {
				const unit = D.unit(piece.unit)
				if (unit && S.commandOf(state, unit) === f)
					piece.reinforcementGrace = false
			}
		}
	}
	if (mode === "疲劳恢复") {
		recover(state, field, f)
		return
	}
	const a = S.die(state), b = S.die(state)
	state.commandResult = check.result(a + b)
	if (check.modifiers.length)
		S.log(state, ">" + f.display + " 指挥修正：" + check.modifiers.map(([name, value]) => name + " " + signed(value)).join("、"))
	S.log(state, ">" + f.display + " 指控检定：" + a + " + " + b + "，修正 " + signed(check.total) + "，" + state.commandResult)
}

function markCoordination(state, field, f, moving, at) {
	const list = mixedWith(state, field, f, moving, at)
	if (!list.length) return false
	for (const item of list.concat([f])) {
		const status = S.formationState(state, item)
		if (!status.coordinated)
			S.log(state, ">" + item.display + " 获得协调标记")
		status.coordinated = true
	}
	return true
}

function recover(state, field, f) {
	const status = S.formationState(state, f)
	const trains = field.trains(f)
	if (trains) trains.face = 0
	status.coordinated = mixedWith(state, field, f).length > 0
	refreshSupportLoss(state, true)
	if (status.fatigue > 0) status.fatigue--
	state.commandResult = "疲劳恢复"
	S.log(state, ">" + f.display + " 疲劳恢复后为 " + S.fatigueText(status.fatigue))
}

function cleanup(state, field, f) {
	const status = S.formationState(state, f)
	const trains = field.trains(f)
	const supplyPlan = field.currentSupply(f)
	if (trains && (state.commandResult === "完全通过" || state.commandResult === "部分通过"))
		trains.face = (!supplyPlan || !supplyPlan.optimal || state.activationTrainsMoved) ? 1 : 0
	state.activationTargets = []
	state.trafficHexes = []
	refreshSupportLoss(state, true)
	if (!state.activationHqRetreated && status.fatigue < 4
		&& (state.commandResult === "部分通过" || state.commandResult === "完全通过")) {
		const threshold = Math.max(state.activationCombat,
			Math.max(state.activationObjective ? 1 : 0, state.activationNumber === 2 ? 2 : 0))
		if (threshold > 0) {
			const roll = S.die(state)
			if (roll <= threshold) status.fatigue = Math.min(4, status.fatigue + 1)
			S.log(state, ">" + f.display + " 疲劳骰 " + roll + "（阈值 " + threshold + "），疲劳 " + S.fatigueText(status.fatigue))
		}
	}
	applyIsolation(state, field, f, status)
}

function applyIsolation(state, field, f, status) {
	const hq = field.hq(f)
	if (!hq) return
	for (const piece of state.pieces.slice()) {
		const unit = D.unit(piece.unit)
		if (!unit || unit.kind !== "战斗单位" || piece.reinforcementGrace) continue
		if (S.commandOf(state, unit) !== f) continue
		const outside = require('./field.js').FieldRules.outsideCommand(piece, hq, f)
		const safe = field.safePath(piece, hq, f, require('./field.js').FieldRules.movement(D.face(unit, piece.face)))
		if (!safe || outside) {
			const loss = (outside ? 1 : 0) + (!safe ? 1 : 0) + ((status.supplyBlocked || 0) > 0 ? 1 : 0)
			S.stepChange(state, piece, unit, -loss)
			S.log(state, "!" + unit.display + " 孤立损失 " + loss + " 兵力")
		}
	}
}

function secondThreshold(efficiency, fatigue) {
	return efficiency - (fatigue < 0 ? 1 : 0)
}

function efficiencyText(efficiency, fatigue) {
	const value = fatigue < 4 && efficiency > 0
		? Math.max(0, Math.min(6, 7 - secondThreshold(efficiency, fatigue)))
		: 0
	return value + "/6"
}

function trySecond(state, f) {
	const status = S.formationState(state, f)
	if (status.fatigue >= 4 || f.eff <= 0) return false
	const roll = S.die(state)
	const success = roll >= secondThreshold(f.eff, status.fatigue)
	S.log(state, ">" + f.display + " 二次激活骰 " + roll + (status.fatigue < 0 ? "（生力军 +1）" : "") + (success ? "，成功" : "，失败"))
	return success
}

function refreshSupportLoss(state, cleanup) {
	try {
		return require('./tactics.js').refreshSupportLoss(state, cleanup)
	} catch (error) {
		// Tactics not loaded yet (during early bootstrap); no-op.
		return null
	}
}

module.exports = {
	signed, isPrepared, assignedPoints, combatHexes, intersects, mixedWith,
	preview, counts, canPrepare, leavePrepared, begin, markCoordination, recover, cleanup,
	applyIsolation, secondThreshold, efficiencyText, trySecond, refreshSupportLoss,
}
