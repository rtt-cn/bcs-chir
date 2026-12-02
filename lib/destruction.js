"use strict"

// Port of FormationDestruction.cs (BCS Arracourt v0.3.0).
// A formation whose native combat units have all been destroyed (none on the
// map, none retreating, at least one destroyed) is removed. Its HQ/trains are
// pulled off-map; if a native combat unit is still due to arrive, the HQ stays
// on the map to receive it and the formation can return later.

const D = require('./data.js')
const S = require('./state.js')
const H = require('./hex.js')

function logistics() {
	return require('./logistics.js')
}

function hasKey(object, key) {
	return !!object && Object.prototype.hasOwnProperty.call(object, key)
}

function formationKey(f) {
	return f.key || f.side + "|" + f.id
}

function nativeCombat(f) {
	return D.unitsOfFormation(f.side, f.id)
		.filter(u => u.kind === "战斗单位" && !D.isAlwaysSupport(u))
}

function pendingCombat(state, f) {
	const arrivalOf = logistics().ReinforcementFlow
	const result = []
	for (const unit of nativeCombat(f)) {
		const arrival = arrivalOf.ArrivalOf(state, unit)
		if (!arrival) continue
		if (state.missedReinforcements.includes(unit.key)) continue
		if (state.enteredReinforcements.includes(unit.key)) continue
		if (state.destroyed.includes(unit.key)) continue
		if (state.pieces.some(p => p.unit === unit.key)) continue
		if (state.formations.some(s => s.hold && hasKey(s.hold, unit.key))) continue
		result.push(arrival)
	}
	return result.sort((a, b) => a.turn - b.turn)
}

function awaitingReturn(state, f) {
	if (!f || !f.hasHq) return false
	const status = S.formationState(state, f)
	if (!status.destroyedByLosses) return false
	return pendingCombat(state, f).some(a => a.turn <= state.turn && a.entry !== "HQ")
}

function releaseAssignments(state, f, status) {
	const R = logistics()
	let points = status.extraArty || 0
	for (const key of status.arty || []) {
		const unit = D.unit(key)
		if (unit) points += D.face(unit, 0).strength
	}
	status.extraArtyReleased = (status.extraArtyReleased || 0) + points
	if (f.side === "Axis") state.freeExtraArtyAxis = (state.freeExtraArtyAxis || 0) + points
	else state.freeExtraArtyAllied = (state.freeExtraArtyAllied || 0) + points
	status.extraArty = 0
	status.arty = []
	if (f.arty === 0) status.prepared = false

	for (const key of (status.attached || []).slice()) {
		const unit = D.unit(key)
		if (!unit) continue
		const supported = status.support.includes(key)
		if (supported) {
			status.support = status.support.filter(k => k !== key)
			if (S.deployed(state, status, key)) {
				const piece = state.pieces.find(p => p.unit === key)
				state.independentWaiting[key] = piece
					? S.stepCurrent(piece, unit)
					: R.ReplacementFlow.HeldSteps(status, unit)
				if (piece) state.pieces = state.pieces.filter(p => p !== piece)
				state.screening = state.screening.filter(k => k !== key)
			}
		}
		const retreating = state.retreating.find(p => p.unit === key)
		if (retreating) {
			state.independentWaiting[key] = S.stepCurrent(retreating, unit)
			state.retreating = state.retreating.filter(p => p !== retreating)
			delete state.retreatEdges[key]
			delete state.retreatReady[key]
		}
		delete status.hold[key]
		delete status.holdSteps[key]
		if (!state.independentReleased.includes(key)) state.independentReleased.push(key)
		if (state.actingUnit === key) state.actingUnit = null
		state.droppedSupport = state.droppedSupport.filter(k => k !== key)
		state.temporaryDroppedSupport = state.temporaryDroppedSupport.filter(k => k !== key)
	}
	status.attached = []
}

function sweep(state) {
	if (!state || state.finished) return
	for (const f of D.FORMATIONS) {
		if (!f.hasHq) continue
		const key = formationKey(f)
		const hqKey = key + "|HQ"
		const hq = state.pieces.find(p => p.unit === hqKey)
		if (!hq) continue
		const status = S.formationState(state, f)
		if (status.destroyedByLosses) continue

		const native = nativeCombat(f).map(u => u.key)
		const onMap = state.pieces.some(p => native.includes(p.unit) && !status.support.includes(p.unit))
		const retreating = state.retreating.some(p => native.includes(p.unit))
		const anyDestroyed = state.destroyed.some(unitKey => native.includes(unitKey))
		if (onMap || retreating || !anyDestroyed) continue

		for (const atKey of Object.keys(state.atReturns || {})) {
			if (atKey.startsWith(key + "|")) delete state.atReturns[atKey]
		}

		const pending = pendingCombat(state, f)
		if (pending.some(a => a.turn <= state.turn && a.entry !== "HQ")) continue
		if (pending.length && pending[0].entry === "HQ") {
			if (!status.keepingCommandForArrival) {
				releaseAssignments(state, f, status)
				status.keepingCommandForArrival = true
				S.log(state, f.display + " 编队摧毁，指挥所与保障队留场接收后续增援")
			}
			continue
		}

		releaseAssignments(state, f, status)
		status.destroyedByLosses = true
		status.keepingCommandForArrival = false
		status.forcedSecond = false
		status.coordinated = false
		status.prepared = false
		status.closed = true
		status.supplyBlocked = 0
		status.routeDeferred = false
		status.routePending = false
		status.supplyRoute = []
		status.lastSupplySource = null
		status.removedHeadquarters = hq
		const trains = state.pieces.find(p => p.unit === key + "|Sply") || null
		status.removedTrains = trains || status.offMapTrains || null
		status.offMapTrains = null
		state.pieces = state.pieces.filter(p => p !== hq && p !== trains)
		S.log(state, f.display + (pending.length === 0
			? " 编队摧毁，永久离场"
			: " 编队摧毁，等待建制内增援重返"))
	}
}

function returnWithUnit(state, f, unit, hex, support) {
	if (!f || !f.hasHq || support || !unit || unit.kind !== "战斗单位" || unit.formation !== f.id) return
	const status = S.formationState(state, f)
	if (!status.destroyedByLosses && !status.keepingCommandForArrival) return
	const label = H.label(hex.q, hex.r)
	if (status.destroyedByLosses) {
		for (const piece of [status.removedHeadquarters, status.removedTrains]) {
			if (!piece) continue
			piece.q = hex.q
			piece.r = hex.r
			if (!state.pieces.includes(piece)) state.pieces.push(piece)
		}
		status.removedHeadquarters = null
		status.removedTrains = null
		status.closed = false
		state.done = state.done.filter(k => k !== formationKey(f))
		for (const key of Object.keys(status.hold || {})) {
			if (status.hold[key]) status.hold[key] = label
		}
	}
	status.keepingCommandForArrival = false
	status.destroyedByLosses = false
	status.fatigue = 2
	S.log(state, f.display + " 随建制内增援重返作战，疲劳 2")
}

module.exports = {
	nativeCombat,
	pendingCombat,
	awaitingReturn,
	releaseAssignments,
	sweep,
	returnWithUnit,
}
