"use strict"

// BCS 转折点：交火/冲击/炮击与防御准备冒烟测试。
const assert = require("node:assert/strict")
const path = require("node:path")
const ROOT = path.join(__dirname, "..")
const R = require(path.join(ROOT, "rules.js"))
const S = require(path.join(ROOT, "lib", "state.js"))
const D = require(path.join(ROOT, "lib", "data.js"))
const H = require(path.join(ROOT, "lib", "hex.js"))
const T = require(path.join(ROOT, "lib", "tactics.js"))
const A = require(path.join(ROOT, "lib", "activation.js"))
const { FieldRules } = require(path.join(ROOT, "lib", "field.js"))

let failures = 0
function test(name, fn) {
	try { fn(); console.log("PASS " + name) }
	catch (error) { failures++; console.error("FAIL " + name); console.error(error && error.stack || error) }
}

function activate(scenario, formationKey) {
	const state = R.setup("combat-" + scenario, scenario, {})
	state.phase = "激活"
	state.phaseSide = "Allied"
	state.activeSide = "Allied"
	state.active = "Allied"
	state.activeFormation = formationKey
	state.commandResult = "完全通过"
	state.objectivesChosen = true
	state.done = []
	state.activationTargets = []
	state.activationArtySpent = 0
	state.barragedHexes = []
	// 正常激活会由 resetTactics 登记指挥部半径内的观测单位，这里等价补齐。
	const formation = D.formation(formationKey)
	const hq = state.pieces.find(piece => piece.unit === formation.key + "|HQ")
	state.spottingUnits = state.pieces.filter(piece => {
		const unit = D.unit(piece.unit)
		if (!unit) return false
		const command = S.commandOf(state, unit)
		return command && command.key === formation.key
			&& (unit.kind === "保障队" || (hq && H.distance(piece, hq) <= formation.radius))
	}).map(piece => piece.unit)
	return state
}

function labelOf(piece) {
	return H.label(piece.q, piece.r)
}

// 把进攻方直接放到守军相邻格，返回可结算的守军单位。
function moveAdjacent(state, tactics, attacker) {
	const field = new FieldRules(state, "Allied")
	const movement = FieldRules.movement(tactics.face(attacker))
	for (const unit of D.UNITS) {
		if (unit.side !== "Axis" || unit.kind !== "战斗单位") continue
		const defender = state.pieces.find(piece => piece.unit === unit.key)
		if (!defender) continue
		for (const hex of H.neighbors(defender)) {
			if (!field.canOccupy(hex, movement)) continue
			if (state.pieces.some(piece => piece !== attacker && piece.q === hex.q && piece.r === hex.r)) continue
			const old = { q: attacker.q, r: attacker.r }
			attacker.q = hex.q
			attacker.r = hex.r
			const targets = tactics.targetUnits(attacker, { q: defender.q, r: defender.r }, "交火")
			if (targets.length) return targets[0]
			attacker.q = old.q
			attacker.r = old.r
		}
	}
	return null
}

test("三个剧本的交火都能预览并结算", () => {
	for (const scenario of R.scenarios) {
		const state = activate(scenario, "Allied|1Tk")
		const tactics = new T.Tactics(state, D.formation("Allied|1Tk"))
		const attacker = state.pieces.find(piece => piece.unit === "Allied|1Tk|117")
			|| state.pieces.find(piece => piece.unit === "Allied|1Tk|102")
		assert.ok(attacker, scenario + " 缺少 1Tk 进攻单位")
		const defender = moveAdjacent(state, tactics, attacker)
		assert.ok(defender, scenario + " 找不到可交火目标")
		state.activationTargets = [labelOf(defender)]
		const order = { kind: "交火", actor: attacker, target: { q: defender.q, r: defender.r }, defender }
		assert.equal(tactics.canOrder(attacker, "交火"), true)
		const preview = tactics.preview(order)
		assert.ok(preview.totalDice > 0)
		const beforeLog = state.log.length
		assert.equal(tactics.resolve(order), true)
		assert.ok(state.log.length > beforeLog)
	}
})

test("三个剧本的冲击都能结算", () => {
	for (const scenario of R.scenarios) {
		const state = activate(scenario, "Allied|1Tk")
		const tactics = new T.Tactics(state, D.formation("Allied|1Tk"))
		const attacker = state.pieces.find(piece => piece.unit === "Allied|1Tk|117")
			|| state.pieces.find(piece => piece.unit === "Allied|1Tk|102")
		assert.ok(attacker)
		const field = new FieldRules(state, "Allied")
		let resolved = false
		for (const unit of D.UNITS) {
			if (unit.side !== "Axis" || unit.kind !== "战斗单位") continue
			const defender = state.pieces.find(piece => piece.unit === unit.key)
			if (!defender) continue
			for (const hex of H.neighbors(defender)) {
				if (!field.canOccupy(hex, FieldRules.movement(tactics.face(attacker)))) continue
				if (state.pieces.some(piece => piece.q === hex.q && piece.r === hex.r)) continue
				const old = { q: attacker.q, r: attacker.r }
				attacker.q = hex.q
				attacker.r = hex.r
				state.activationTargets = [labelOf(defender)]
				if (tactics.canOrder(attacker, "冲击")
					&& tactics.targets(attacker, "冲击").some(h => h.q === defender.q && h.r === defender.r)) {
					const targets = tactics.targetUnits(attacker, { q: defender.q, r: defender.r }, "冲击")
					if (targets.length) {
						const order = { kind: "冲击", actor: attacker, target: { q: defender.q, r: defender.r }, defender: targets[0] }
						const beforeLog = state.log.length
						assert.equal(tactics.resolve(order, {}), true)
						assert.ok(state.log.length > beforeLog)
						resolved = true
						break
					}
				}
				attacker.q = old.q
				attacker.r = old.r
			}
			if (resolved) break
		}
		assert.equal(resolved, true, scenario + " 没有可执行的冲击")
	}
})

test("炮击需要目标区与观测，结算消耗炮兵点数", () => {
	const state = activate("5.1", "Allied|119Rfl")
	const tactics = new T.Tactics(state, D.formation("Allied|119Rfl"))
	const enemies = state.pieces.filter(piece => D.unit(piece.unit).side === "Axis")
	const choices = tactics.objectiveChoices().map(hex => H.label(hex.q, hex.r))
	const ranked = choices.map(label => {
		const hex = H.fromLabel(label)
		return { label, distance: Math.min(...enemies.map(piece => H.distance(hex, piece))) }
	}).sort((a, b) => a.distance - b.distance)
	state.activationTargets = ranked.slice(0, 2).map(item => item.label)
	assert.equal(state.activationTargets.length, 2)
	let fired = false
	for (const defender of enemies) {
		const observers = tactics.observers({ q: defender.q, r: defender.r })
		if (!observers.length) continue
		const order = {
			kind: "杀伤轰击",
			actor: observers[0],
			target: { q: defender.q, r: defender.r },
			observer: observers[0],
			asset: "炮兵",
			destructionPoints: 1,
		}
		if (!tactics.barrageAssets(order, true).includes("炮兵")) continue
		const spent = state.activationArtySpent || 0
		assert.equal(tactics.resolve(order), true)
		assert.equal(state.activationArtySpent, spent + 1)
		assert.ok(state.barragedHexes.includes(labelOf(defender)))
		fired = true
		break
	}
	assert.equal(fired, true, "没有找到可炮击目标")
})

test("防御准备不会被常规激活自动保留，取消防御准备可用", () => {
	const state = R.setup("chir-prepared", "5.1", {})
	const formation = D.formation("Allied|119Rfl")
	const status = S.formationState(state, formation)
	status.prepared = true
	const field = new FieldRules(state, "Allied")
	assert.equal(A.preview(state, field, formation, false).prepared, false)
	assert.equal(A.leavePrepared(state, formation), true)
	assert.equal(status.prepared, false)
})

if (failures) { console.error(failures + " combat test(s) failed"); process.exit(1) }
console.log("All combat tests passed")
